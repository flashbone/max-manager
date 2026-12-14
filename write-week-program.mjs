import { days, decodeWeek } from './week-program.mjs';
import { readDevices, readMetadata, readRooms } from './cube-metadata.mjs';
import { decodeConfigurations } from './decode-configuration.mjs';
import { sendConfigurationCommands } from './write-configuration.mjs';

export function normalizeScheduleChanges(changes) {
  if (!changes || Array.isArray(changes) || typeof changes !== 'object'
      || !Object.keys(changes).length || Object.keys(changes).some(day => !days.includes(day))) {
    throw new Error('Bitte mindestens einen gültigen Wochentag angeben.');
  }
  return Object.fromEntries(days.filter(day => Object.hasOwn(changes, day)).map(day => {
    const rows = changes[day];
    if (!Array.isArray(rows) || !rows.length || rows.length > 13) {
      throw new Error(day + ': 1 bis 13 Zeitfenster erforderlich.');
    }
    let start = '00:00';
    const periods = rows.map(row => {
      const until = row?.until;
      const temperatureC = row?.temperatureC;
      if (typeof until !== 'string' || !/^(?:(?:[01]\d|2[0-3]):[0-5][05]|24:00)$/.test(until)
          || until <= start || typeof temperatureC !== 'number' || temperatureC < 4.5
          || temperatureC > 30.5 || !Number.isInteger(temperatureC * 2)) {
        throw new Error(day + ': Zeit oder Temperatur ungültig.');
      }
      const period = { from: start, until, temperatureC };
      start = until;
      return period;
    });
    if (start !== '24:00') throw new Error(day + ': Der Plan muss um 24:00 enden.');
    return [day, periods];
  }));
}

function encodeDay(day, periods) {
  const dayIndex = days.indexOf(day);
  const data = Buffer.alloc(26);
  for (let index = 0; index < 13; index++) {
    const { until, temperatureC } = periods[Math.min(index, periods.length - 1)];
    const [hour, minute] = until.split(':').map(Number);
    data.writeUInt16BE((temperatureC * 2 << 9) | ((hour * 60 + minute) / 5), index * 2);
  }
  const commands = [{ code: 0x10, flags: 4, day, label: day + ' · Zeitfenster 1–7',
    payload: Buffer.concat([Buffer.from([dayIndex]), data.subarray(0, 14)]) }];
  if (periods.length > 7) {
    commands.push({ code: 0x10, flags: 4, day, label: day + ' · Zeitfenster 8–13',
      payload: Buffer.concat([Buffer.from([dayIndex | 0x10]), data.subarray(14)]) });
  }
  return commands;
}

const isThermostat = device => [1, 2, 3].includes(device.typeId);
const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);

export function buildWeekPlan(lines, cube, roomIds, daysToWrite) {
  const records = decodeConfigurations(lines);
  const { data } = readMetadata(lines);
  const live = readDevices(data);
  const rooms = new Map(readRooms(data).map(room => [room.id, room]));
  return roomIds.flatMap(roomId => {
    const devices = cube.devices.filter(device => device.roomId === roomId && isThermostat(device));
    const actual = live.filter(device => device.roomId === roomId && isThermostat(device));
    if (!devices.length || actual.length !== devices.length || devices.some(device =>
      !actual.some(item => item.address === device.address && item.serial === device.serial && item.typeId === device.typeId))) {
      throw new Error('Thermostat-Zuordnung hat sich geändert: ' + (rooms.get(roomId)?.name ?? roomId));
    }
    const guards = devices.map(device => {
      const original = records.get(device.address);
      return { device, original, week: decodeWeek(original, device) };
    });
    const changes = Object.fromEntries(Object.entries(daysToWrite)
      .filter(([day, periods]) => guards.some(item => !equal(item.week[day], periods))));
    const selectedDays = days.filter(day => Object.hasOwn(changes, day));
    if (!selectedDays.length) return [];
    const room = rooms.get(roomId);
    if (!room) throw new Error('Raum fehlt am Cube.');
    const roomAddress = data.subarray(room.end, room.end + 3).toString('hex').toUpperCase();
    const device = devices.find(item => item.typeId === 3)
      ?? devices.find(item => item.address === roomAddress) ?? devices[0];
    return [{
      roomId, name: room.name, guards, changes, device,
      commands: selectedDays.flatMap(day => encodeDay(day, changes[day])),
    }];
  });
}

export function weekRadioStatus(lines) {
  const fields = lines.find(line => line.startsWith('H:'))?.slice(2).split(',') ?? [];
  if (!/^[0-9a-f]{2}$/i.test(fields[5] ?? '') || !/^[0-9a-f]{2}$/i.test(fields[6] ?? '')) {
    throw new Error('Funkbudget oder freie Plätze konnten nicht gelesen werden.');
  }
  return { duty: Number.parseInt(fields[5], 16), slots: Number.parseInt(fields[6], 16) };
}

export async function applyWeekPlan(host, cube, plans, { checkStart, checkReply, onSend } = {}) {
  const guards = plans.flatMap(plan => plan.guards);
  const { records, outcome } = await sendConfigurationCommands(host, cube, plans, guards, 50_000, (live, lines) => {
    checkStart?.(lines);
    const radio = weekRadioStatus(lines);
    if (radio.duty >= 100 || radio.slots === 0) {
      throw new Error('Cube-Funkbudget belegt: ' + radio.duty + ' %, freie Plätze: ' + radio.slots + '.');
    }
    for (const plan of plans) {
      const count = [...live.values()].filter(item => item.roomId === plan.roomId && isThermostat(item)).length;
      if (count !== plan.guards.length) throw new Error('Thermostat-Zuordnung hat sich geändert.');
    }
  }, (reply, hasMore, command, nextCommand) => {
    checkReply?.(reply, hasMore, command, nextCommand);
    if (!hasMore) return;
    const match = /^S:([0-9a-f]{2}),0,([0-9a-f]{2})$/i.exec(reply.trim());
    if (match && (Number.parseInt(match[1], 16) >= 100 || Number.parseInt(match[2], 16) === 0)) {
      throw new Error('Funkbudget oder Warteschlange voll. Keine weiteren Wochenplanbefehle gesendet (' + reply + ').');
    }
  }, false, onSend);
  return plans.map(plan => {
    const thermostats = plan.guards.map(({ device }) => {
      let week;
      try { week = decodeWeek(records?.get(device.address), device); } catch {}
      const confirmed = Boolean(week && Object.entries(plan.changes).every(([day, value]) => equal(week[day], value)));
      return { address: device.address, name: device.name, week, confirmed };
    });
    const confirmed = thermostats.every(device => device.confirmed);
    return { roomId: plan.roomId, name: plan.name, days: Object.keys(plan.changes), thermostats, confirmed,
      message: confirmed ? 'Vom Cube zurückgelesen'
        : outcome.get(plan.device.address) === 'gesendet' ? 'Vom Cube noch nicht bestätigt' : outcome.get(plan.device.address) + ' · Ziel: ' + plan.device.name };
  });
}



