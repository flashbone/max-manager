import { setTimeout as delay } from 'node:timers/promises';
import { cubeSession, readMetadata, readRooms, readDevices, requireSingleMetadataBlock, restoreVerifiedMetadata } from './cube-metadata.mjs';
import { decodeConfigurations } from './decode-configuration.mjs';
import { decodeStatus, deviceStatus } from './decode-status.mjs';

const types = ['', 'Heizkörperthermostat', 'Heizkörperthermostat Plus', 'Wandthermostat', 'Fensterkontakt', 'Eco-Taster'];
const isThermostat = device => [1, 2, 3].includes(device.typeId);

function topology(lines, { allowEmpty = false, writable = true } = {}) {
  const metadata = readMetadata(lines, { allowEmpty });
  if (writable) requireSingleMetadataBlock(metadata);
  return { rooms: readRooms(metadata.data), devices: readDevices(metadata.data), data: metadata.data };
}

function configured(lines, identity) {
  return [...decodeConfigurations(lines)].flatMap(([address, bytes]) => {
    if (address === identity.address || bytes.length < 18 || !types[bytes[4]]
        || bytes.subarray(1, 4).toString('hex').toUpperCase() !== address) return [];
    return [{ address, typeId: bytes[4], serial: bytes.subarray(8, 18).toString('ascii') }];
  });
}
const sameDevice = (a, b) => a.address === b.address && a.serial === b.serial && a.typeId === b.typeId;

export function enrollmentOptions(lines, identity, savedLines) {
  const live = topology(lines, { allowEmpty: true });
  const saved = savedLines ? topology(savedLines, { allowEmpty: true, writable: false }) : { devices: [], rooms: [] };
  const rooms = live.rooms.map(({ id, name }) => ({ id, name }));
  const devices = configured(lines, identity).filter(device => !live.devices.some(item => sameDevice(item, device)));
  return {
    rooms,
    devices: devices.map(device => {
      const old = saved.devices.find(item => item.serial === device.serial && item.typeId === device.typeId);
      const oldRoom = saved.rooms.find(item => item.id === old?.roomId);
      const archivedName = oldRoom?.name;
      const currentRoom = rooms.find(room => room.name === archivedName);
      return { ...device, name: old?.name || types[device.typeId], type: types[device.typeId],
        suggested: currentRoom ?? (oldRoom && { id: oldRoom.id, name: archivedName, create: true }) };
    }),
  };
}

export async function detectDevice(host, identity, saved, seconds = 60) {
  let detected;
  let opened = false;
  try {
    await cubeSession(host, identity, async (lines, socket, readLine) => {
      topology(lines, { allowEmpty: true });
      opened = true;
      socket.write('n:' + seconds.toString(16).padStart(4, '0') + '\r\n');
      for (;;) {
        const line = await readLine();
        if (!line.startsWith('N:') || line.length === 2) continue;
        const message = Buffer.from(line.slice(2), 'base64');
        if (message.length < 14 || !types[message[0]]) continue;
        detected = { typeId: message[0], address: message.subarray(1, 4).toString('hex').toUpperCase(),
          serial: message.subarray(4, 14).toString('ascii') };
        socket.write('x:\r\n');
        await delay(250);
        return;
      }
    }, (seconds + 5) * 1000);
  } catch (error) {
    if (!opened) throw error;
  }
  await delay(350);
  const options = await cubeSession(host, identity, lines => enrollmentOptions(lines, identity, saved));
  return { ...options, detected: options.devices.find(device => detected && sameDevice(device, detected))?.address };
}

function labelBytes(name) {
  if (typeof name !== 'string' || name !== name.trim() || /[\u0000-\u001f\u007f]/.test(name)) throw new Error('Ungültiger Name.');
  const bytes = Buffer.from(name, 'utf8');
  if (!bytes.length || bytes.length > 50) throw new Error('Name muss 1 bis 50 UTF-8-Bytes enthalten.');
  return bytes;
}

function buildAssignment(current, device, choice) {
  const usedIds = new Set(current.rooms.map(room => room.id));
  const existing = choice.roomId != null ? current.rooms.find(room => room.id === choice.roomId) : null;
  if (choice.roomId != null && !existing) throw new Error('Der ausgewählte Raum ist nicht mehr vorhanden.');
  const roomName = existing?.name ?? choice.newRoom;
  const roomBytes = labelBytes(roomName);
  if (!existing && current.rooms.some(room => room.name === roomName)) throw new Error('Ein Raum mit diesem Namen existiert bereits.');
  const roomId = existing?.id ?? (choice.suggestedId > 0 && !usedIds.has(choice.suggestedId)
    ? choice.suggestedId : Array.from({ length: 255 }, (_, index) => index + 1).find(id => !usedIds.has(id)));
  if (!roomId || current.devices.length >= 255) throw new Error('Keine freie Raum- oder Geräte-ID.');
  const name = labelBytes(device.name);
  const address = Buffer.from(device.address, 'hex');
  const record = Buffer.concat([Buffer.from([device.typeId]), address,
    Buffer.from(device.serial, 'ascii'), Buffer.from([name.length]), name, Buffer.from([roomId])]);
  const lastRoom = current.rooms.at(-1);
  const lastDevice = current.devices.at(-1);
  const deviceStart = lastRoom ? lastRoom.end + 4 : 4;
  const deviceEnd = lastDevice ? lastDevice.end + 1 : deviceStart;
  const master = existing ? Buffer.from(current.data.subarray(existing.end, existing.end + 3)) : Buffer.alloc(3);
  const roomRecords = current.rooms.map(room => {
    const raw = Buffer.from(current.data.subarray(room.start - 1, room.end + 3));
    if (room.id === roomId && !master.some(Boolean) && [1, 2].includes(device.typeId)) address.copy(raw, raw.length - 3);
    return raw;
  });
  if (!existing) roomRecords.push(Buffer.concat([Buffer.from([roomId, roomBytes.length]), roomBytes,
    [1, 2].includes(device.typeId) ? address : Buffer.alloc(3)]));
  const data = Buffer.concat([current.data.subarray(0, 2), Buffer.from([roomRecords.length]), ...roomRecords,
    Buffer.from([current.devices.length + 1]), current.data.subarray(deviceStart, deviceEnd), record,
    current.data.subarray(deviceEnd)]);
  if (data.toString('base64').length > 1900) throw new Error('Metadatenblock würde zu groß.');
  return { data, roomId, roomName, master: master.toString('hex').toUpperCase() };
}

async function send(socket, readLine, code, address, payload, flags = 0) {
  const data = Buffer.concat([Buffer.from([0, flags, code, 0, 0, 0]), Buffer.from(address, 'hex'), payload]);
  socket.write('s:' + data.toString('base64') + '\r\n');
  let reply;
  do { reply = await readLine(); } while (!reply.startsWith('S:'));
  if (reply.slice(2).split(',')[1] !== '0') throw new Error('Cube hat die Zuordnung abgelehnt (' + reply + ').');
  await delay(250);
}

function changedDeviceMetadata(current, device, destination) {
  const members = current.devices.filter(item => item.address !== device.address);
  if (destination) members.push({ ...device, roomId: destination.id });
  const rooms = current.rooms.map(room => {
    const record = Buffer.from(current.data.subarray(room.start - 1, room.end + 3));
    if (room.id !== device.roomId && room.id !== destination?.id) return record;
    const address = current.data.subarray(room.end, room.end + 3).toString('hex').toUpperCase();
    const thermostats = members.filter(item => item.roomId === room.id && isThermostat(item));
    if (thermostats.some(item => item.address === address)) return record;
    const replacement = thermostats.find(item => [1, 2].includes(item.typeId)) ?? thermostats[0];
    record.fill(0, record.length - 3);
    if (replacement) Buffer.from(replacement.address, 'hex').copy(record, record.length - 3);
    return record;
  });
  const records = current.devices.flatMap(item => {
    if (item.address === device.address && !destination) return [];
    const record = Buffer.from(current.data.subarray(item.start - 14, item.end + 1));
    if (item.address === device.address) record[record.length - 1] = destination.id;
    return [record];
  });
  const end = current.devices.at(-1).end + 1;
  return Buffer.concat([current.data.subarray(0, 3), ...rooms, Buffer.from([records.length]),
    ...records, current.data.subarray(end)]);
}

function linkable(a, b) {
  return (isThermostat(a) || isThermostat(b)) && !(isThermostat(a) && isThermostat(b)
    && (a.typeId === 3) === (b.typeId === 3));
}

export async function manageDevice(host, identity, choice, backup) {
  let safetyId;
  let changed = false;
  let removal;
  let removalFeedback;
  try {
    const planned = await cubeSession(host, identity, async (lines, socket, readLine) => {
      const current = topology(lines);
      const device = current.devices.find(item => item.address === choice.address && item.serial === choice.serial);
      if (!device || device.roomId !== choice.sourceRoomId) throw new Error('Gerät oder bisheriger Raum hat sich geändert.');
      const moving = choice.action === 'move';
      if (choice.force && (moving || device.typeId !== 4)) {
        throw new Error('Erzwungenes Entfernen ist nur für Fenster- und Türkontakte möglich.');
      }
      const destination = moving ? current.rooms.find(room => room.id === choice.roomId) : null;
      if (moving && (!destination || destination.id === device.roomId)) throw new Error('Ungültiger Zielraum.');
      const data = changedDeviceMetadata(current, device, destination);
      if (data.toString('base64').length > 1900) throw new Error('Metadatenblock wäre zu groß.');
      const address = Buffer.from(device.address, 'hex');
      if (!moving) {
        safetyId = await backup(lines);
        changed = true;
        removal = { device, destination };
        // The second field is the Cube protocol's force flag.
        socket.write('t:01,' + (choice.force ? '1' : '0') + ',' + address.toString('base64') + '\r\n');
        let reply;
        do { reply = await readLine(); } while (!reply.startsWith('A:') && !reply.startsWith('S:'));
        if (!reply.startsWith('A:')) removalFeedback = 'Cube meldet keine Löschbestätigung (' + reply + ').';
        return removal;
      }
      const former = current.devices.filter(item => item.address !== device.address && item.roomId === device.roomId
        && linkable(item, device));
      const next = current.devices.filter(item => item.roomId === destination.id && linkable(item, device));
      const config = decodeConfigurations(lines);
      const status = decodeStatus(lines);
      const participants = [device, ...former, ...next];
      const checked = current.devices.filter(item => item.roomId === destination.id || participants.includes(item));
      const faults = checked.filter(item => status.get(item.address)?.[5] & 0x08)
        .map(({ address, name, roomId, typeId }) => ({
          address, name, roomId, canAcknowledge: isThermostat({ typeId }),
          roomName: current.rooms.find(room => room.id === roomId)?.name ?? 'Ohne Raum',
        }));
      if (faults.length) return { confirmed: false, faults };
      const issues = participants.flatMap(item => {
        const record = config.get(item.address);
        const reason = record && record[5] !== item.roomId ? 'abweichende Raum-ID ' + record[5]
          : !record && !status.has(item.address) ? 'Status und Konfiguration fehlen am Cube' : '';
        if (!reason) return [];
        const room = current.rooms.find(room => room.id === item.roomId)?.name ?? 'Ohne Raum';
        return [room + ' · ' + item.name + ': ' + reason];
      });
      if (issues.length) throw new Error('Raumwechsel vor dem Senden abgebrochen. ' + issues.join(' / ') + '.');
      const header = lines.find(line => line.startsWith('H:')).slice(2).split(',');
      const duty = Number.parseInt(header[5], 16), slots = Number.parseInt(header[6], 16);
      if (!(duty < 100 && slots >= 2 * (former.length + next.length) + 1)) {
        throw new Error('Funkbudget oder freie Plätze reichen für den Raumwechsel nicht aus.');
      }
      safetyId = await backup(lines);
      changed = true;
      for (const [peers, code] of [[former, 0x21], [next, 0x20]]) {
        for (const peer of peers) {
          try {
            await send(socket, readLine, code, peer.address, Buffer.concat([Buffer.from([0]), address, Buffer.from([device.typeId])]));
            await send(socket, readLine, code, device.address,
              Buffer.concat([Buffer.from([0]), Buffer.from(peer.address, 'hex'), Buffer.from([peer.typeId])]));
          } catch (error) {
            const operation = code === 0x21 ? 'Alte Verknüpfung lösen' : 'Neue Verknüpfung setzen';
            throw new Error(operation + ' (' + peer.name + ' ↔ ' + device.name + '): ' + error.message);
          }
        }
      }
      await send(socket, readLine, 0x22, device.address, Buffer.from([0, destination.id]));
      socket.write('m:00,' + data.toString('base64') + '\r\n');
      await delay(350);
      return { device, destination };
    }, choice.action === 'remove' ? 8_000 : 28_000).catch(error => {
      if (!removal) throw error;
      removalFeedback = error.message;
      return removal;
    });
    if (planned.faults) return planned;
    const { device, destination } = planned;
    let cleanedMetadata = false;
    for (let attempt = 0; attempt < 4; attempt++) {
      await delay(attempt ? 1500 : 500);
      const confirmed = await cubeSession(host, identity, async (lines, socket) => {
        const current = topology(lines, { allowEmpty: !destination });
        const item = current.devices.find(entry => entry.address === device.address);
        const record = decodeConfigurations(lines).get(device.address);
        if (destination) return item?.roomId === destination.id && item.serial === device.serial
          && (!record || record[5] === destination.id);
        if (record || decodeStatus(lines).has(device.address)) return false;
        if (!item) return true;
        if (cleanedMetadata) return false;
        // The Cube has deleted the radio device but may still publish its old room list.
        if (item.serial !== device.serial || item.roomId !== device.roomId) throw new Error('Geräteeintrag hat sich geändert.');
        const updated = changedDeviceMetadata(current, item, null);
        cleanedMetadata = true;
        socket.write('m:00,' + updated.toString('base64') + '\r\n');
        await delay(350);
        return false;
      });
      if (confirmed) return { confirmed, roomName: destination?.name, safetyId };
    }
    if (!destination) {
      return { confirmed: false, safetyId, canForceRemove: device.typeId === 4 && !choice.force,
        message: 'Der Cube führt das Gerät weiterhin.' + (removalFeedback ? ' ' + removalFeedback : '') };
    }
    return { confirmed: false, roomName: destination.name, safetyId };
  } catch (error) {
    if (changed) throw new Error(error.message + ' Der Vorgang kann teilweise ausgeführt worden sein. Sicherung: ' + safetyId);
    throw error;
  }
}

function changedRoomMetadata(current, choice) {
  const end = current.rooms.length ? current.rooms.at(-1).end + 3 : 3;
  const records = current.rooms.filter(room => room.id !== choice.deleteId)
    .map(room => current.data.subarray(room.start - 1, room.end + 3));
  if (choice.name !== undefined) {
    const name = labelBytes(choice.name);
    if (current.rooms.some(room => room.name.toLowerCase() === choice.name.toLowerCase())) {
      throw new Error('Ein Raum mit diesem Namen existiert bereits.');
    }
    const used = new Set([...current.rooms.map(room => room.id), ...current.devices.map(device => device.roomId)]);
    for (const id of choice.configuredRoomIds ?? []) used.add(id);
    const id = Array.from({ length: 255 }, (_, index) => index + 1).find(id => !used.has(id));
    if (!id) throw new Error('Keine freie Raum-ID.');
    records.push(Buffer.concat([Buffer.from([id, name.length]), name, Buffer.alloc(3)]));
  }
  const data = Buffer.concat([current.data.subarray(0, 2), Buffer.from([records.length]), ...records,
    current.data.subarray(end)]);
  if (data.toString('base64').length > 1900) throw new Error('Metadatenblock wäre zu groß.');
  return data;
}

export async function manageRoom(host, identity, choice, backup) {
  const initial = await cubeSession(host, identity, async lines => {
    const current = topology(lines);
    if (choice.action === 'create-room') {
      const configuredRoomIds = [...decodeConfigurations(lines).values()]
        .filter(record => types[record[4]]).map(record => record[5]);
      const updated = changedRoomMetadata(current, { name: choice.name, configuredRoomIds });
      return { data: current.data, updated, safetyId: await backup(lines) };
    }
    const room = current.rooms.find(room => room.id === choice.roomId);
    if (!room || room.name !== choice.name) throw new Error('Der ausgewählte Raum hat sich geändert.');
    const devices = current.devices.filter(device => device.roomId === room.id);
    const records = decodeConfigurations(lines);
    if ([...records].some(([address, record]) => types[record[4]] && record[5] === room.id
      && !devices.some(device => device.address === address))) {
      throw new Error('Der Cube meldet weitere Geräte für diesen Raum. Die Raumliste muss zuerst geprüft werden.');
    }
    const identities = devices.map(device => device.address + '/' + device.serial).sort();
    if (JSON.stringify(identities) !== JSON.stringify([...choice.members].sort())) {
      throw new Error('Die Geräteliste hat sich geändert. Bitte bestätige das Löschen erneut.');
    }
    return { devices, safetyId: await backup(lines) };
  });
  const { safetyId } = initial;
  if (choice.action === 'create-room') {
    await restoreVerifiedMetadata(host, identity, initial.data, initial.updated);
    return { confirmed: true, safetyId };
  }
  let removed = 0;
  try {
    for (const device of initial.devices) {
      const result = await manageDevice(host, identity, { action: 'remove', address: device.address,
        serial: device.serial, sourceRoomId: choice.roomId }, async () => safetyId);
      if (!result.confirmed) throw new Error('Entfernen von „' + device.name + '“ wurde nicht bestätigt.');
      removed++;
    }
    const current = await cubeSession(host, identity, lines => topology(lines, { allowEmpty: true }));
    if (current.devices.some(device => device.roomId === choice.roomId)) throw new Error('Der Raum enthält noch Geräte.');
    if (current.rooms.some(room => room.id === choice.roomId)) {
      if (!current.rooms.some(room => room.id === choice.roomId && room.name === choice.name)) {
        throw new Error('Der ausgewählte Raum hat sich geändert.');
      }
      const updated = changedRoomMetadata(current, { deleteId: choice.roomId });
      await restoreVerifiedMetadata(host, identity, current.data, updated);
    }
    return { confirmed: true, removed, safetyId };
  } catch (error) {
    throw new Error(error.message + ' Bestätigt entfernt: ' + removed + ' von ' + initial.devices.length
      + ' Geräten. Sicherung: ' + safetyId);
  }
}

export async function setWallDisplay(host, identity, choice) {
  await cubeSession(host, identity, async (lines, socket, readLine) => {
    const device = topology(lines).devices.find(item => sameDevice(item, { ...choice, typeId: 3 }));
    if (!device || device.roomId !== choice.sourceRoomId) throw new Error('Das Wandthermostat hat sich geändert.');
    await send(socket, readLine, 0x82, device.address, Buffer.from([0, choice.display === 'actual' ? 4 : 0]));
  });
  for (let attempt = 0; attempt < 4; attempt++) {
    await delay(attempt ? 1500 : 500);
    try {
      const display = await cubeSession(host, identity, lines =>
        deviceStatus(decodeStatus(lines).get(choice.address), 3)?.displayTemperature);
      if (display === choice.display) return { confirmed: true, display };
    } catch { /* The Cube can close a session while transmitting to the device. */ }
  }
  return { confirmed: false };
}

export async function assignDevice(host, identity, saved, choice, backup, onVerified) {
  const expected = await cubeSession(host, identity, async (lines, socket, readLine) => {
    const current = topology(lines, { allowEmpty: true });
    const options = enrollmentOptions(lines, identity, saved);
    const device = options.devices.find(item => item.address === choice.address && item.serial === choice.serial);
    if (!device) throw new Error('Das Gerät ist nicht mehr als unzugeordnet verfügbar.');
    const suggestedId = device.suggested?.create && device.suggested.name === choice.newRoom ? device.suggested.id : null;
    const plan = buildAssignment(current, device, { ...choice, suggestedId });
    const members = current.devices.filter(item => item.roomId === plan.roomId);
    const records = configured(lines, identity);
    if (members.some(member => !records.some(item => sameDevice(item, member)))) {
      throw new Error('Der Zielraum enthält Geräte ohne vollständige Kopplungsdaten.');
    }
    await backup(lines);
    for (const member of members) {
      if (!(isThermostat(member) || isThermostat(device)) || (member.typeId === 3 && device.typeId === 3)
          || ([1, 2].includes(member.typeId) && [1, 2].includes(device.typeId))) continue;
      await send(socket, readLine, 0x20, member.address,
        Buffer.concat([Buffer.from([0]), Buffer.from(device.address, 'hex'), Buffer.from([device.typeId])]));
      await send(socket, readLine, 0x20, device.address,
        Buffer.concat([Buffer.from([0]), Buffer.from(member.address, 'hex'), Buffer.from([member.typeId])]));
    }
    await send(socket, readLine, 0x22, device.address, Buffer.from([0, plan.roomId]));
    socket.write('m:00,' + plan.data.toString('base64') + '\r\n');
    await delay(350);
    return { ...plan, address: device.address, serial: device.serial };
  }, 28_000);
  await delay(350);
  return cubeSession(host, identity, lines => {
    const now = topology(lines);
    if (!now.data.equals(expected.data) || !configured(lines, identity).some(item =>
      item.address === expected.address && item.serial === expected.serial)) {
      throw new Error('Die Raumzuordnung wurde beim Zurücklesen noch nicht bestätigt.');
    }
    onVerified?.(lines);
    return { roomId: expected.roomId, roomName: expected.roomName };
  });
}
