import { cubeSession } from './cube-metadata.mjs';
import { decodeConfigurations } from './decode-configuration.mjs';

const zones = {
  'Europe/Berlin': { standard: 'CET', summer: 'CEST', offset: 3600 },
  UTC: { standard: 'UTC', summer: 'UTC', offset: 0 },
};

export function zoneBytes(zone, automatic) {
  if (!Object.hasOwn(zones, zone) || typeof automatic !== 'boolean' || (zone === 'UTC' && automatic)) {
    throw new Error('Ungültige Zeitzone oder Sommerzeiteinstellung.');
  }
  const { standard, summer, offset } = zones[zone];
  const data = Buffer.alloc(24);
  data.write(standard, 0, 'ascii');
  data.set([10, 0, 3], 5);
  data.writeInt32BE(offset, 8);
  // Equal offsets in both periods disable the clock change.
  data.write(automatic ? summer : standard, 12, 'ascii');
  data.set([3, 0, 2], 17);
  data.writeInt32BE(offset + (automatic ? 3600 : 0), 20);
  return data;
}

export function clockCommand(zone, automatic, now = Date.now()) {
  const seconds = Math.floor((now - Date.UTC(2000, 0, 1)) / 1000);
  if (seconds < 0 || seconds > 0xffffffff) throw new Error('Systemzeit liegt außerhalb des Cube-Zeitbereichs.');
  return 'v:' + zoneBytes(zone, automatic).toString('base64') + ',' + seconds.toString(16).padStart(8, '0') + '\r\n';
}

export function readClock(lines, identity) {
  const fields = lines.find(line => line.startsWith('H:'))?.slice(2).split(',') ?? [];
  const bytes = decodeConfigurations(lines).get(identity.address);
  const zone = bytes?.length === 238 ? bytes.subarray(214, 238) : null;
  const date = /^[\da-f]{6}$/i.test(fields[7] ?? '')
    ? fields[7].match(/../g).map(value => Number.parseInt(value, 16)) : null;
  const time = /^[\da-f]{4}$/i.test(fields[8] ?? '')
    ? fields[8].match(/../g).map(value => Number.parseInt(value, 16)) : null;
  const clock = date && time && date[1] >= 1 && date[1] <= 12 && date[2] >= 1 && date[2] <= 31
    && time[0] <= 23 && time[1] <= 59
    ? [2000 + date[0], date[1], date[2], time[0], time[1]] : null;
  return { clock, zone };
}

export async function configureClock(host, identity, zone, automatic) {
  const expected = zoneBytes(zone, automatic);
  await cubeSession(host, identity, async (lines, socket, readLine) => {
    socket.write(clockCommand(zone, automatic));
    let response;
    do { response = await readLine(); } while (!response.startsWith('A:'));
    if (response.trim() !== 'A:') throw new Error('Der Cube hat den Zeitbefehl nicht bestätigt.');
  });
  const clock = await cubeSession(host, identity, lines => readClock(lines, identity));
  const actual = clock.clock && Date.UTC(clock.clock[0], clock.clock[1] - 1, ...clock.clock.slice(2));
  const standard = zones[zone].offset;
  const expectedTime = automatic ? Date.parse(new Date().toLocaleString('sv-SE', { timeZone: zone }).replace(' ', 'T') + 'Z')
    : Date.now() + standard * 1000;
  return { clock: clock.clock, zoneConfirmed: Boolean(clock.zone?.equals(expected)),
    clockConfirmed: Boolean(actual && Math.abs(actual - expectedTime) <= 120_000) };
}
