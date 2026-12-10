import { decodeConfigurations, thermostatConfiguration } from './decode-configuration.mjs';
import { decodeStatus, deviceStatus } from './decode-status.mjs';
import { readFileSync } from 'node:fs';

const deviceTypes = ['Cube', 'Heizkörperthermostat', 'Heizkörperthermostat Plus',
  'Wandthermostat', 'Fensterkontakt', 'Eco-Taster'];

function decodeMetadata(lines) {
  const blocks = new Map();
  let expectedCount;
  for (const line of lines.filter(line => line.startsWith('M:'))) {
    const match = /^M:([0-9a-f]{2}),([0-9a-f]{2}),([A-Za-z0-9+/]+={0,2})$/i.exec(line);
    if (!match) throw new Error('Ungültiger Metadatenblock');
    const index = Number.parseInt(match[1], 16);
    const count = Number.parseInt(match[2], 16);
    expectedCount ??= count;
    if (count !== expectedCount || index >= count || blocks.has(index)) {
      throw new Error('Widersprüchliche Metadatenblöcke');
    }
    blocks.set(index, Buffer.from(match[3], 'base64'));
  }
  if (!expectedCount || blocks.size !== expectedCount) {
    throw new Error('Unvollständige Metadaten');
  }
  const data = Buffer.concat(Array.from({ length: expectedCount }, (_, i) => blocks.get(i)));
  let offset = 0;
  function take(length) {
    const end = offset + length;
    if (end > data.length) throw new Error('Metadaten enden vorzeitig');
    const bytes = data.subarray(offset, end);
    offset = end;
    return bytes;
  }
  const byte = () => take(1)[0];
  const name = () => take(byte()).toString('utf8');
  take(2);
  const rooms = Array.from({ length: byte() }, () => {
    const id = byte();
    const roomName = name();
    take(3);
    return { id, name: roomName };
  });
  const devices = Array.from({ length: byte() }, () => {
    const typeId = byte();
    const address = take(3).toString('hex').toUpperCase();
    const serial = take(10).toString('ascii');
    const deviceName = name();
    return { address, serial, name: deviceName, typeId, type: deviceTypes[typeId] ?? 'Unbekannt', roomId: byte() };
  });
  return { rooms, devices };
}

function decodeCubeInfo(lines) {
  const header = lines.find(line => line.startsWith('H:'));
  if (!header) return null;
  const [serial, address, firmwareCode] = header.slice(2).split(',');
  if (!/^[A-Za-z0-9]{10}$/.test(serial) || !/^[0-9a-f]{6}$/i.test(address)
      || !/^[0-9a-f]{4}$/i.test(firmwareCode)) {
    throw new Error('Ungültige Cube-Kopfzeile');
  }
  return { serial, address: address.toUpperCase(), firmwareCode: firmwareCode.toUpperCase() };
}

const filename = process.argv[2] ?? 'max-backup.json';
const snapshot = JSON.parse(readFileSync(filename, 'utf8'));
const cubes = {};
for (const [ip, capture] of Object.entries(snapshot.cubes)) {
  try {
    const { rooms, devices } = decodeMetadata(capture.lines);
    const configurations = decodeConfigurations(capture.lines);
    const records = decodeStatus(capture.lines);
    for (const device of devices) {
      device.status = deviceStatus(records.get(device.address), device.typeId);
      const data = configurations.get(device.address);
      device.hasConfiguration = configurations.has(device.address);
      device.configuration = thermostatConfiguration(data, device);
    }
    cubes[ip] = { info: decodeCubeInfo(capture.lines), rooms, devices };
  } catch (error) {
    cubes[ip] = { error: error.message };
    process.exitCode = 1;
  }
}
console.log(JSON.stringify({ captured_at: snapshot.captured_at, cubes }, null, 2));



