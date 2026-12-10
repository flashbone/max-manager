import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const origin = new URL(process.argv[2]).origin;
const executable = process.argv[3] ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const profile = await mkdtemp(join(tmpdir(), 'max-manager-ui-'));
const browser = spawn(executable, ['--headless', '--disable-gpu', '--no-first-run', '--disable-background-networking',
  '--remote-debugging-port=0', '--user-data-dir='+profile, origin+'/'], { windowsHide:true, stdio:'ignore' });
let socket, run;
async function until(check, label, timeout=16_000) {
  const end=Date.now()+timeout;
  while(Date.now()<end){const result=await check();if(result)return result;await delay(200);}
  throw new Error(label);
}
try {
  const tab=await until(async()=>{
    try{
      const port=(await readFile(join(profile,'DevToolsActivePort'),'utf8')).split(/\r?\n/)[0];
      return (await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(tab=>tab.url===origin+'/');
    }catch{return null;}
  },'Browser konnte nicht geöffnet werden');
  socket=new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject;});
  let next=0;
  const pending=new Map(),posts=[];
  socket.onmessage=event=>{
    const message=JSON.parse(event.data);pending.get(message.id)?.(message);
    if(message.method==='Network.requestWillBeSent'&&message.params.request.method==='POST')posts.push(message.params.request.url);
  };
  const request=(method,params={})=>new Promise((resolve,reject)=>{
    const id=++next;pending.set(id,message=>{pending.delete(id);message.error?reject(new Error(message.error.message)):resolve(message.result);});
    socket.send(JSON.stringify({id,method,params}));
  });
  run=async expression=>{
    const response=await request('Runtime.evaluate',{expression,returnByValue:true});
    if(response.exceptionDetails)throw new Error(response.exceptionDetails.exception?.description??response.exceptionDetails.text);
    return response.result?.value;
  };
  await request('Network.enable');
  const cards="document.querySelectorAll('#devices .room-card')";
  const card="document.querySelector('#devices .room-card')";
  const change=(selector,value)=>run(`(()=>{const n=document.querySelector(${JSON.stringify(selector)});n.value=${JSON.stringify(value)};n.dispatchEvent(new Event('change'));})()`);
  const {hosts}=await (await fetch(origin+'/cube-hosts')).json();
  await until(()=>run(`document.querySelector('#cube')?.options.length===${hosts.length}`),'Cube-Auswahl fehlt');
  assert.deepEqual(await run("Array.from(document.querySelector('#cube').options, option => option.value)"),hosts);
  for (const host of hosts) {
    await change('#cube',host);
    await until(()=>run(cards+'.length > 0'),'Räume für '+host+' fehlen',38_000);
  }
  await change('#cube',hosts[0]);
  assert.equal(await run(card+".querySelector('.device-disclosure').open"),false);
  assert.ok(await run(card+".querySelector('.battery-status').textContent.length > 0"));
  for(const style of ['compact','monitor','focus']){
    await change('#room-design',style);
    assert.equal(await run("document.querySelector('#devices').dataset.roomDesign"),style);
  }
  const colors=new Set();
  for(const scheme of ['sage','blue','sand','lavender','graphite']){
    await change('#room-color',scheme);
    colors.add(await run('getComputedStyle(document.documentElement).backgroundColor'));
  }
  assert.equal(colors.size,5);
  await run(card+".querySelector('.room-section-group').open=true");
  await run(card+".querySelector('.device-disclosure').open=true");
  assert.ok(await run(card+".querySelector('.room-devices article:first-child .primary-device')!==null"));
  assert.ok(await run(card+".textContent.includes('Wochenprogramm')"));
  assert.ok(await run(card+".textContent.includes('Gerätekonfiguration')"));
  await run(card+".querySelector('.option-info').click()");
  assert.equal(await run(card+".querySelector('.option-info').getAttribute('aria-expanded')"),'true');
  for (const control of ['metric-soll','metric-mode']) {
    await run(card+`.querySelector('button.${control}').click()`);
    assert.equal(await run(card+`.querySelector('button.${control}').getAttribute('aria-expanded')`),'true');
  }
  await change('#room',await run("document.querySelector('#room option:nth-child(2)').value"));
  await until(()=>run(cards+'.length === 1'),'Einzelraumfilter fehlt');
  await change('#cube',hosts.at(-1));
  await until(()=>run(cards+'.length > 0'),'Räume der letzten Cube-Auswahl fehlen');
  const status=()=>run("document.querySelector('#live-note').textContent");
  const initial=await status();
  assert.match(initial,/30 Sekunden/);
  await until(async()=>{const text=await status();return text&&text!==initial&&text.includes('30 Sekunden');},'Keine neue automatische Live-Abfrage',40_000);
  console.log('PASS Live-Ansicht, Cube-Auswahl, Filter, periodische Statusabfrage, Designs, Farben, Batteriestatus, Geräteansicht, Hauptgerät, Geräteinfo und Sollwert-/Modusdialoge');
  for(const [tab,name] of [['backup','Backup & Restore'],['setup','Ersteinrichtung']]){
    await request('Page.navigate',{url:origin+'/?tab='+tab});
    await until(()=>run(`location.search===${JSON.stringify('?tab='+tab)}&&document.querySelector('nav [aria-current=page]')?.textContent===${JSON.stringify(name)}`),'Tab '+name+' fehlt');
    assert.equal(await run('document.documentElement.dataset.colorTheme'),'graphite');
    const selector=tab==='backup'?'#cube-backups > article':'#cube-setup > article:first-child form > label:first-child select option';
    await until(()=>run(`document.querySelectorAll(${JSON.stringify(selector)}).length===${hosts.length}`),'Cube-Liste in '+name+' fehlt');
  }
  assert.deepEqual(posts,[]);
  console.log('PASS Backup & Restore, Ersteinrichtung und gespeicherte Palette; keine schreibenden HTTP-Aufrufe');
}catch(error){
  console.error(error);
  if(run) console.error(await run("({status:document.querySelector('#status')?.textContent,cube:document.querySelector('#cube')?.value,cards:document.querySelectorAll('.room-card').length,notes:document.querySelector('#live-note')?.textContent})").catch(()=>null));
  process.exitCode=1;
}finally{
  socket?.close();browser.kill();await delay(300);await rm(profile,{recursive:true,force:true}).catch(()=>{});
}
