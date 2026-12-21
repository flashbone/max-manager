import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { createDiagnostics } from '../diagnostics.mjs';
import { withChrome } from './chrome-session.mjs';
import { checkRestoreEnrollment } from './restore-enrollment-ui.mjs';

const source = resolve(process.argv[2] ?? fileURLToPath(new URL('../', import.meta.url)));
const scratch = await mkdtemp(join(tmpdir(), 'max-manager-release-'));
const saved = '2026-01-02T03-04-05.000Z';
const snapshot = join(scratch, 'snapshots', saved);
const settings = join(scratch, 'settings');
const first = '198.51.100.27', second = '203.0.113.49';
const fixture = new Map();
const servers = [];
let application, log = '';
const report = [];
const test = async (label, action) => {
  try { await action(); report.push({ label, result:'PASS' }); }
  catch (error) { report.push({ label, result:'FAIL', error:error.message }); }
};
async function until(check, label, timeout = 12_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = await check();
    if (result) return result;
    await delay(80);
  }
  throw new Error(label);
}
const writeJson = (file, value) => writeFile(file, JSON.stringify(value));
const execute = promisify(execFile);
const room = (id, name, master) => Buffer.concat([Buffer.from([id, Buffer.byteLength(name)]), Buffer.from(name), Buffer.from(master,'hex')]);
const device = (typeId, address, serial, roomId, name) => ({ typeId,address,serial,roomId,name,target:21,mode:0,open:false,error:false,display:0 });
function descriptor(d) {
  return Buffer.concat([Buffer.from([d.typeId]),Buffer.from(d.address,'hex'),Buffer.from(d.serial),
    Buffer.from([Buffer.byteLength(d.name)]),Buffer.from(d.name),Buffer.from([d.roomId])]);
}
function config(d) {
  const data = Buffer.alloc(d.typeId === 3 ? 207 : d.typeId === 1 ? 211 : 20);
  data[0] = data.length-1;
  Buffer.from(d.address,'hex').copy(data,1);
  data[4]=d.typeId; data[5]=d.roomId;
  data.write(d.serial,8);
  if(d.typeId===4) return data;
  data.set([42,34,61,9],18);
  if(d.typeId===1) data.set([7,24,3,6,0,255,0],22);
  const offset=d.typeId===3?22:29;
  for(let i=0;i<91;i++) data.writeUInt16BE((42<<9)|288,offset+2*i);
  if(d.typeId===3) data.set([24,3],204);
  return data;
}
function reading(d) {
  const data = Buffer.alloc(d.typeId===3?13:d.typeId===1?12:7);
  data[0]=data.length-1;
  Buffer.from(d.address,'hex').copy(data,1);
  data[5]=0x10|(d.error?8:0);
  data[6]=d.typeId===4?(d.open?2:0):d.mode;
  if(d.typeId!==4){data[7]=d.typeId===3?d.display:15;data[8]=d.target*2;data[data.length-1]=205;}
  return data;
}
const hex = n => n.toString(16).padStart(2,'0');
function statuses(c) { return 'L:'+Buffer.concat([...c.devices.values()].map(reading)).toString('base64'); }
function lines(c) {
  const middle = Math.floor(c.metadata.length / 2);
  const metadata = !c.metadata.length ? ['M:'] : c.splitMetadata
    ? ['M:00,02,' + c.metadata.subarray(0, middle).toString('base64'),
      'M:01,02,' + c.metadata.subarray(middle).toString('base64')]
    : ['M:00,01,' + c.metadata.toString('base64')];
  return ['H:'+ [c.info.serial,c.info.address,'0113','0','0',hex(c.duty),hex(c.slots),'1a0c06','1414'].join(','),
    ...metadata,
    ...[...c.configs].map(([address, data])=>'C:'+address+','+data.toString('base64')), statuses(c)];
}
function fakeCube(address, serial) {
  const devices = [device(3,'AA0001','TESTDEV001',1,'Wand'),device(1,'AA0002','TESTDEV002',1,'Heizung'),
    device(4,'AA0003','TESTDEV003',1,'Fenster'),device(1,'AA0004','TESTDEV004',2,'Flurheizung')];
  const clock=Buffer.alloc(238); clock[0]=237;
  const c={ info:{address,serial}, devices:new Map(devices.map(d=>[d.address,d])), configs:new Map(devices.map(d=>[d.address,config(d)])),
    metadata:Buffer.concat([Buffer.from([0x56,2,2]),room(1,'Wohnraum','AA0001'),room(2,'Flur','AA0004'),Buffer.from([4]),...devices.map(descriptor),Buffer.from([1])]),
    duty:2,slots:50,log:[], clock };
  c.configs.set(address,clock);
  return c;
}
function send(c,socket,command) {
  c.log.push(command.slice(0,2));
  if(command==='q:') return socket.end();
  if(command==='l:') return socket.write(statuses(c)+'\r\n');
  if(command.startsWith('m:')) { c.metadata=Buffer.from(command.split(',')[1],'base64'); return; }
  if(command.startsWith('v:')) { Buffer.from(command.slice(2).split(',')[0],'base64').copy(c.clock,214);return socket.write('A:\r\n'); }
  if(command.startsWith('n:')) {
    const d = c.browserEnrollments?.shift() ?? device(4,'AA0005','TESTDEV005',0,'Kontakt');
    c.devices.set(d.address,d);
    if (!c.configs.has(d.address)) c.configs.set(d.address,config(d));
    return socket.write('N:'+Buffer.concat([Buffer.from([d.typeId]),Buffer.from(d.address,'hex'),Buffer.from(d.serial)]).toString('base64')+'\r\n');
  }
  if(command.startsWith('r:')||command.startsWith('t:')) {
    const destination=Buffer.from(command.split(',').at(-1),'base64').toString('hex').toUpperCase();
    if(command[0]==='r') {
      c.devices.get(destination).error=false;
      return socket.write('S:'+hex(c.duty)+',0,'+hex(c.slots)+'\r\n');
    }
    if (c.unresponsiveRemoval === destination && command.split(',')[1] !== '1') return;
    c.devices.delete(destination);c.configs.delete(destination);
    if (c.unresponsiveRemoval === destination) return socket.end();
    return socket.write('A:\r\n');
  }
  if(!command.startsWith('s:')) return;
  const buffer=Buffer.from(command.slice(2),'base64');
  const address=buffer.subarray(6,9).toString('hex').toUpperCase(), d=c.devices.get(address), bytes=c.configs.get(address);
  const code=buffer[2], data=buffer.subarray(10);
  if(code===0x40) for(const item of c.devices.values()) {
    if(item.roomId===buffer[9]&&item.typeId!==4){item.target=(data[0]&63)/2;item.mode=data[0]>>6;}
  }
  if(code===0x11){data.subarray(0,d.typeId===3?4:7).copy(bytes,18);if(d.typeId===3)data.subarray(4,6).copy(bytes,204);}
  if(code===0x12)data.copy(bytes,25);
  if(code===0x10){
    c.weekTargets?.push(buffer[9]);
    const update=()=>{
      for(const item of c.devices.values()){
        if(item.roomId!==buffer[9]||item.typeId===4)continue;
        const offset=(item.typeId===3?22:29)+(data[0]&15)*26+(data[0]&16?14:0);
        data.subarray(1).copy(c.configs.get(item.address),offset);
      }
    };
    if(c.heldWeekWrites) c.heldWeekWrites.push(update);
    else update();
    if (c.weekReplyDuty != null) c.duty = c.weekReplyDuty;
  }
  if(code===0x22){d.roomId=data[0];bytes[5]=data[0];}
  if(code===0x82)d.display=data[0];
  socket.write('S:'+hex(c.duty)+',0,'+hex(c.slots)+'\r\n');
}

try {
  await Promise.all([mkdir(snapshot,{recursive:true}),mkdir(settings)]);
  const ports={};
  for(const [host,address,serial] of [[first,'BB0001','TESTCUBE01'],[second,'BB0002','TESTCUBE02']]){
    const c=fakeCube(address,serial);fixture.set(host,c);
    const server=createServer(socket=>{
      socket.on('error',()=>{});
      socket.write(lines(c).join('\r\n')+'\r\n');
      createInterface({input:socket,crlfDelay:Infinity}).on('line',command=>send(c,socket,command));
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    servers.push(server);ports[host]=server.address().port;
  }
  for(const file of await readdir(source)){
    if(!/\.(mjs|html)$/.test(file))continue;
    let text=await readFile(join(source,file),'utf8');
    if(['cube-metadata.mjs','set-room-temperature.mjs','refresh-snapshot.mjs'].includes(file)) text=text.replace("from 'node:net'", "from './loopback-only.mjs'");
    if(file==='server.mjs')text=text.replace('setInterval(processRestoreJobs, 5_000)', 'setInterval(processRestoreJobs, 500)')
      .replace('const livePollInterval = 30_000;', 'const livePollInterval = Number(process.env.MAX_MANAGER_TEST_LIVE_INTERVAL ?? 30_000);');
    await writeFile(join(scratch,file),text);
  }
  await writeFile(join(scratch,'loopback-only.mjs'),`import {createConnection as connect} from 'node:net';
    const ports=${JSON.stringify(ports)};
    export function createConnection({host}){if(!ports[host])throw new Error('Unbekannter Test-Cube');return connect({host:'127.0.0.1',port:ports[host]});}`);
  const {readRooms,readDevices,patchRoomName,patchDeviceName}=await import(pathToFileURL(join(scratch,'cube-metadata.mjs')).href);
  const rooms=c=>readRooms(c.metadata);
  const top=c=>readDevices(c.metadata);
  const stamp='2026-01-02T03:04:05.000Z';
  const cubes=Object.fromEntries([...fixture].map(([host,c])=>[host,{info:c.info,rooms:rooms(c),devices:top(c)}]));
  await Promise.all([writeFile(join(scratch,'snapshots','active'),saved),
    writeJson(join(snapshot,'max-inventory.json'),{captured_at:stamp,cubes}),
    writeJson(join(snapshot,'max-schedules.json'),{captured_at:stamp,cubes:{}}),
    writeJson(join(snapshot,'max-backup.json'),{captured_at:stamp,cubes:Object.fromEntries([...fixture].map(([host,c])=>[host,{lines:lines(c)}]))})]);
  const portProbe=createServer();await new Promise(resolve=>portProbe.listen(0,'127.0.0.1',resolve));
  const port=portProbe.address().port;await new Promise(resolve=>portProbe.close(resolve));
  const origin='http://127.0.0.1:'+port;
  const env={...process.env, HOST:'127.0.0.1',PORT:String(port),MAX_MANAGER_CUBES:[first,second].join(',')};
  delete env.DASHBOARD_LAN_HOST;delete env.DASHBOARD_LAN_PREFIX;delete env.MAX_MANAGER_DATA_DIR;
  delete env.MAX_MANAGER_LAN_IP;
  async function start(overrides={}){
    application=spawn(process.execPath,['server.mjs'],{cwd:scratch,env:{...env,...overrides},windowsHide:true});
    application.stderr.on('data',chunk=>{log+=chunk;});
    await until(async()=>{try{return (await fetch(origin+'/healthz')).status===204;}catch{return false;}},'Testserver startet nicht');
  }
  async function stop(){const exited=new Promise(resolve=>application.once('exit',resolve));application.kill();await exited;}
  const get=async route=>{const response=await fetch(origin+route);assert.ok(response.ok);return response.json();};
  const post=async (route,body,expected=200)=>{
    const response=await fetch(origin+route,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)});
    const data=await response.json();assert.equal(response.status,expected,JSON.stringify(data));return data;
  };
  const manage=(action,fields={},expected=200)=>post('/device-management',{cube:first,action,confirmed:true,...fields},expected);
  const enrollment=(action,fields={},expected=200)=>post('/device-enrollment',{cube:first,backupId:saved,action,...fields},expected);
  const c=fixture.get(first), other=fixture.get(second), backup='/cube-backup?cube='+first;
  const thermostat=c.devices.get('AA0002'), wall=c.devices.get('AA0001'), window=c.devices.get('AA0003');
  const selector=d=>({address:d.address,serial:d.serial,sourceRoomId:d.roomId});
  await test('Cube-Liste validiert IPv4-Adressen, Reihenfolge und Duplikate',async()=>{
    const {readCubeHosts}=await import(pathToFileURL(join(scratch,'cube-hosts.mjs')).href);
    assert.deepEqual(readCubeHosts('  '+second+' , '+first+' '),[second,first]);
    for(const invalid of ['', first+',', first+','+first, 'example.org', '999.1.1.1']) {
      assert.throws(()=>readCubeHosts(invalid),/MAX_MANAGER_CUBES/);
    }
  });
  async function freshStart(hosts,label,check){
    const data=join(scratch,label);
    await start({MAX_MANAGER_CUBES:hosts.join(','),MAX_MANAGER_DATA_DIR:data});
    try {
      assert.deepEqual((await get('/cube-hosts')).hosts,hosts);
      assert.equal((await fetch(origin+'/snapshot')).status,404);
      for(const host of hosts) assert.deepEqual((await get('/cube-backup?cube='+host)).backups,[]);
      await check(data);
      await assert.rejects(readFile(join(data,'snapshots','active')),{code:'ENOENT'});
    } finally { await stop(); }
  }
  await test('HTTP-Healthcheck funktioniert mit aktivierter LAN-Zugriffsbeschränkung ohne Cube-Zugriff',async()=>{
    const data=join(scratch,'fresh-health');
    await start({MAX_MANAGER_DATA_DIR:data,MAX_MANAGER_LAN_IP:'192.0.2.10',
      DASHBOARD_LAN_HOST:'192.0.2.10:'+port,DASHBOARD_LAN_PREFIX:'192.0.2.'});
    try {
      assert.equal((await fetch(origin+'/healthz')).status,204);
      assert.equal((await fetch(origin+'/')).status,403);
      assert.ok((await readdir(join(data,'settings'))).every(name=>/^diagnostics-.*[.]jsonl$/.test(name)));
    } finally { await stop(); }
  });
  await test('Unvollständige oder widersprüchliche Heimnetz-Konfiguration verhindert den Serverstart', async () => {
    const data = join(scratch, 'invalid-lan');
    const address = '192.0.2.10';
    const correct = { MAX_MANAGER_LAN_IP: address, DASHBOARD_LAN_HOST: address + ':' + port, DASHBOARD_LAN_PREFIX: '192.0.2.' };
    const invalid = [
      [{ MAX_MANAGER_LAN_IP: '192.0.2.999' }, /MAX_MANAGER_LAN_IP muss eine konkrete IPv4-Adresse sein/],
      [{ ...correct, MAX_MANAGER_LAN_IP: '0.0.0.0' }, /Bindung an alle Adressen/],
      [{ HOST: '0.0.0.0' }, /Bindung an alle Adressen/],
      [{ ...correct, MAX_MANAGER_LAN_IP: '127.0.0.1' }, /Für lokalen Zugriff/],
      [{ ...correct, DASHBOARD_LAN_HOST: '' }, /DASHBOARD_LAN_HOST auf die Bindungsadresse/],
      [{ ...correct, DASHBOARD_LAN_HOST: address + ':' + (port === 8080 ? 8081 : 8080) }, /DASHBOARD_LAN_HOST auf die Bindungsadresse/],
      [{ ...correct, DASHBOARD_LAN_PREFIX: '' }, /DASHBOARD_LAN_PREFIX auf deren erste drei/],
      [{ ...correct, DASHBOARD_LAN_PREFIX: '198.51.100.' }, /DASHBOARD_LAN_PREFIX auf deren erste drei/],
    ];
    for (const [overrides, message] of invalid) {
      await assert.rejects(execute(process.execPath, ['server.mjs'], {
        cwd: scratch, env: { ...env, MAX_MANAGER_DATA_DIR: data, ...overrides }, timeout: 5000,
      }), error => error.code === 1 && message.test(error.stderr));
    }
    await assert.rejects(readdir(data), { code: 'ENOENT' });
  });
  await test('Diagnoseprotokoll erkennt Zustandswechsel und begrenzt die Datei und Aufbewahrung', async () => {
    const directory = join(scratch, 'diagnostics');
    await mkdir(directory);
    let at = new Date('2026-03-28T23:50:00Z');
    const logger = createDiagnostics(pathToFileURL(directory + '/'), { now: () => at, maxBytes: 512 });
    logger.observe(first, 'Live-Abfrage', '2 Räume, 4 Geräte');
    at = new Date('2026-03-28T23:51:00Z');
    logger.observe(first, 'Live-Abfrage', '2 Räume, 4 Geräte');
    at = new Date('2026-03-28T23:52:00Z');
    logger.observe(first, 'Live-Abfrage', 'Leere Raummetadaten');
    const entries = await logger.entries();
    assert.equal(entries.length, 2);
    assert.equal(entries[0].previousAt, '2026-03-28T23:51:00.000Z');
    at = new Date('2026-03-29T22:10:00Z');
    for (let index = 0; index < 15; index++) logger.record(first, 'Befehl', 'Test ' + index + ' · ä'.repeat(10));
    assert.match((await logger.entries())[0].message, /^Test 14/);
    const files = await readdir(directory);
    assert.deepEqual(files.sort(), ['diagnostics-2026-03-29.jsonl', 'diagnostics-2026-03-30.jsonl']);
    assert.ok((await readFile(join(directory, 'diagnostics-2026-03-30.jsonl'))).length <= 512);
    at = new Date('2026-03-30T22:10:00Z');
    await logger.prune();
    assert.deepEqual(await readdir(directory), ['diagnostics-2026-03-30.jsonl']);
  });
  await test('Live-Abfrage läuft nur auf Anfrage und bündelt gleichzeitige Anfragen', async () => {
    const data = join(scratch, 'live-on-demand');
    const requests = () => c.log.filter(line => line === 'q:').length;
    await start({MAX_MANAGER_CUBES:first, MAX_MANAGER_DATA_DIR:data, MAX_MANAGER_TEST_LIVE_INTERVAL:'300'});
    try {
      const idle = requests();
      await get('/live-status');
      await get('/diagnostics');
      await delay(350);
      assert.equal(requests(), idle);

      await Promise.all([get('/live-status?start=1'), get('/live-status?start=1')]);
      const firstReading = await until(async () => (await get('/live-status')).cubes[first]?.checkedAt,
        'Live-Abfrage wurde nicht gestartet');
      assert.equal(requests(), idle + 2); // Erste Abfrage ermittelt die Identität und liest dann den Status.
      await get('/live-status?start=1');
      await delay(400);
      assert.equal(requests(), idle + 2);

      await Promise.all([get('/live-status?start=1'), get('/live-status?start=1')]);
      await until(async () => {
        const updated = (await get('/live-status')).cubes[first]?.checkedAt;
        return updated && updated !== firstReading;
      }, 'Live-Abfrage wurde nicht fortgesetzt');
      assert.equal(requests(), idle + 3);
    } finally { await stop(); }
  });
  await test('Erststart ohne Dateien mit einem Cube, Ersteinrichtung und erste Sicherung',async()=>{
    await freshStart([first],'fresh-one',async data=>{
      const read=await post('/cube-clock',{cube:first,action:'read'});
      assert.ok(read.clock);
      const inspected=await post('/device-enrollment',{cube:first,action:'inspect'});
      assert.equal(inspected.rooms.length,2);
      assert.equal((await post('/room-temperature',{cube:first,roomId:1,target:null})).thermostats.length,2);
      const {backup:captured}=await post(backup,{action:'capture'},201);
      assert.equal(captured.devices,4);
      assert.equal((await post(backup,{action:'preview',id:captured.id})).preview.mappings.length,2);
      await post('/cube-clock',{cube:second,action:'read'},400);
      const identity=JSON.parse(await readFile(join(data,'settings','cube-identity-'+first+'.json'),'utf8'));
      assert.equal(identity.serial,c.info.serial);
      const serial=c.info.serial;
      c.info.serial='TESTCUBE03';
      try { assert.match((await post('/cube-clock',{cube:first,action:'read'},502)).error,/Cube-Identität/); }
      finally { c.info.serial=serial; }
    });
  });
  await test('Erststart ohne Dateien mit mehreren Cubes liefert Live-Daten getrennt',async()=>{
    await freshStart([second,first],'fresh-multiple',async()=>{
      await get('/live-status?start=1');
      const live=await until(async()=>{
        const {cubes}=await get('/live-status');
        return cubes[first]?.rooms && cubes[second]?.rooms && cubes;
      },'Live-Abfrage im Erststart fehlgeschlagen');
      assert.equal(live[first].info.serial,c.info.serial);
      assert.equal(live[second].info.serial,other.info.serial);
      assert.ok(Object.keys(live[first].weeks).length);
      const { entries } = await get('/diagnostics');
      for (const host of [first, second]) assert.ok(entries.some(entry => entry.cube === host && /Räume/.test(entry.message)));
      assert.ok(entries.every(entry => !entry.message.includes(c.info.serial)));
    });
  });
  await test('Leeren Cube ohne Sicherung einrichten und erstes Gerät zuordnen',async()=>{
    const previous={metadata:c.metadata,devices:c.devices,configs:c.configs};
    Object.assign(c,{metadata:Buffer.alloc(0),devices:new Map(),configs:new Map([[c.info.address,c.clock]])});
    try {
      await freshStart([first],'fresh-empty-cube',async()=>{
        const request={cube:first};
        assert.deepEqual((await post('/device-enrollment',{...request,action:'inspect'})).rooms,[]);
        const detected=await post('/device-enrollment',{...request,action:'detect'});
        const item=detected.devices.find(device=>device.address===detected.detected);
        assert.ok(item);
        const assigned=await post('/device-enrollment',{...request,action:'assign',address:item.address,
          serial:item.serial,newRoom:'Erster Raum'});
        assert.equal(assigned.roomName,'Erster Raum');
        const { entries } = await get('/diagnostics');
        assert.ok(entries.some(entry => entry.cube === first && entry.message.includes('leere Raummetadaten')));
        assert.ok(entries.some(entry => entry.cube === first && entry.event === 'Befehl' && entry.message.includes('Gerätemetadaten schreiben')));
        assert.equal((await post(backup,{action:'capture'},201)).backup.devices,1);
      });
    } finally { Object.assign(c,previous); }
  });
  for (const empty of [true, false]) {
    const variant = empty ? 'leer' : 'mehrteilig';
    await test('Metadaten ' + variant + ': Schreibsperren, Diagnose und Dashboard', async () => {
      const originalMetadata = c.metadata;
      try {
        await freshStart([first, second], 'metadata-' + variant, async () => {
          const { backup: saved } = await post(backup, { action: 'capture' }, 201);
          c.metadata = empty ? Buffer.alloc(0) : patchRoomName({ count: 1, data: originalMetadata }, 1, 'Büro');
          c.splitMetadata = !empty;
          const before = c.log.length;
          const reason = empty ? /leere Raummetadaten/ : /mehreren Metadatenblöcken/;
          const enrollmentReason = empty ? /bestehender oder unbekannter Raumzuordnung/ : reason;
          const config = { cube: first, address: wall.address, serial: wall.serial };
          for (const [path, body] of [
            ['/room-name', { cube: first, roomId: 1, name: 'Neuer Name' }],
            ['/device-name', { ...config, name: 'Neuer Name' }],
          ]) assert.match((await post(path, body, 502)).error, reason);
          for (const [action, options] of [
            ['create-room', { name: 'Zusätzlicher Raum' }],
            ['delete-room', { roomId: 1, name: 'Büro', members: [wall.address + '/' + wall.serial] }],
            ['move', { ...selector(wall), roomId: 2 }],
            ['remove', { ...selector(window), force: true }],
            ['display', { ...selector(wall), display: 'actual' }],
          ]) assert.match((await manage(action, options, 409)).error, reason);
          for (const action of ['inspect', 'detect', 'assign']) {
            assert.match((await post('/device-enrollment', {
              ...config, action, newRoom: 'Zusätzlicher Raum',
            }, 409)).error, enrollmentReason);
          }
          const restore = { id: saved.id };
          assert.match((await post(backup, { ...restore, action: 'preview' }, 409)).error, empty ? enrollmentReason : reason);
          assert.match((await post(backup, { ...restore, action: 'restore' }, 409)).error, empty ? enrollmentReason : reason);
          assert.equal((await get(backup + '&job=1')).job, null);
          if (empty) {
            assert.match((await post('/room-temperature', { cube: first, roomId: 1, target: 22 }, 502)).error, reason);
          } else {
            assert.equal((await post(backup, { ...restore, action: 'preview', weeksOnly: true })).preview.names, false);
          }

          await get('/live-status?start=1');
          const live = await until(async () => {
            const { cubes: states } = await get('/live-status');
            return states[second] && states[first];
          }, 'Cube-Zustand fehlt');
          if (empty) {
            assert.match(live.metadataError, reason);
            assert.deepEqual(live.topology, []);
          } else {
            assert.equal(live.metadataBlocks, 2);
            assert.equal(live.rooms[0].name, 'Büro');
            assert.equal(live.topology.length, 4);
          }
          const { entries } = await get('/diagnostics');
          assert.ok(entries.some(entry => entry.cube === first && (empty ? reason : /2 Metadatenblöcke/).test(entry.message)));

          if (process.env.MAX_MANAGER_TEST_BROWSER) {
            await withChrome(origin + '/', process.env.MAX_MANAGER_TEST_BROWSER, async ({ run, request, posts }) => {
              const status = "document.querySelector('#live-note')?.textContent";
              await until(() => run(reason.toString() + '.test(' + status + ')'), 'Sperrhinweis fehlt');
              assert.equal(await run("document.querySelector('#create-room').disabled"), true);
              assert.equal(await run("document.querySelectorAll('.room-card').length"), empty ? 0 : 2);
              assert.equal(await run("document.querySelectorAll('.room-manage').length"), 0);
              if (!empty) assert.ok(await run("document.querySelector('button.metric-soll') !== null"));
              await run(`(() => {
                const cube = document.querySelector('#cube');
                cube.value = ${JSON.stringify(second)};
                cube.dispatchEvent(new Event('change'));
              })()`);
              await until(() => run("document.querySelector('.room-manage') !== null"), 'Normaler Cube bleibt gesperrt');
              assert.equal(await run("document.querySelector('#create-room').disabled"), false);
              assert.deepEqual(posts, []);
              await request('Page.navigate', { url: origin + '/?tab=setup' });
              const buttons = "Array.from(document.querySelectorAll('#cube-setup button'))";
              const start = buttons + ".find(button => button.textContent === 'Anlernen starten')";
              await until(() => run('Boolean(' + start + ')'), 'Anlernansicht fehlt');
              await run(start + '.click()');
              await until(() => run(enrollmentReason.toString() + ".test(document.querySelector('#cube-setup').textContent)"),
                'Sperrhinweis beim Anlernen fehlt');
              assert.deepEqual(posts, [origin + '/device-enrollment']);
            });
          }
          assert.deepEqual(c.log.slice(before).filter(command => !['q:', 'l:'].includes(command)), []);
        });
      } finally {
        c.metadata = originalMetadata;
        delete c.splitMetadata;
      }
    });
  }
  await test('Anlernen überträgt vollständige Räume in Abschlussreihenfolge', async () => {
    const original = fixture.get(first);
    const simulationBefore = {...original};
    const simulation = fakeCube(original.info.address, original.info.serial);
    const members = [...simulation.devices.values()];
    simulation.metadata = Buffer.concat([Buffer.from([0x56,2,2]),room(1,'Büro','AA0001'),
      room(2,'Flur','AA0004'),Buffer.from([4]),...members.map(descriptor),Buffer.from([1])]);
    Object.assign(original, simulation);
    try {
      await freshStart([first], 'enrollment-restore', async data => {
        const {backup: saved}=await post(backup,{action:'capture'},201);
        original.metadata=Buffer.alloc(0);
        original.duty=100;
        original.weekTargets=[];
        for (const device of members) {
          device.roomId=0;
          const config=original.configs.get(device.address);
          config[5]=0;
          if (device.typeId!==4) config.writeUInt16BE((40<<9)|288,device.typeId===3?22:29);
        }
        const empty=await post(backup,{action:'preview',id:saved.id,weeksOnly:true});
        assert.equal(empty.preview.needsEnrollment,true);
        assert.equal(empty.preview.mappings.length,0);
        assert.equal((await get(backup+'&job=1')).job,null);
        async function releaseRadio() {
          assert.deepEqual(original.weekTargets,[]);
          await until(async()=>(await get(backup+'&job=1')).job?.state==='waiting','Restore wartet nicht auf Funkbudget');
          original.duty=2;
          const file=join(data,'settings','cube-restore-job-'+first+'.json');
          const queued=JSON.parse(await readFile(file,'utf8'));
          const temporary=file+'.test';
          await writeJson(temporary,{...queued,nextAt:0});
          await rename(temporary,file);
        }
        const executable = process.env.MAX_MANAGER_TEST_BROWSER;
        if (executable) {
          original.browserEnrollments = [members[3], members[0], members[1], members[2]];
          try {
            await checkRestoreEnrollment({ origin, executable, cube: first, backupId: saved.id, releaseRadio, devices: [
              { address: members[3].address, room: 'Flur', status: 'Wartet auf Funkreserve' },
              { address: members[0].address, room: 'Büro', status: 'Wartet auf vollständiges Anlernen' },
              { address: members[1].address, room: 'Büro', status: 'Wartet auf vollständiges Anlernen' },
              { address: members[2].address, room: 'Büro', status: '0 von 1 Tagen bestätigt' },
            ] });
            console.log('PASS Dashboard-Wiederherstellung mit Weiterleitung, Anlernen und Raumfortschritt');
          } finally {
            delete original.browserEnrollments;
          }
        } else {
          const assign=(device,target)=>post('/device-enrollment',{cube:first,action:'assign',backupId:saved.id,
            restoreWeeks:true,address:device.address,serial:device.serial,...target});
          const hallway=await assign(members[3],{newRoom:'Flur'});
          assert.equal(hallway.weekRestore.rooms.find(item=>item.name==='Flur').pending,1);
          const office=await assign(members[0],{newRoom:'Büro'});
          assert.equal(office.weekRestore.rooms.find(item=>item.name==='Büro').state,'pairing');
          await assign(members[1],{roomId:office.roomId});
          const complete=await assign(members[2],{roomId:office.roomId});
          assert.equal(complete.weekRestore.rooms.find(item=>item.name==='Büro').pending,1);
          await releaseRadio();
        }
        const done=await until(async()=>{
          const {job}=await get(backup+'&job=1');
          return job?.state==='done' && job;
        },'Wochenpläne wurden nicht bestätigt');
        assert.deepEqual(original.weekTargets, ['Flur', 'Büro'].map(name=>rooms(original).find(room=>room.name===name).id));
        assert.ok(done.rooms.every(item=>item.state==='done' && item.pending===0));
        delete original.weekTargets;
      });
    } finally { Object.assign(original,simulationBefore); }
  });
  if(process.env.MAX_MANAGER_TEST_BROWSER) {
    for (const hosts of [[first],[second,first]]) {
      await test('Browser-Erststart mit '+hosts.length+' Cube(s)',async()=>{
        await freshStart(hosts,'fresh-browser-'+hosts.length,async()=>{
          const browserTest=join(source,'tests','max-manager-ui-check.mjs');
          const {stdout}=await execute(process.execPath,[browserTest,origin,process.env.MAX_MANAGER_TEST_BROWSER],{timeout:100_000});
          assert.match(stdout,/PASS Backup & Restore/);
        });
      });
    }
  }
  await test('CLI-Snapshot, Aktivierung und Offline-Exporte',async()=>{
    const cli=(script,...args)=>execute(process.execPath,[join(scratch,script),...args],{cwd:scratch,env,timeout:15_000});
    const library=join(scratch,'cli-snapshots');
    const {stdout}=await cli('refresh-snapshot.mjs','--capture',library,'--activate');
    const generated=stdout.trim().split(/\r?\n/).at(-1);
    const active=(await readFile(join(library,'active'),'utf8')).trim();
    assert.equal(generated,join(library,active));
    const inventory=join(generated,'max-inventory.json');
    const schedules=join(generated,'max-schedules.json');
    for(const file of [inventory,schedules]) {
      const data=await readFile(file,'utf8');
      assert.deepEqual(Object.keys(JSON.parse(data).cubes),[first,second]);
      await writeFile(join(scratch,file===inventory?'max-inventory.json':'max-schedules.json'),data);
    }
    await cli('export-dashboard-data.mjs');
    assert.match(await readFile(join(scratch,'dashboard-data.js'),'utf8'),/^globalThis.maxDashboardData = /);
    const mqtt=JSON.parse((await cli('export-mqtt.mjs',inventory)).stdout);
    assert.ok(mqtt.messages.length>0);
  });
  await start();
  let originalBackup;
  await test('Live-Status, Räume, Batteriesignal und Wochenplan auf zwei Cubes',async()=>{
    await get('/live-status?start=1');
    const data=await until(async()=>{const {cubes}=await get('/live-status');return cubes[second]&&cubes;},'Keine Statusdaten');
    assert.equal(data[first].rooms.length,2);assert.equal(data[first].devices[window.address].windowOpen,false);
    assert.equal(data[second].devices[thermostat.address].batteryLow,false);assert.equal(Object.keys(data[first].weeks[wall.address]).length,7);
  });
  await test('Sicherung erstellen, auflisten, downloaden und löschen',async()=>{
    originalBackup=(await post(backup,{action:'capture'},201)).backup;
    const {backup:temporary}=await post(backup,{action:'capture'},201);
    assert.ok((await get(backup)).backups.some(item=>item.id===temporary.id));
    assert.equal((await get(backup+'&id='+temporary.id)).devices,4);
    assert.equal((await post(backup,{action:'delete',id:temporary.id,confirmed:true})).deleted,temporary.id);
    assert.ok(!(await get(backup)).backups.some(item=>item.id===temporary.id));
  });
  await test('Wiederherstellungsvorschau zeigt aktuelle und gesicherte Werte pro Raum und Gerät', async () => {
    const metadata = c.metadata;
    const config = c.configs.get(wall.address);
    const changed = Buffer.from(config);
    changed[20] = 45;
    c.metadata = patchRoomName({ count: 1, data: metadata }, 1, 'Arbeitszimmer', 'Wohnraum');
    c.metadata = patchDeviceName({ count: 1, data: c.metadata }, wall, 'Wand neu');
    c.configs.set(wall.address, changed);
    try {
      const request = { id: originalBackup.id, action: 'preview' };
      const previousJob = (await get(backup+'&job=1')).job;
      const writes = c.log.filter(command => ['m:', 's:', 't:'].includes(command)).length;
      const { preview } = await post(backup, request);
      assert.equal(preview.configurations, 1);
      assert.deepEqual(preview.changesByRoom, [{
        name: 'Arbeitszimmer',
        changes: [{ field: 'name', current: 'Arbeitszimmer', saved: 'Wohnraum' }],
        devices: [{ name: 'Wand neu', typeId: 3, changes: [
          { field: 'name', current: 'Wand neu', saved: 'Wand' },
          { field: 'maxSetpointC', current: 22.5, saved: 30.5 },
        ] }],
      }]);
      assert.deepEqual((await post(backup, { ...request, weeksOnly: true })).preview.changesByRoom, []);
      if (process.env.MAX_MANAGER_TEST_BROWSER) {
        await withChrome(origin+'/?tab=backup', process.env.MAX_MANAGER_TEST_BROWSER, async ({ run, posts }) => {
          await until(() => run(`(() => {
            const picker = document.querySelector('#cube-backups .backup-actions select');
            const id = ${JSON.stringify(originalBackup.id)};
            if (!picker || picker.disabled || ![...picker.options].some(option => option.value === id)) return false;
            picker.value = id;
            picker.dispatchEvent(new Event('change'));
            [...picker.parentElement.querySelectorAll('button')]
              .find(button => button.textContent === 'Wiederherstellung prüfen').click();
            return true;
          })()`), 'Sicherung fehlt im Browser');
          await until(() => run("document.querySelector('.restore-changes tbody')?.rows.length === 3"), 'Vergleichstabelle fehlt');
          assert.deepEqual(await run(`[...document.querySelectorAll('.restore-changes tr')]
            .map(row => [...row.cells].map(cell => cell.textContent))`), [
            ['Eintrag', 'Eigenschaft', 'Aktuell', 'Gesichert'],
            ['Raumname', 'Name', 'Arbeitszimmer', 'Wohnraum'],
            ['Wand neu · Wandthermostat', 'Name', 'Wand neu', 'Wand'],
            ['Wand neu · Wandthermostat', 'Maximale Solltemperatur', '22,5 °C', '30,5 °C'],
          ]);
          assert.deepEqual(posts.map(url => new URL(url).pathname), ['/cube-backup']);
        });
      }
      assert.deepEqual((await get(backup+'&job=1')).job, previousJob);
      assert.equal(c.log.filter(command => ['m:', 's:', 't:'].includes(command)).length, writes);
    } finally {
      c.metadata = metadata;
      c.configs.set(wall.address, config);
    }
  });
  await test('Cube-Name und Raumreihenfolge speichern',async()=>{
    await post('/cube-names',{cube:first,name:'Test-Cube'});
    assert.equal((await get('/cube-names'))[first],'Test-Cube');
    await post('/room-order',{cube:first,order:[2,1]});
    assert.deepEqual((await get('/room-order'))[first],[2,1]);
  });
  await test('Sollwert, Modus, offene Fenster, Cube-Trennung und Boost-Ablehnung',async()=>{
    const route='/room-temperature';
    assert.equal((await post(route,{cube:first,roomId:1,target:22.5})).confirmed,true);
    assert.equal((await post(route,{cube:first,roomId:1,target:null,mode:'manual'})).confirmed,true);
    assert.equal(thermostat.mode,1);assert.equal(other.devices.get(thermostat.address).target,21);
    window.open=true;
    try {assert.match((await post(route,{cube:first,roomId:1,target:23},502)).error,/Fenster/);}
    finally {window.open=false;}
    await post(route,{cube:first,roomId:1,target:null,mode:'boost'},400);
  });
  await test('Gerätekonfiguration Vorschau, Mehrraumauswahl und Bestätigung',async()=>{
    const route='/device-configuration';
    const changes={comfortC:22,ecoC:16,maxSetpointC:25,minSetpointC:6,temperatureOffsetC:0.5,
      windowOpenC:11,windowOpenMinutes:20,descalingDay:'Montag',descalingHour:13,maxValvePercent:90,valveOffsetPercent:5};
    const input={cube:first,address:wall.address,roomId:1,roomIds:[1,2],allRooms:false,changes};
    const preview=await post(route,{...input,preview:true});
    assert.equal(preview.devices.length,3);
    const result=await post(route,{...input,token:preview.token});
    assert.equal(result.devices.length,3);
    assert.ok(result.devices.every(item=>item.confirmed));
    assert.deepEqual(result.devices.find(item=>item.address===wall.address).fields.sort(),['comfortC','ecoC','maxSetpointC','minSetpointC']);
    assert.deepEqual(result.devices.find(item=>item.address===thermostat.address).fields.sort(),Object.keys(changes).sort());
  });
  await test('Wochenplan auf zwei Räume übertragen und direkt zurücklesen',async()=>{
    const route='/week-program';
    const times=['06:30','07:00','08:00','10:00','11:30','12:00','15:00','22:00','24:00'];
    const friday=times.map((until,index)=>({until,temperatureC:index%2===0?19.5:21}));
    const input={cube:first,rooms:[1,2].map(roomId=>({cube:first,roomId})),days:{Freitag:friday}};
    const preview=await post(route,{...input,preview:true});
    assert.equal(preview.rooms.length,2);
    const result=await post(route,{...input,token:preview.token});
    assert.ok(result.rooms.every(item=>item.confirmed));
    assert.equal(result.rooms[0].thermostats[0].week.Freitag.length,9);
    await post(route,{...input,rooms:[{cube:second,roomId:1}],preview:true},400);
  });
  await test('Restore bündelt Tage, pausiert nach Neustart und wiederholt nur offene Tage nach 90 Sekunden',async()=>{
    const route='/week-program';
    const extraDay={cube:first,rooms:[{cube:first,roomId:1}],days:{Montag:[{until:'24:00',temperatureC:26}]}};
    const dayPreview=await post(route,{...extraDay,preview:true});
    await post(route,{...extraDay,token:dayPreview.token});
    c.duty=100;
    const input={id:originalBackup.id,weeksOnly:true};
    const preview=await post(backup,{...input,action:'preview'});
    assert.equal(preview.preview.radioBlocked,true);
    await post(backup,{...input,action:'restore',token:preview.token},202);
    await until(async()=>{const {job}=await get(backup+'&job=1');return job?.state==='waiting'&&job.radio?.checkedAt;},'Restore wartet nicht');
    const queued=c.log.filter(line=>line==='s:').length;
    await stop();await start();
    assert.equal((await get(backup+'&job=1')).job.active,true);
    assert.equal(c.log.filter(line=>line==='s:').length,queued);
    c.duty=2;
    const file=join(settings,'cube-restore-job-'+first+'.json');
    const readJob=async()=>JSON.parse(await readFile(file,'utf8'));
    async function checkNow(fields={}){
      const current=JSON.parse(await readFile(file,'utf8'));
      const temporary=file+'.test';
      await writeJson(temporary,{...current,...fields,nextAt:0});
      await rename(temporary,file);
      return until(async()=>{
        const state=await readJob();
        return state.state==='done'||(state.nextAt>0&&state.state==='verifying') ? state : null;
      },'Restore wurde nicht fortgesetzt');
    }
    c.heldWeekWrites=[];
    try {
      const firstSend=await checkNow();
      assert.equal(c.heldWeekWrites.length,2);
      const keys=Object.keys(firstSend.sendHistory);
      assert.equal(keys.length,2);
      assert.ok(keys.every(key=>key.startsWith('week-1-')));
      assert.equal(firstSend.sendHistory[keys[0]].retryAt-firstSend.nextAt,80_000);

      const nextRoom=await checkNow();
      assert.equal(c.heldWeekWrites.length,3);
      assert.deepEqual(nextRoom.sendHistory[keys[0]],firstSend.sendHistory[keys[0]]);
      assert.ok(Object.keys(nextRoom.sendHistory).some(key=>key.startsWith('week-2-')));

      const readOnly=await checkNow();
      assert.deepEqual(readOnly.sendHistory,nextRoom.sendHistory);
      assert.equal(c.heldWeekWrites.length,3);

      c.heldWeekWrites[0]();
      const retryKey=keys[1];
      const retried=await checkNow({sendHistory:{...readOnly.sendHistory,
        [retryKey]:{...readOnly.sendHistory[retryKey],retryAt:Date.now()-1}}});
      assert.equal(retried.sendHistory[keys[0]],undefined);
      assert.equal(retried.sendHistory[retryKey].count,2);
      assert.equal(c.heldWeekWrites.length,4);

      c.heldWeekWrites[2]();
      c.heldWeekWrites[3]();
      assert.equal((await checkNow()).state,'done');
    } finally { delete c.heldWeekWrites; }
  });
  async function waitForRestore(check, message, timeout) {
    let latest;
    try {
      return await until(async () => {
        latest = (await get(backup + '&job=1')).job;
        return latest && check(latest) ? latest : null;
      }, message, timeout);
    } catch (error) {
      throw new Error(message + ' · Letzter Auftragsstand: ' + JSON.stringify(latest), { cause: error });
    }
  }
  async function cancelRestore() {
    const result = await until(async () => {
      const response = await fetch(origin + backup, {
        method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'cancel-restore' }),
      });
      const data = await response.json();
      if (response.status === 409 && data.error === 'Ein Cube wird gerade verarbeitet.') return null;
      assert.equal(response.status, 200, JSON.stringify(data));
      return data;
    }, 'Wiederherstellung konnte nicht abgebrochen werden');
    return result.job;
  }
  const restoreCommandCount = () => c.log.filter(line => line === 's:').length;
  await test('Restore bestätigt den ersten Tag, pausiert an der Funkreserve und setzt den Auftrag fort',async()=>{
    const route='/week-program';
    const days=Object.fromEntries(['Montag','Dienstag'].map(day=>[day,[{until:'24:00',temperatureC:26}]]));
    const input={cube:first,rooms:[{cube:first,roomId:1}],days};
    const edit=await post(route,{...input,preview:true});
    await post(route,{...input,token:edit.token});
    const request={id:originalBackup.id,weeksOnly:true,roomId:1};
    const preview=await post(backup,{...request,action:'preview'});
    assert.deepEqual(preview.preview.weeks.map(week => week.days), [['Montag', 'Dienstag']]);
    const before = restoreCommandCount();
    c.weekReplyDuty=75;
    try {
      await post(backup,{...request,action:'restore',token:preview.token},202);
      const paused = await waitForRestore(job => job.state === 'waiting' && job.radio?.duty === 75,
        'Restore pausiert nicht an der Funkreserve', 20_000);
      assert.equal(paused.active, true);
      assert.deepEqual(paused.pending, [preview.preview.weeks[0].name + ' · Dienstag']);
      assert.equal(restoreCommandCount(), before + 1);

      delete c.weekReplyDuty;
      c.duty = 2;
      const file = join(settings, 'cube-restore-job-' + first + '.json');
      const current = JSON.parse(await readFile(file, 'utf8'));
      // Skip the 60-second pause while letting the worker resume the same job.
      const temporary = file + '.test';
      await writeJson(temporary, { ...current, nextAt: 0 });
      await rename(temporary, file);
      const completed = await waitForRestore(job => job.state === 'done', 'Restore hat den offenen Tag nicht bestätigt');
      assert.equal(completed.active, false);
      assert.deepEqual(completed.pending, []);
      assert.equal(restoreCommandCount(), before + 2);
    } finally {
      delete c.weekReplyDuty;
      c.duty = 2;
      await cancelRestore();
    }
  });
  await test('Restore abbrechen und offene Änderungen erhalten',async()=>{
    const route='/week-program';
    const input={cube:first,rooms:[{cube:first,roomId:2}],days:{Samstag:[{until:'24:00',temperatureC:20}]}};
    const plan=await post(route,{...input,preview:true});
    await post(route,{...input,token:plan.token});
    c.duty=100;
    const before = restoreCommandCount();
    try {
      const request={id:originalBackup.id,weeksOnly:true};
      const preview=await post(backup,{...request,action:'preview'});
      await post(backup,{...request,action:'restore',token:preview.token},202);
      const waiting = await waitForRestore(job => job.state === 'waiting' && job.radio?.duty === 100
        && job.nextCheckAt > job.radio.checkedAt,
        'Restore wartet nicht auf Funkreserve');
      const job = await cancelRestore();
      assert.equal(job.state,'cancelled');
      assert.equal(job.active,false);
      assert.equal(job.nextCheckAt, null);
      assert.equal(waiting.pending.length, 1);
      assert.deepEqual(job.pending, waiting.pending);
      assert.equal(restoreCommandCount(), before);
    } finally {
      c.duty=2;
      await cancelRestore();
    }
  });
  await test('Raum anlegen und umbenennen, vorhandenes Gerät umbenennen',async()=>{
    assert.equal((await manage('create-room',{name:'Testzimmer'})).confirmed,true);
    const added=rooms(c).find(item=>item.name==='Testzimmer');assert.ok(added);
    const renamed=await post('/room-name',{cube:first,roomId:added.id,previousName:added.name,name:'Neuer Raum'});
    assert.ok(renamed.rooms.some(item=>item.name==='Neuer Raum'));
    const names=await post('/device-name',{cube:first,address:wall.address,name:'Wand neu'});
    assert.equal(names.deviceNames[wall.address],'Wand neu');
  });
  await test('Wandthermostat-Anzeige umstellen',async()=>{
    assert.equal((await manage('display',{...selector(wall),display:'actual'})).confirmed,true);
    assert.equal((await manage('display',{...selector(wall),display:'target'})).confirmed,true);
  });
  await test('Gerät in anderen Raum verschieben, Gerätefehler erkennen und quittieren',async()=>{
    const target=c.devices.get('AA0004');target.error=true;
    const input={...selector(window),roomId:2};
    assert.equal((await manage('move',input)).faults[0].address,target.address);
    assert.equal((await post('/device-configuration',{cube:first,action:'acknowledge-error',address:target.address})).cleared,true);
    assert.equal((await manage('move',input)).confirmed,true);
    assert.equal(top(c).find(d=>d.address===window.address).roomId,2);
    assert.equal((await post('/device-configuration',{cube:first,action:'inspect-status',address:target.address})).hasStatus,true);
  });
  await test('Gerät anlernen, zuordnen und anschließend umbenennen',async()=>{
    assert.equal((await enrollment('inspect')).devices.length,0);
    const detected=await enrollment('detect'), newDevice=detected.devices.find(d=>d.address==='AA0005');
    assert.equal(detected.detected,newDevice.address);
    const added=rooms(c).find(item=>item.name==='Neuer Raum');
    const assigned=await enrollment('assign',{address:newDevice.address,serial:newDevice.serial,roomId:added.id});
    assert.equal(assigned.roomId,added.id);
    assert.equal(top(c).find(d=>d.address===newDevice.address).roomId,added.id);
    assert.ok(!cubes[first].devices.some(d=>d.address===newDevice.address));
    const request={cube:first,address:newDevice.address,serial:newDevice.serial,name:'Neu angelernt'};
    const writes=c.log.filter(command=>command==='m:').length;
    await post('/device-name',{...request,serial:thermostat.serial},404);
    await post('/device-name',{...request,address:'F0F0F0'},404);
    assert.equal(c.log.filter(command=>command==='m:').length,writes);
    const renamed=await post('/device-name',request);
    assert.equal(renamed.deviceNames[newDevice.address],request.name);
    assert.equal(top(c).find(d=>d.address===newDevice.address).name,request.name);
  });
  await test('Gerät entfernen und Raum einschließlich zugeordnetem Gerät löschen',async()=>{
    await manage('remove',{...selector(wall),force:true},409);
    c.unresponsiveRemoval=window.address;
    try {
      const outstanding=await manage('remove',selector(window));
      assert.equal(outstanding.confirmed,false);
      assert.equal(outstanding.canForceRemove,true);
      assert.match(outstanding.message,/weiterhin.*Zeitlimit/);
      assert.ok(top(c).some(item=>item.address===window.address));
      assert.equal((await manage('remove',{...selector(window),force:true})).confirmed,true);
    } finally { delete c.unresponsiveRemoval; }
    assert.ok(!top(c).some(item=>item.address===window.address));
    const selected=rooms(c).find(item=>item.name==='Neuer Raum');
    const members=top(c).filter(d=>d.roomId===selected.id).map(d=>d.address+'/'+d.serial);
    await manage('delete-room',{roomId:selected.id,name:selected.name,members:[]},409);
    assert.ok(rooms(c).some(item=>item.id===selected.id));
    assert.equal((await manage('delete-room',{roomId:selected.id,name:selected.name,members})).removed,members.length);
    assert.ok(!rooms(c).some(item=>item.id===selected.id));
  });
  await test('Cube-Uhr schreiben und Zeitzone zurücklesen',async()=>{
    const input={cube:first,zone:'Europe/Berlin',automatic:true};
    const result=await post('/cube-clock',{...input,action:'apply'});
    assert.equal(result.zoneConfirmed,true);
    const reread=await post('/cube-clock',{...input,action:'read'});
    assert.equal(reread.zone,'Europe/Berlin');assert.equal(reread.automatic,true);
  });
} finally {
  application?.kill();
  for(const server of servers)server.close();
  for(const item of report)console.log(`${item.result} ${item.label}${item.error?' · '+item.error:''}`);
  if(report.some(item=>item.result==='FAIL')){console.log(log.trim());process.exitCode=1;}
  await delay(200);
  await rm(scratch,{recursive:true,force:true}).catch(()=>{});
}
