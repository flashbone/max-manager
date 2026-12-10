import { readFileSync } from 'node:fs';

import { decodeWeek } from './week-program.mjs';

const [backupPath = 'max-backup.json', inventoryPath = 'max-inventory.json'] = process.argv.slice(2);
const backup = JSON.parse(readFileSync(backupPath, 'utf8'));
const inventory = JSON.parse(readFileSync(inventoryPath, 'utf8'));
if (!backup.captured_at || backup.captured_at !== inventory.captured_at) {
  throw new Error('Sicherung und Inventar stammen aus unterschiedlichen Abfragen');
}

const cubes = {};
for (const [ip, capture] of Object.entries(backup.cubes)) {
  const { rooms, devices } = inventory.cubes[ip];
  const roomNames = new Map(rooms.map(room => [room.id, room.name]));
  const configurations = new Map();
  for (const line of capture.lines.filter(line => line.startsWith('C:'))) {
    const [address, encoded] = line.slice(2).split(',');
    const key = address.toUpperCase();
    if (configurations.has(key)) throw new Error(ip + ': doppelte Konfiguration für ' + key);
    configurations.set(key, Buffer.from(encoded, 'base64'));
  }
  cubes[ip] = devices.filter(device => [1, 2, 3].includes(device.typeId)).map(device => {
    const thermostat = { address: device.address, name: device.name, type: device.type,
      room: roomNames.get(device.roomId) ?? null };
    try {
      return { ...thermostat, week: decodeWeek(configurations.get(device.address), device) };
    } catch (error) {
      process.exitCode = 1;
      return { ...thermostat, error: error.message };
    }
  });
}
console.log(JSON.stringify({ captured_at: backup.captured_at, cubes }, null, 2));

