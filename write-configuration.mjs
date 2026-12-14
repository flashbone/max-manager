import { setTimeout as delay } from 'node:timers/promises';
import { cubeSession, readDevices, readMetadata } from './cube-metadata.mjs';
import { decodeConfigurations, thermostatConfiguration } from './decode-configuration.mjs';

const weekdays = ['Samstag', 'Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag'];
const common = ['comfortC', 'ecoC', 'maxSetpointC', 'minSetpointC'];
const radiatorTemperatures = ['temperatureOffsetC', 'windowOpenC', 'windowOpenMinutes'];
const valve = ['descalingDay', 'descalingHour', 'maxValvePercent', 'valveOffsetPercent'];

function range(value, min, max, step = 1) {
  return typeof value === 'number' && value >= min && value <= max && Number.isInteger(value / step);
}

export function validateChanges(changes) {
  if (!changes || Array.isArray(changes) || typeof changes !== 'object' || !Object.keys(changes).length) {
    throw new Error('Bitte mindestens einen Wert ändern.');
  }
  for (const [key, value] of Object.entries(changes)) {
    let valid = false;
    if (common.includes(key) || key === 'windowOpenC') valid = range(value, 4.5, 30.5, .5);
    if (key === 'temperatureOffsetC') valid = range(value, -3.5, 3.5, .5);
    if (key === 'windowOpenMinutes') valid = range(value, 0, 60, 5);
    if (key === 'descalingDay') valid = weekdays.includes(value);
    if (key === 'descalingHour') valid = range(value, 0, 23);
    if (['maxValvePercent', 'valveOffsetPercent'].includes(key)) valid = range(value, 0, 100);
    if (!valid) throw new Error('Ungültiger Konfigurationswert: ' + key);
  }
}

export function buildConfigurationPlan(lines, devices, changes) {
  const records = decodeConfigurations(lines);
  const liveDevices = new Map(readDevices(readMetadata(lines).data).map(device => [device.address, device]));
  return devices.flatMap(device => {
    const radiator = device.typeId !== 3;
    const fields = radiator ? [...common, ...radiatorTemperatures, ...valve] : common;
    const applicable = Object.keys(changes).filter(key => fields.includes(key));
    if (!applicable.length) return [];
    const original = records.get(device.address);
    const before = thermostatConfiguration(original, device);
    const live = liveDevices.get(device.address);
    if (!before || live?.roomId !== device.roomId || live.serial !== device.serial
        || live.typeId !== device.typeId || original.length !== (radiator ? 211 : 207)) {
      throw new Error('Gerät oder Raumzuordnung hat sich geändert: ' + device.name);
    }
    const actual = applicable.filter(key => before[key] !== changes[key]);
    if (!actual.length) return [];
    const after = { ...before, ...Object.fromEntries(actual.map(key => [key, changes[key]])) };
    if (after.minSetpointC > after.maxSetpointC) throw new Error('Sollwertgrenzen sind vertauscht: ' + device.name);
    const bytes = Buffer.from(original);
    common.forEach((key, index) => { if (actual.includes(key)) bytes[18 + index] = after[key] * 2; });
    if (actual.includes('temperatureOffsetC')) bytes[22] = after.temperatureOffsetC * 2 + 7;
    if (actual.includes('windowOpenC')) bytes[23] = after.windowOpenC * 2;
    if (actual.includes('windowOpenMinutes')) bytes[24] = after.windowOpenMinutes / 5;
    if (actual.includes('descalingDay')) bytes[26] = (bytes[26] & 31) | (weekdays.indexOf(after.descalingDay) << 5);
    if (actual.includes('descalingHour')) bytes[26] = (bytes[26] & 224) | after.descalingHour;
    if (actual.includes('maxValvePercent')) bytes[27] = Math.round(after.maxValvePercent * 255 / 100);
    if (actual.includes('valveOffsetPercent')) bytes[28] = Math.round(after.valveOffsetPercent * 255 / 100);
    const commands = [];
    if (actual.some(key => !valve.includes(key))) {
      const payload = radiator ? bytes.subarray(18, 25)
        : Buffer.concat([bytes.subarray(18, 22), bytes.subarray(204, 206), Buffer.from([0])]);
      commands.push({ code: 0x11, roomId: 0, payload });
    }
    if (actual.some(key => valve.includes(key))) commands.push({ code: 0x12, payload: bytes.subarray(25, 29) });
    return [{ device, original, after, fields: actual, commands }];
  });
}

export async function sendConfigurationCommands(host, cube, plans, guards = plans, timeoutMs = 35_000, checkTopology, checkReply, continueOnRejection = false, onSend) {
  const outcome = new Map();
  try {
    await cubeSession(host, cube.info, async (lines, socket, readLine) => {
      const records = decodeConfigurations(lines);
      const liveDevices = new Map(readDevices(readMetadata(lines).data).map(device => [device.address, device]));
      if (guards.some(({ device, original }) => !records.get(device.address)?.equals(original)
          || liveDevices.get(device.address)?.roomId !== device.roomId
          || liveDevices.get(device.address)?.serial !== device.serial)) {
        throw new Error('Die Gerätekonfiguration hat sich geändert. Bitte Vorschau erneut laden.');
      }
      checkTopology?.(liveDevices, lines);
      let remaining = plans.reduce((count, plan) => count + plan.commands.length, 0);
      for (const { device, commands } of plans) {
        outcome.set(device.address, 'gesendet');
        for (const [index, command] of commands.entries()) {
          const { code, payload, flags = 0, label, roomId = device.roomId } = command;
          const header = Buffer.concat([Buffer.from([0, flags, code, 0, 0, 0]),
            Buffer.from(device.address, 'hex'), Buffer.from([roomId])]);
          onSend?.(command);
          socket.write('s:' + Buffer.concat([header, payload]).toString('base64') + '\r\n');
          let reply;
          do { reply = await readLine(); } while (!reply.startsWith('S:'));
          const [duty, rejected, slots] = reply.trim().slice(2).split(',');
          if (rejected !== '0') {
            const message = (label ? label + ': ' : '') + 'Cube hat den Befehl abgelehnt (' + reply + ').';
            if (!continueOnRejection || Number.parseInt(duty, 16) >= 100 || Number.parseInt(slots, 16) === 0) {
              throw new Error(message);
            }
            outcome.set(device.address, message);
            await delay(250);
            break;
          }
          checkReply?.(reply, --remaining > 0, command, commands[index + 1]);
          await delay(250);
        }
      }
    }, timeoutMs);
  } catch (error) {
    for (const plan of plans) {
      const address = plan.device.address;
      if (!outcome.has(address)) outcome.set(address, 'Nicht gesendet: ' + error.message);
      else if (outcome.get(address) === 'gesendet') outcome.set(address, 'Rückmeldung offen: ' + error.message);
    }
  }
  let records;
  if (outcome.size) {
    try { records = await cubeSession(host, cube.info, decodeConfigurations); } catch {}
  }
  return { records, outcome };
}

export async function applyConfiguration(host, cube, plans, { checkStart, checkReply } = {}) {
  const { records, outcome } = await sendConfigurationCommands(host, cube, plans, plans, 35_000,
    checkStart && ((_live, lines) => checkStart(lines)), checkReply, true);
  return plans.map(plan => {
    const { device, fields, after } = plan;
    const raw = records?.get(device.address);
    let configuration;
    try { configuration = thermostatConfiguration(raw, device); } catch {}
    const confirmed = Boolean(configuration && fields.every(key => configuration[key] === after[key]));
    return { address: device.address, name: device.name, fields, configuration,
      confirmed, message: confirmed ? 'Vom Cube zurückgelesen'
        : outcome.get(device.address) === 'gesendet' ? 'Vom Cube noch nicht bestätigt' : outcome.get(device.address) };
  });
}




