import { readMetadata, readRooms, readDevices, cubeSession, restoreVerifiedMetadata, patchRoomName, patchDeviceName } from './cube-metadata.mjs';
import { decodeConfigurations, thermostatConfiguration } from './decode-configuration.mjs';
import { buildConfigurationPlan, applyConfiguration, validateChanges } from './write-configuration.mjs';
import { decodeWeek } from './week-program.mjs';
import { buildWeekPlan, applyWeekPlan, weekRadioStatus } from './write-week-program.mjs';

function model(lines, roomId) {
  const metadata = readMetadata(lines);
  const devices = readDevices(metadata.data).filter(device => roomId == null || device.roomId === roomId);
  const rooms = readRooms(metadata.data).filter(room => roomId == null || room.id === roomId);
  const records = decodeConfigurations(lines);
  for (const device of devices) {
    const record = records.get(device.address);
    if (!record || record.subarray(1, 4).toString('hex').toUpperCase() !== device.address
        || record.subarray(8, 18).toString('ascii') !== device.serial || record[4] !== device.typeId) {
      throw new Error('Der Cube liefert keine vollständige Konfiguration für ' + device.name + '.');
    }
    if ([1, 2, 3].includes(device.typeId)) decodeWeek(record, device);
  }
  return { metadata, devices, rooms, records };
}

export function validateRoomBackup(lines, roomId) {
  const { devices, rooms } = model(lines, roomId);
  if (!rooms.length || !devices.length) throw new Error('Sicherungsraum fehlt.');
  return { devices: devices.length, rooms: rooms.length };
}

export function validateCubeBackup(lines) {
  const { devices, rooms } = model(lines);
  return { devices: devices.length, rooms: rooms.length };
}

export function prepareRestore(saved, live, roomId, weeksOnly = false) {
  const wanted = model(saved, roomId);
  const blocks = live.filter(line => line.startsWith('M:'));
  const metadata = blocks.length === 1 && blocks[0] === 'M:'
    ? { count: 1, data: Buffer.from([0x56, 2, 0, 0, 1]) }
    : readMetadata(live);
  const rooms = readRooms(metadata.data);
  const devices = readDevices(metadata.data);
  const records = decodeConfigurations(live);
  const configurations = [];
  const weekRequests = [];
  const skipped = [];
  const mappings = [];
  let updated = metadata.data;
  let needsEnrollment = false;
  if (!wanted.rooms.length) throw new Error('Der ausgewählte Raum fehlt in der Sicherung.');
  for (const source of wanted.rooms) {
    const savedMembers = wanted.devices.filter(device => device.roomId === source.id);
    if (!savedMembers.length) {
      skipped.push({ savedRoomId: source.id, name: source.name, message: 'Der gesicherte Raum enthält keine Geräte zur Zuordnung.' });
      continue;
    }
    const matches = savedMembers.map(saved => {
      const candidates = devices.filter(device => device.serial === saved.serial && device.typeId === saved.typeId);
      return { saved, live: candidates.length === 1 ? candidates[0] : null, absent: candidates.length === 0 };
    });
    const missing = matches.filter(match => !match.live);
    if (missing.some(match => match.absent)) needsEnrollment = true;
    const target = rooms.find(room => room.id === matches[0].live?.roomId);
    if (missing.length || !target || matches.some(match => match.live.roomId !== target.id)
        || devices.filter(device => device.roomId === target.id).length !== matches.length) {
      skipped.push({ savedRoomId: source.id, name: source.name, message: missing.length
        ? 'Fehlende oder nicht eindeutig zuordenbare Geräte: ' + missing.map(match => match.saved.name).join(', ')
        : 'Die gesicherten Geräte sind heute anders auf Räume verteilt.' });
      continue;
    }
    const incomplete = matches.filter(({ live }) => {
      const record = records.get(live.address);
      return !record || record.length < 18 || record[4] !== live.typeId || record[5] !== target.id
        || record.subarray(8, 18).toString('ascii') !== live.serial
        || record.subarray(1, 4).toString('hex').toUpperCase() !== live.address;
    });
    if (incomplete.length) {
      skipped.push({ savedRoomId: source.id, name: source.name, message: 'Keine vollständige Konfiguration oder abweichende Funkgruppe: '
        + incomplete.map(match => match.live.name).join(', ') });
      continue;
    }
    mappings.push({ saved: source.name, live: target.name, roomId: target.id, savedRoomId: source.id });
    if (!weeksOnly) {
      if (target.name !== source.name) updated = patchRoomName({ ...metadata, data: updated }, target.id, source.name);
      for (const match of matches) if (match.live.name !== match.saved.name) {
        updated = patchDeviceName({ ...metadata, data: updated }, match.live, match.saved.name);
      }
    }
    const thermostats = matches.filter(match => [1, 2, 3].includes(match.live.typeId));
    const schedulePairs = [];
    for (const { saved, live: device } of thermostats) {
      const beforeRecord = records.get(device.address);
      const afterRecord = wanted.records.get(saved.address);
      try {
        schedulePairs.push({ before: decodeWeek(beforeRecord, device), after: decodeWeek(afterRecord, saved) });
      } catch (error) {
        skipped.push({ savedRoomId: source.id, name: source.name + ' · ' + device.name, message: error.message });
      }
      if (!weeksOnly) {
        try {
          const before = thermostatConfiguration(beforeRecord, device);
          const after = thermostatConfiguration(afterRecord, saved);
          const changes = Object.fromEntries(Object.entries(after).filter(([key, value]) =>
            key !== 'boostMinutes' && key !== 'boostValvePercent' && value !== before[key]));
          if (!Object.keys(changes).length) continue;
          validateChanges(changes);
          configurations.push(...buildConfigurationPlan(live, [device], changes));
        } catch (error) {
          skipped.push({ savedRoomId: source.id, name: source.name + ' · ' + device.name, message: error.message });
        }
      }
    }
    if (!schedulePairs.length || schedulePairs.length !== thermostats.length) continue;
    const days = {};
    const differing = [];
    for (const day of Object.keys(schedulePairs[0].after)) {
      if (schedulePairs.every(pair => JSON.stringify(pair.before[day]) === JSON.stringify(pair.after[day]))) continue;
      const desired = schedulePairs[0].after[day];
      if (schedulePairs.every(pair => JSON.stringify(pair.after[day]) === JSON.stringify(desired))) days[day] = desired;
      else differing.push(day);
    }
    if (differing.length) skipped.push({ savedRoomId: source.id, name: source.name, message: 'Unterschiedliche gesicherte Wochenpläne für '
      + differing.join(', ') + '. Diese Tage werden übersprungen.' });
    if (Object.keys(days).length) {
      const members = thermostats.map(match => match.live);
      try {
        buildWeekPlan(live, { devices: members }, [target.id], days);
        weekRequests.push({ room: target, days, devices: members });
      } catch (error) {
        skipped.push({ savedRoomId: source.id, name: source.name, message: error.message });
      }
    }
  }
  return { configurations, weekRequests, skipped, mappings, needsEnrollment, names: !updated.equals(metadata.data),
    before: metadata.data, after: updated };
}

export function restoreTasks(plan) {
  return [
    ...plan.configurations.map(configuration => ({
      key: 'configuration-' + configuration.device.serial,
      name: configuration.device.name,
      configuration,
    })),
    ...plan.weekRequests.flatMap(({ room, days, devices }) =>
      Object.entries(days).map(([day, periods]) => ({
        key: 'week-' + room.id + '-' + day,
        name: room.name + ' · ' + day,
        room, days: { [day]: periods }, devices,
      }))),
    ...(plan.names ? [{ key: 'names', name: 'Raum- und Gerätenamen' }] : []),
  ];
}

export function restorePreviewChanges(plan) {
  const savedNames = new Map(readDevices(plan.after).map(device => [device.address, device.name]));
  const devices = readDevices(plan.before);
  const configurations = new Map(plan.configurations.map(item => [item.device.address, item]));
  const nameChanges = (current, saved) => current === saved ? [] : [{ field: 'name', current, saved }];

  return plan.mappings.flatMap(mapping => {
    const changes = nameChanges(mapping.live, mapping.saved);
    const affectedDevices = devices.filter(device => device.roomId === mapping.roomId).flatMap(device => {
      const changes = nameChanges(device.name, savedNames.get(device.address));
      const configuration = configurations.get(device.address);
      if (configuration) {
        const before = thermostatConfiguration(configuration.original, device);
        for (const field of configuration.fields) {
          changes.push({ field, current: before[field], saved: configuration.after[field] });
        }
      }
      return changes.length ? [{ name: device.name, typeId: device.typeId, changes }] : [];
    });
    return changes.length || affectedDevices.length
      ? [{ name: mapping.live, changes, devices: affectedDevices }] : [];
  });
}

export const restoreRadioLimits = { secondsPerHour: 36, pauseDuty: 75, minSlots: 5 };
export const hasRestoreBudget = ({ duty, slots }) =>
  duty < restoreRadioLimits.pauseDuty && slots >= restoreRadioLimits.minSlots;

const restoreRadioChecks = {
  checkStart(lines) {
    if (!hasRestoreBudget(weekRadioStatus(lines))) throw new Error('Funkreserve erreicht.');
  },
  checkReply(reply, hasMore) {
    if (!hasMore) return;
    const match = /^S:([0-9a-f]{2}),0,([0-9a-f]{2})$/i.exec(reply.trim());
    if (!match || parseInt(match[1], 16) >= 90 || parseInt(match[2], 16) < 2) {
      throw new Error('Funkreserve während der Übertragung erreicht.');
    }
  },
};

export async function restoreBatch(host, identity, live, plan, tasks, onSend) {
  const [task] = tasks;
  const cube = { info: identity };
  if (task.configuration) {
    onSend(task.key);
    return (await applyConfiguration(host, cube, [task.configuration], restoreRadioChecks))[0];
  }
  if (task.room) {
    const days = Object.assign({}, ...tasks.map(item => item.days));
    const keys = new Map(tasks.map(item => [Object.keys(item.days)[0], item.key]));
    const plans = buildWeekPlan(live, { devices: task.devices }, [task.room.id], days);
    if (!plans.length) return { confirmed: true };
    return (await applyWeekPlan(host, cube, plans, {
      ...restoreRadioChecks,
      checkReply(reply, hasMore, command, nextCommand) {
        restoreRadioChecks.checkReply(reply, hasMore);
        if (!hasMore || command.day === nextCommand?.day) return;
        const [, duty, slots] = /^S:([0-9a-f]{2}),0,([0-9a-f]{2})$/i.exec(reply.trim());
        if (!hasRestoreBudget({ duty: parseInt(duty, 16), slots: parseInt(slots, 16) })) {
          throw new Error('Funkreserve erreicht. Weitere Tage bleiben eingeplant.');
        }
      },
      onSend: command => onSend(keys.get(command.day)),
    }))[0];
  }
  onSend(task.key);
  await restoreVerifiedMetadata(host, identity, plan.before, plan.after);
  return { confirmed: true };
}
