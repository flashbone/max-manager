import { createConnection } from 'node:net';
import { createInterface } from 'node:readline';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { readMetadata, readRooms, readDevices } from './cube-metadata.mjs';
import { decodeStatus, deviceStatus } from './decode-status.mjs';
import { decodeConfigurations, thermostatConfiguration } from './decode-configuration.mjs';

const [path, host, roomSelector, value, requestedMode = '', ...extra] = process.argv.slice(2);
const modeBits = { auto: 0, manual: 1 };
const readOnly = value === '--read';
const modeOnly = value === '--mode';
const target = Number(value);
if (!path || !host || !roomSelector || !value || extra.length || (!readOnly && !modeOnly && (target < 5 || target > 30
    || !Number.isInteger(target * 2))) || (modeOnly && !requestedMode) || (requestedMode && !Object.hasOwn(modeBits, requestedMode))) {
  throw new Error('Aufruf: node set-room-temperature.mjs <Inventar> <Cube-IP> <Raum> <Sollwert>');
}
const stored = JSON.parse(await readFile(path, 'utf8'));
const identity = stored.cubes ? stored.cubes[host]?.info : stored;
if (!identity?.serial || !identity.address) throw new Error('Cube-Identität fehlt');
const socket = createConnection({ host, port: 62910 });
const lines = createInterface({ input: socket, crlfDelay: Infinity });
const iterator = lines[Symbol.asyncIterator]();
const timeout = setTimeout(() => socket.destroy(new Error('Zeitlimit beim Cube-Zugriff')), 25000);
const topologyLines = [];
async function read(prefix) {
  for (;;) {
    const { value: line, done } = await iterator.next();
    if (done) throw new Error('Verbindung endete vor ' + prefix);
    if (line.startsWith('M:') || line.startsWith('C:')) topologyLines.push(line);
    if (line.startsWith(prefix)) return line;
  }
}

function states(line, devices) {
  const records = decodeStatus([line]);
  return devices.map(device => deviceStatus(records.get(device.address), device.typeId));
}

try {
  const [serial, address] = (await read('H:')).slice(2).split(',');
  if (serial !== identity.serial || address?.toUpperCase() !== identity.address) {
    throw new Error('Cube-Identität stimmt nicht mit dem Inventar überein');
  }
  const initial = await read('L:');
  const { data } = readMetadata(topologyLines);
  const id = /^--room-id=(\d+)$/.exec(roomSelector)?.[1];
  const rooms = readRooms(data).filter(room => id === undefined ? room.name === roomSelector : room.id === Number(id));
  if (rooms.length !== 1 || rooms[0].id < 1) throw new Error('Raum fehlt in der aktuellen Raumliste oder ist nicht eindeutig.');
  const room = rooms[0];
  const devices = readDevices(data);
  const members = devices.filter(device => device.roomId === room.id);
  const heaters = members.filter(device => [1, 2, 3].includes(device.typeId));
  const windows = members.filter(device => device.typeId === 4);
  const representative = heaters.find(device => device.typeId === 3) ?? heaters[0];
  if (!representative) throw new Error('Kein Thermostat im aktuellen Raum.');
  const contacts = states(initial, windows);
  const windowsClosed = contacts.every(status => status?.windowOpen === false && !status.linkError);
  const before = states(initial, heaters);
  const report = (statuses, confirmed) => console.log(JSON.stringify({
    confirmed, windowsClosed,
    thermostats: heaters.map((heater, index) => ({ address: heater.address, name: heater.name, ...statuses[index] })),
  }));
  if (readOnly) {
    report(before, false);
  } else {
    if (contacts.some(status => status?.linkError)) throw new Error('Ein Fenster- oder Türkontakt meldet einen Funkverbindungsfehler.');
    if (!windowsClosed) throw new Error('Mindestens ein Fenster ist offen oder sein Status ist unbekannt');
    const configurations = decodeConfigurations(topologyLines);
    if ([...configurations].some(([address, record]) => [1, 2, 3].includes(record[4])
      && record[5] === room.id && !heaters.some(device => device.address === address))) {
      throw new Error('Der Cube meldet weitere Thermostate in dieser Funkgruppe. Die Zuordnung muss zuerst geprüft werden.');
    }
    const limits = heaters.map(device => {
      const record = configurations.get(device.address);
      if (record?.[5] !== room.id) throw new Error(device.name + ' meldet keine bestätigte Funkgruppe für diesen Raum.');
      return thermostatConfiguration(record, device);
    });
    const validTarget = setpoint => Number.isInteger(setpoint * 2) && limits.every(config =>
      config && setpoint >= config.minSetpointC && setpoint <= config.maxSetpointC);
    if (!modeOnly && !validTarget(target)) throw new Error('Sollwert außerhalb der aktuellen Gerätegrenzen.');
    const mode = requestedMode || before[0]?.mode;
    const setpoint = modeOnly ? before[0]?.targetTemperatureC : target;
    if (modeOnly && (setpoint == null || !validTarget(setpoint)
        || !before.every(status => status?.targetTemperatureC === setpoint))) {
      throw new Error('Für den Moduswechsel müssen alle Thermostate denselben Sollwert melden.');
    }
    if (!Object.hasOwn(modeBits, mode)
        || !before.every(s => s?.targetTemperatureC != null
        && (Object.hasOwn(modeBits, s.mode) || s.mode === 'boost') && (requestedMode || s.mode === mode))) {
      throw new Error('Betriebsmodus im Raum nicht eindeutig');
    }
    if (before.every(s => s.targetTemperatureC === setpoint && s.mode === mode)) {
      report(before, true);
    } else {
      const roomAddress = data.subarray(room.end, room.end + 3).toString('hex').toUpperCase();
      const destination = heaters.find(device => device.address === roomAddress) ?? representative;
      const payload = Buffer.concat([
        Buffer.from('000440000000' + destination.address, 'hex'),
        Buffer.from([room.id, setpoint * 2 + (modeBits[mode] << 6)]),
      ]);
      socket.write('s:' + payload.toString('base64') + '\r\n');
      const response = await read('S:');
      const fields = /^S:([0-9a-f]{2}),([01]),([0-9a-f]{2})$/i.exec(response.trim());
      if (!fields) throw new Error('Cube meldet ein unbekanntes Antwortformat.');
      const [, duty, result, slots] = fields;
      if (result !== '0') {
        throw new Error('Cube hat den Befehl abgelehnt (' + response.trim() + ', Funkbudget belegt: '
          + Number.parseInt(duty, 16) + ' %, freie Plätze: ' + Number.parseInt(slots, 16) + ').');
      }
      let after;
      for (let attempt = 0; attempt < 5; attempt++) {
        await delay(attempt === 0 ? 500 : 2000);
        socket.write('l:\r\n');
        after = states(await read('L:'), heaters);
        if (after.every(s => s?.mode === mode && (modeOnly || s.targetTemperatureC === setpoint))) break;
      }
      report(after, after.every(s => s?.mode === mode && (modeOnly || s.targetTemperatureC === setpoint)));
    }
  }
} finally {
  clearTimeout(timeout);
  lines.close();
  socket.destroy();
}








