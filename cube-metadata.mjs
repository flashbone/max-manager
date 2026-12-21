import { createConnection } from 'node:net';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { decodeConfigurations } from './decode-configuration.mjs';
import { decodeStatus } from './decode-status.mjs';

export function readMetadata(lines, { allowEmpty = false } = {}) {
  const metadataLines = lines.filter(line => line.startsWith('M:'));
  if (allowEmpty && metadataLines.length === 1 && metadataLines[0] === 'M:') {
    const { address: cube } = readCubeIdentity(lines);
    const configurations = decodeConfigurations(lines);
    const addresses = new Set([...configurations.keys(), ...decodeStatus(lines).keys()]);
    addresses.delete(cube);
    for (const address of addresses) {
      const record = configurations.get(address);
      if (!record || record.length < 18 || record[5] !== 0) {
        throw new Error('Der Cube meldet leere Raummetadaten, liefert aber noch Gerätedaten mit bestehender oder unbekannter Raumzuordnung. Prüfe den Cube erneut, bevor du Geräte anlernst oder zuordnest.');
      }
    }
    return { count: 1, data: Buffer.from([0x56, 2, 0, 0, 1]) };
  }
  const blocks = new Map();
  let count;
  for (const line of metadataLines) {
    if (line === 'M:') throw new Error('Der Cube meldet leere Raummetadaten');
    const match = /^M:([0-9a-f]{2}),([0-9a-f]{2}),([A-Za-z0-9+/]+={0,2})$/i.exec(line);
    if (!match) throw new Error('Ungültiger Metadatenblock');
    const index = Number.parseInt(match[1], 16);
    const total = Number.parseInt(match[2], 16);
    count ??= total;
    if (total !== count || index >= count || blocks.has(index)) {
      throw new Error('Widersprüchliche Metadatenblöcke');
    }
    const data = Buffer.from(match[3], 'base64');
    if (data.toString('base64') !== match[3]) throw new Error('Ungültige Metadatencodierung');
    blocks.set(index, data);
  }
  if (!count || blocks.size !== count) throw new Error('Unvollständige Metadaten');
  return { count, data: Buffer.concat(Array.from({ length: count }, (_, i) => blocks.get(i))) };
}

export function requireSingleMetadataBlock({ count }) {
  if (count !== 1) {
    throw new Error('Der Cube liefert Raum- und Gerätedaten in mehreren Metadatenblöcken. Diese Aktion ist nur mit einem Metadatenblock möglich.');
  }
}

export function readRooms(data) {
  if (data.length < 4 || data[0] !== 0x56 || data[1] !== 2) throw new Error('Unbekanntes Metadatenformat');
  const decode = new TextDecoder('utf-8', { fatal: true });
  const rooms = [];
  let offset = 3;
  for (let index = 0; index < data[2]; index++) {
    if (offset + 2 > data.length) throw new Error('Unvollständiger Raumdatensatz');
    const id = data[offset++];
    const start = offset;
    const length = data[offset++];
    const end = offset + length;
    if (end + 3 >= data.length || rooms.some(room => room.id === id)) {
      throw new Error('Ungültiger Raumdatensatz');
    }
    rooms.push({ id, name: decode.decode(data.subarray(offset, end)), start, end });
    offset = end + 3;
  }
  return rooms;
}

export function readDevices(data) {
  const rooms = readRooms(data);
  const decode = new TextDecoder('utf-8', { fatal: true });
  const devices = [];
  let offset = rooms.length ? rooms.at(-1).end + 3 : 3;
  const count = data[offset++];
  for (let index = 0; index < count; index++) {
    if (offset + 16 > data.length) throw new Error('Unvollständiger Gerätemetadatensatz');
    const typeId = data[offset];
    const address = data.subarray(offset + 1, offset + 4).toString('hex').toUpperCase();
    const serial = data.subarray(offset + 4, offset + 14).toString('ascii');
    const start = offset + 14;
    const end = start + 1 + data[start];
    if (end >= data.length || devices.some(device => device.address === address)) {
      throw new Error('Ungültiger Gerätemetadatensatz');
    }
    const name = decode.decode(data.subarray(start + 1, end));
    devices.push({ address, serial, typeId, name, roomId: data[end], start, end });
    offset = end + 1;
  }
  return devices;
}

function patchName(metadata, current, name) {
  // Installed Cubes both use one block. Preserve the block layout and all unknown fields.
  requireSingleMetadataBlock(metadata);

  if (!current) throw new Error('Eintrag fehlt auf dem Cube');
  const bytes = Buffer.from(name, 'utf8');
  if (!bytes.length || bytes.length > 50 || /[\u0000-\u001f\u007f]/.test(name)) {
    throw new Error('Name muss 1 bis 50 UTF-8-Bytes ohne Steuerzeichen enthalten');
  }
  const result = Buffer.concat([
    metadata.data.subarray(0, current.start),
    Buffer.from([bytes.length]),
    bytes,
    metadata.data.subarray(current.end),
  ]);
  if (result.toString('base64').length > 1900) throw new Error('Metadatenblock wäre zu groß');
  return result;
}

export function patchRoomName(metadata, roomId, name, previousName) {
  const room = readRooms(metadata.data).find(item => item.id === roomId);
  if (!room) throw new Error('Der Raum fehlt in der aktuellen Raumliste des Cubes.');
  if (previousName !== undefined && room.name !== previousName) {
    throw new Error('Der Raum wurde inzwischen geändert. Bitte versuche es nach der nächsten Aktualisierung erneut.');
  }
  return patchName(metadata, room, name);
}

export function patchDeviceName(metadata, device, name) {
  const current = readDevices(metadata.data).find(item =>
    item.address === device.address && (device.serial === undefined || item.serial === device.serial)
    && (device.typeId === undefined || item.typeId === device.typeId));
  if (!current) {
    throw Object.assign(new Error('Gerät fehlt auf dem Cube oder seine Identität hat sich geändert.'), { code: 'DEVICE_NOT_FOUND' });
  }
  return patchName(metadata, current, name);
}

export function metadataNames(data) {
  return {
    rooms: readRooms(data).map(({ id, name }) => ({ id, name })),
    deviceNames: Object.fromEntries(readDevices(data).map(({ address, name }) => [address, name])),
  };
}

export function readCubeIdentity(lines) {
  const [serial, address, firmwareCode] = lines.find(line => line.startsWith('H:'))?.slice(2).split(',') ?? [];
  if (!/^[A-Za-z0-9]{10}$/.test(serial ?? '') || !/^[0-9a-f]{6}$/i.test(address ?? '')
      || !/^[0-9a-f]{4}$/i.test(firmwareCode ?? '')) {
    throw new Error('Ungültige Cube-Kopfzeile.');
  }
  return { serial, address: address.toUpperCase(), firmwareCode: firmwareCode.toUpperCase() };
}

let diagnostics;

export function setCubeDiagnostics(logger) {
  diagnostics = logger;
}

function observeMetadata(host, lines) {
  if (!diagnostics) return;
  const configurations = lines.filter(line => line.startsWith('C:')).length;
  let message;
  try {
    const { data, count } = readMetadata(lines);
    message = readRooms(data).length + ' Räume, ' + readDevices(data).length + ' Geräte';
    if (count > 1) message += ' · ' + count + ' Metadatenblöcke';
  } catch (error) {
    message = lines.includes('M:') ? 'Der Cube meldet leere Raummetadaten'
      : error instanceof TypeError ? 'Ungültige Namen in den Metadaten' : error.message;
  }
  diagnostics.observe(host, 'Live-Abfrage', message + ' · ' + configurations + ' Konfigurationsblöcke');
}

function commandName(data) {
  if (data.startsWith('s:')) {
    const code = Buffer.from(data.slice(2).trim(), 'base64')[2];
    return ({ 0x10: 'Wochenplan', 0x11: 'Gerätekonfiguration', 0x12: 'Gerätekonfiguration',
      0x20: 'Geräte verknüpfen', 0x21: 'Geräteverknüpfung lösen',
      0x22: 'Gerät einem Raum zuordnen', 0x82: 'Thermostat-Display' })[code] ?? 'Funkbefehl';
  }
  if (/^t:[^,]+,1,/.test(data)) return 'Gerät erzwungen entfernen';
  return ({ 'm:': 'Raum- und Gerätemetadaten schreiben', 'n:': 'Anlernmodus starten',
    'x:': 'Anlernmodus beenden', 't:': 'Gerät entfernen',
    'v:': 'Cube-Uhr einstellen', 'r:': 'Gerätefehler quittieren' })[data.slice(0, 2)];
}

export async function cubeSession(host, expected, complete, timeoutMs = 6000) {
  const socket = createConnection({ host, port: 62910 });
  const reader = createInterface({ input: socket, crlfDelay: Infinity });
  const timeout = setTimeout(() => socket.destroy(new Error('Zeitlimit beim Cube-Zugriff')), timeoutMs);
  const lines = [];
  let identified = false;
  let received = false;
  let lastCommand;
  const writer = {
    write(data, ...options) {
      if (diagnostics) {
        lastCommand = commandName(data);
        if (lastCommand) diagnostics.record(host, 'Befehl', lastCommand + ' · an Cube gesendet');
      }
      return socket.write(data, ...options);
    },
  };
  try {
    const iterator = reader[Symbol.asyncIterator]();
    async function readLine() {
      const { value, done } = await iterator.next();
      if (done) throw new Error('Cube hat die Verbindung beendet');
      if (lastCommand && /^S:[0-9a-f]{2},[01],[0-9a-f]{2}$/i.test(value)) {
        diagnostics.record(host, 'Cube-Rückmeldung', lastCommand + ' · ' + value);
        lastCommand = undefined;
      }
      return value;
    }
    for (;;) {
      const line = await readLine();
      if (line.startsWith('H:')) {
        const { serial, address } = readCubeIdentity([line]);
        if (expected !== null && (serial !== expected?.serial || address !== expected?.address)) {
          throw new Error('Cube-Identität stimmt nicht überein');
        }
        identified = true;
      }
      lines.push(line);
      if (line.startsWith('L:') && identified) {
        received = true;
        observeMetadata(host, lines);
        const result = await complete(lines, writer, readLine);
        await new Promise((resolve, reject) => {
          const fail = error => reject(error);
          socket.once('error', fail);
          socket.end('q:\r\n', () => {
            socket.removeListener('error', fail);
            resolve();
          });
        });
        return result;
      }
    }

  } catch (error) {
    if (!received) diagnostics?.observe(host, 'Verbindungsfehler',
      (error.code ?? error.message) + (lines.includes('M:') ? ' · Leere Raummetadaten empfangen' : ''));
    throw error;
  } finally {
    clearTimeout(timeout);
    reader.close();
    socket.destroy();
  }
}

async function writeMetadata(socket, data) {
  await new Promise((resolve, reject) => {
    socket.write('m:00,' + data.toString('base64') + '\r\n',
      error => error ? reject(error) : resolve());
  });
  await delay(300);
}

export async function renameRoom(host, expected, roomId, name, backup, previousName) {
  const result = await renameMetadata(host, expected, data => patchRoomName(data, roomId, name, previousName), backup);
  return metadataNames(result).rooms;
}

export async function renameDevice(host, expected, device, name, backup) {
  const result = await renameMetadata(host, expected, data => patchDeviceName(data, device, name), backup);
  return metadataNames(result).deviceNames;
}

async function renameMetadata(host, expected, patch, backup) {
  const updated = await cubeSession(host, expected, async (lines, socket) => {
    const original = readMetadata(lines);
    const patched = patch(original);
    if (patched.equals(original.data)) return patched;
    await backup(original.data);
    await writeMetadata(socket, patched);
    return patched;
  });

  return verifyMetadata(host, expected, updated);
}

export async function restoreVerifiedMetadata(host, expected, previous, updated) {
  await renameMetadata(host, expected, metadata => {
    requireSingleMetadataBlock(metadata);
    if (!metadata.data.equals(previous)) {
      throw new Error('Metadaten haben sich seit der Vorschau geändert.');
    }
    return updated;
  }, async () => {});
}

async function verifyMetadata(host, expected, updated) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await delay(attempt ? 700 : 300);
    try {
      const verified = await cubeSession(host, expected, lines => readMetadata(lines).data);
      if (verified.equals(updated)) return verified;
    } catch {}
  }
  throw new Error('Der Cube hat die Umbenennung beim Zurücklesen nicht bestätigt.');
}

export async function restoreMissingRoomMetadata(host, expected, saved, roomId, name) {
  const original = readMetadata(saved);
  const expectedDevices = deviceConfigurationIdentities(saved);
  const patched = patchRoomName(original, roomId, name);
  await cubeSession(host, expected, async (lines, socket) => {
    if (lines.filter(line => line.startsWith('M:')).join() !== 'M:') {
      throw new Error('Wiederherstellung nur möglich, wenn der Cube leere Raummetadaten meldet');
    }
    const currentDevices = deviceConfigurationIdentities(lines);
    if (!expectedDevices.length || JSON.stringify(currentDevices) !== JSON.stringify(expectedDevices)) {
      throw new Error('Geräteidentitäten oder Raumzuordnungen stimmen nicht mit der Sicherung überein');
    }
    await writeMetadata(socket, patched);
  });
  return metadataNames(await verifyMetadata(host, expected, patched)).rooms;
}

function deviceConfigurationIdentities(lines) {
  return lines.filter(line => line.startsWith('C:')).map(line => {
    const [address, encoded] = line.slice(2).split(',');
    const record = Buffer.from(encoded, 'base64');
    if (record.length < 18 || record.subarray(1, 4).toString('hex').toUpperCase() !== address.toUpperCase()) {
      throw new Error('Ungültiger Gerätekonfigurationsdatensatz');
    }
    return [address.toUpperCase(), record[4], record[5], record.subarray(8, 18).toString('ascii')];
  }).filter(([, type]) => type !== 0).sort((a, b) => a[0].localeCompare(b[0]));
}



