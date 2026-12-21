import { assignDevice, detectDevice, enrollmentOptions, manageDevice, manageRoom, setWallDisplay } from './device-enrollment.mjs';
import { configureClock, readClock, zoneBytes } from './cube-clock.mjs';
import { hasRestoreBudget, prepareRestore, restoreRadioLimits, restoreBatch, restorePreviewChanges, restoreTasks, validateCubeBackup, validateRoomBackup } from './cube-backup.mjs';
import { decodeWeek } from './week-program.mjs';
import { applyWeekPlan, buildWeekPlan, normalizeScheduleChanges, weekRadioStatus } from './write-week-program.mjs';
import { decodeConfigurations, thermostatConfiguration } from './decode-configuration.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { applyConfiguration, buildConfigurationPlan, validateChanges } from './write-configuration.mjs';
import { cubeSession, metadataNames, readCubeIdentity, readMetadata, readDevices, readRooms, renameDevice, renameRoom, setCubeDiagnostics } from './cube-metadata.mjs';
import { decodeStatus, deviceStatus } from './decode-status.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve, sep } from 'node:path';
import { readCubeHosts } from './cube-hosts.mjs';
import { createServer } from 'node:http';
import { isIPv4 } from 'node:net';
import { createDiagnostics } from './diagnostics.mjs';
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';

const cubeHosts = readCubeHosts();
const validHost = host => cubeHosts.includes(host);
const host = process.env.HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 8080);
const lanHost = process.env.DASHBOARD_LAN_HOST;
const lanPrefix = process.env.DASHBOARD_LAN_PREFIX;
const publishedIp = process.env.MAX_MANAGER_LAN_IP;
const accessIp = publishedIp ?? host;
const loopback = accessIp === 'localhost' || accessIp === '::1'
  || (isIPv4(accessIp) && accessIp.startsWith('127.'));

if (publishedIp !== undefined && !isIPv4(publishedIp)) {
  throw new Error('MAX_MANAGER_LAN_IP muss eine konkrete IPv4-Adresse sein, z. B. 127.0.0.1.');
}
if (loopback) {
  if (lanHost || lanPrefix) {
    throw new Error('Für lokalen Zugriff DASHBOARD_LAN_HOST und DASHBOARD_LAN_PREFIX leer lassen.');
  }
} else {
  const firstOctet = Number(accessIp.split('.')[0]);
  if (!isIPv4(accessIp) || firstOctet === 0 || firstOctet >= 224) {
    throw new Error('Für Heimnetzzugriff in MAX_MANAGER_LAN_IP eine konkrete IPv4-Adresse des Docker-Hosts setzen. Eine Bindung an alle Adressen ist hier unzulässig.');
  }
  const expectedPrefix = accessIp.slice(0, accessIp.lastIndexOf('.') + 1);
  if (lanHost !== accessIp + ':' + port || lanPrefix !== expectedPrefix) {
    throw new Error('Für Heimnetzzugriff DASHBOARD_LAN_HOST auf die Bindungsadresse mit Port und DASHBOARD_LAN_PREFIX auf deren erste drei IPv4-Abschnitte mit abschließendem Punkt setzen.');
  }
}

const dataRoot = process.env.MAX_MANAGER_DATA_DIR
  ? pathToFileURL(resolve(process.env.MAX_MANAGER_DATA_DIR) + sep)
  : new URL('./', import.meta.url);
const settingsRoot = new URL('settings/', dataRoot);
const snapshotRoot = new URL('snapshots/', dataRoot);
await Promise.all([mkdir(settingsRoot, { recursive: true }), mkdir(snapshotRoot, { recursive: true })]);

function isLanClient(address) {
  const ipv4 = address?.replace(/^::ffff:/, '') ?? '';
  return Boolean(lanPrefix && ipv4.startsWith(lanPrefix) && /^\d{1,3}$/.test(ipv4.slice(lanPrefix.length)));
}

const namesFile = new URL('cube-names.json', settingsRoot);
let namesQueue = Promise.resolve();

async function readCubeNames() {
  try {
    return JSON.parse(await readFile(namesFile, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

async function cubeNames(request, response) {
  if (request.method === 'GET') return json(response, 200, await readCubeNames());
  if (request.method !== 'POST') return json(response, 405, { error: 'Methode nicht unterstützt.' });
  const host = request.headers.host;
  if (request.headers.origin !== 'http://' + host || request.headers['content-type'] !== 'application/json') {
    return json(response, 403, { error: 'Änderungen sind nur über das Dashboard möglich.' });
  }
  const length = Number(request.headers['content-length']);
  if (!Number.isInteger(length) || length < 2 || length > 512) return json(response, 400, { error: 'Ungültige Anfrage.' });
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  let input;
  try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
  const name = typeof input?.name === 'string' ? input.name.trim() : '';
  if (!validHost(input?.cube) || !name || name.length > 50) {
    return json(response, 400, { error: 'Bitte einen Cube und einen Namen mit bis zu 50 Zeichen angeben.' });
  }
  const task = namesQueue.then(async () => {
    const names = await readCubeNames();
    if (!input.onlyIfMissing || !names[input.cube]) {
      names[input.cube] = name;
      const temporary = new URL('.cube-names.tmp', settingsRoot);
      await writeFile(temporary, JSON.stringify(names) + '\n', { mode: 0o600 });
      await rename(temporary, namesFile);
    }
    return names;
  });
  namesQueue = task.catch(() => {});
  return json(response, 200, await task);
}

const ordersFile = new URL('room-order.json', settingsRoot);
let ordersQueue = Promise.resolve();
async function readRoomOrders() {
  try { return JSON.parse(await readFile(ordersFile, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
}

async function roomOrder(request, response) {
  if (request.method === 'GET') return json(response, 200, await readRoomOrders());
  if (request.method !== 'POST') return json(response, 405, { error: 'Methode nicht unterstützt.' });
  if (request.headers.origin !== 'http://' + request.headers.host
      || request.headers['content-type'] !== 'application/json') {
    return json(response, 403, { error: 'Änderungen sind nur über das Dashboard möglich.' });
  }
  const length = Number(request.headers['content-length']);
  if (!Number.isInteger(length) || length < 2 || length > 2048) return json(response, 400, { error: 'Ungültige Anfrage.' });
  let input;
  try {
    let body = '';
    for await (const chunk of request) body += chunk.toString('utf8');
    input = JSON.parse(body);
  } catch {}
  const order = input?.order;
  if (!validHost(input?.cube) || !Array.isArray(order) || order.length > 255
      || order.some(id => !Number.isInteger(id) || id < 1 || id > 255)
      || new Set(order).size !== order.length) {
    return json(response, 400, { error: 'Ungültige Raumreihenfolge.' });
  }
  const task = ordersQueue.then(async () => {
    const all = await readRoomOrders();
    all[input.cube] = order;
    const temporary = new URL('.room-order.tmp', settingsRoot);
    await writeFile(temporary, JSON.stringify(all) + '\n', { mode: 0o600 });
    await rename(temporary, ordersFile);
    return all;
  });
  ordersQueue = task.catch(() => {});
  return json(response, 200, await task);
}

const snapshotId = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z$/;

async function activeId() {
  try {
    const id = (await readFile(new URL('active', snapshotRoot), 'utf8')).trim();
    if (!snapshotId.test(id)) throw new Error('Ungültige aktive Sicherung');
    return id;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function listSnapshots() {
  const entries = await readdir(snapshotRoot, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  return entries.filter(entry => entry.isDirectory() && snapshotId.test(entry.name))
    .map(entry => entry.name).sort().reverse();
}

async function readSnapshot(id) {
  const directory = id ? new URL(id + '/', snapshotRoot) : dataRoot;
  const [inventory, schedules] = await Promise.all(
    ['max-inventory.json', 'max-schedules.json'].map(async filename =>
      JSON.parse(await readFile(new URL(filename, directory), 'utf8'))),
  );
  if (!inventory.captured_at || inventory.captured_at !== schedules.captured_at) {
    throw new Error('Uneinheitlicher Sicherungsstand');
  }
  return { inventory, schedules };
}

const identityFile = host => new URL('cube-identity-' + host + '.json', settingsRoot);

// Called through withCube so discovery and writes never overlap on a Cube.
async function cubeIdentity(host) {
  const file = identityFile(host);
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const active = await activeId();
  const previous = active ? (await readSnapshot(active)).inventory.cubes[host]?.info : undefined;
  const identity = await cubeSession(host, previous ?? null, readCubeIdentity);
  const temporary = new URL(file.href + '.tmp');
  await writeFile(temporary, JSON.stringify(identity) + '\n', { mode: 0o600 });
  await rename(temporary, file);
  return identity;
}

const routes = new Map([
  ['/snapshot', [null, 'application/json']],
  ['/backup', [null, 'application/json']],
  ['/', ['dashboard.html', 'text/html']],
  ['/inventory', [null, 'application/json', 'inventory']],
  ['/schedules', [null, 'application/json', 'schedules']],
]);

const run = promisify(execFile);
let roomBusy = false;
let cubeQueue = Promise.resolve();
function withCube(action) {
  const result = cubeQueue.then(action);
  cubeQueue = result.catch(() => {});
  return result;
}

const liveStatus = { cubes: {} };
let polling = false;

async function readCubeStatus(host, identity) {
  return cubeSession(host, identity, lines => {
    const records = decodeStatus(lines);
    let names;
    let metadataError;
    let metadataBlocks;
    const types = ['Cube', 'Heizkörperthermostat', 'Heizkörperthermostat Plus', 'Wandthermostat', 'Fensterkontakt', 'Eco-Taster'];
    let topology = [];
    try {
      const { data, count } = readMetadata(lines);
      names = metadataNames(data);
      topology = readDevices(data).map(({ start, end, ...device }) =>
        ({ ...device, type: types[device.typeId] ?? 'Unbekannt' }));
      metadataBlocks = count;
    } catch (error) {
      metadataError = error.message;
    }
    const devices = Object.fromEntries(topology.map(device =>
      [device.address, deviceStatus(records.get(device.address), device.typeId)]));
    const info = readCubeIdentity(lines);
    const rawConfigs = decodeConfigurations(lines);
    const configurations = {};
    const weeks = {};
    for (const device of topology.filter(item => [1, 2, 3].includes(item.typeId))) {
      try {
        const config = thermostatConfiguration(rawConfigs.get(device.address), device);
        if (config) configurations[device.address] = config;
      } catch {}
      try { weeks[device.address] = decodeWeek(rawConfigs.get(device.address), device); } catch {}
    }
    const missing = topology.length - Object.values(devices).filter(Boolean).length;
    const error = missing === topology.length && missing > 0
      ? 'Der Cube meldet keine Gerätezustände oder Wochenprogramme.' : undefined;
    return { info, topology, devices, configurations, weeks, ...names, metadataBlocks, metadataError, error };
  });
}

const livePollInterval = 30_000;
let lastLivePoll = -Infinity;

async function pollStatuses() {
  const now = performance.now();
  if (polling || now - lastLivePoll < livePollInterval) return;
  lastLivePoll = now;
  polling = true;
  try {
    for (const host of cubeHosts) {
      try {
        const status = await withCube(async () => readCubeStatus(host, await cubeIdentity(host)));
        liveStatus.cubes[host] = { checkedAt: new Date().toISOString(), ...status };
      } catch (error) {
        liveStatus.cubes[host] = { checkedAt: new Date().toISOString(), error: error.message };
      }
    }
  } catch (error) {
    console.error('Statusabfrage', error.message);
  } finally {
    polling = false;
  }
}

function json(response, code, body) {
  response.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    .end(JSON.stringify(body));
}

const backupId = /^b-[a-f0-9-]{36}$/;
const restoreJobFile = host => new URL('cube-restore-job-' + host + '.json', settingsRoot);

async function readRestoreJob(host) {
  try {
    return JSON.parse(await readFile(restoreJobFile(host), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

async function saveRestoreJob(host, job) {
  const temporary = new URL(restoreJobFile(host).href + '.tmp');
  await writeFile(temporary, JSON.stringify(job) + '\n', { mode: 0o600 });
  await rename(temporary, restoreJobFile(host));
}

function restoreJobStatus(job) {
  if (!job) return null;
  const { active, message, pending, skipped, radio, total, backupId, state, nextAt } = job;
  return { active, message, pending, skipped, radio, total, backupId, state,
    rooms: job.enrollmentRooms, currentRoomId: job.currentRoomId,
    nextCheckAt: active && state !== 'sending' ? nextAt : null, radioLimits: restoreRadioLimits };
}

function restoreRadioReading(lines) {
  return { ...weekRadioStatus(lines), checkedAt: Date.now() };
}

function restoreTopology(lines) {
  const { data } = readMetadata(lines);
  const devices = readDevices(data).map(({ address, serial, roomId, typeId }) => [address, serial, roomId, typeId]);
  return JSON.stringify([readRooms(data).map(room => room.id).sort(), devices.sort()]);
}

async function queueEnrollmentRestore(host, identity, backup, live, assignment, serial, existing) {
  const saved = readMetadata(backup.lines).data;
  const sourceRooms = readRooms(saved).filter(room => backup.roomId == null || backup.roomId === room.id);
  const device = readDevices(saved).find(item => item.serial === serial);
  const source = sourceRooms.find(room => room.id === device?.roomId);
  const previous = existing?.enrollmentRooms && existing.backupId === backup.id ? existing : null;
  if (!source) return previous;

  const plan = prepareRestore(backup.lines, live, backup.roomId, true);
  const rooms = sourceRooms.map(room => previous?.enrollmentRooms.find(item => item.savedRoomId === room.id)
    ?? { savedRoomId: room.id, name: room.name, state: 'pairing' });
  const room = rooms.find(item => item.savedRoomId === source.id);
  const mapping = plan.mappings.find(item => item.savedRoomId === source.id && item.roomId === assignment.roomId);
  const notes = plan.skipped.filter(item => item.savedRoomId === source.id).map(item => item.message);
  let keys = previous?.active ? previous.keys : [];
  const remainingRooms = previous?.active ? rooms : rooms.map(item => item.state === 'queued'
    ? { ...item, state: 'blocked', notes: ['Vorheriger Auftrag beendet.'] } : item);
  if (!mapping) {
    if (room.state !== 'queued') Object.assign(room, { name: assignment.roomName, state: 'pairing', notes });
  } else if (!(previous?.active && room.state === 'queued' && room.roomId === mapping.roomId)) {
    const tasks = restoreTasks(plan).filter(task => task.room?.id === mapping.roomId);
    if (tasks.length) await saveBackup(host, live, 'Vor Wiederherstellung beim Anlernen', mapping.roomId);
    keys = [...keys.filter(key => !room.keys?.includes(key)), ...tasks.map(task => task.key)];
    Object.assign(room, { roomId: mapping.roomId, name: mapping.live,
      keys: tasks.map(task => task.key), pending: tasks.length, total: tasks.length, notes,
      state: tasks.length ? 'queued' : notes.length ? 'partial' : 'done' });
    remainingRooms[rooms.indexOf(room)] = room;
  }
  const pending = restoreTasks(plan).filter(task => keys.includes(task.key)).map(task => task.name);
  const active = keys.length > 0;
  const radio = active ? restoreRadioReading(live) : null;
  const job = { backupId: backup.id, roomId: backup.roomId ?? null, weeksOnly: true, serial: identity.serial, address: identity.address,
    enrollmentRooms: remainingRooms, keys, total: remainingRooms.reduce((sum, item) => sum + (item.total ?? 0), 0),
    pending, skipped: [], sendHistory: previous?.active ? previous.sendHistory : {}, active, state: active ? 'queued' : 'done',
    radio, nextAt: Date.now(), message: active ? 'Wochenpläne werden pro Raum wiederhergestellt.' : 'Raumstatus aktualisiert.' };
  await saveRestoreJob(host, job);
  return job;
}

function reconcileEnrollment(job, plan, planned) {
  const openKeys = new Set(planned.map(task => task.key));
  return job.enrollmentRooms.map(room => {
    if (room.state !== 'queued') return room;
    const matches = plan.mappings.some(item => item.savedRoomId === room.savedRoomId && item.roomId === room.roomId);
    const notes = plan.skipped.filter(item => item.savedRoomId === room.savedRoomId).map(item => item.message);
    if (!matches || notes.some(note => !room.notes.includes(note))) {
      return { ...room, state: 'blocked',
        notes: notes.length ? notes : ['Die Raumzuordnung hat sich geändert.'] };
    }
    const pending = room.keys.filter(key => openKeys.has(key)).length;
    return { ...room, pending, state: pending ? 'queued' : room.notes.length ? 'partial' : 'done' };
  });
}

const restoreReadInterval = 10_000;
const restoreResendDelay = 90_000;

async function processRestoreJob(host, job) {
  const identity = await cubeIdentity(host);
  if (identity.serial !== job.serial || identity.address !== job.address) {
    throw new Error('Die Identität des Cubes hat sich geändert.');
  }
  const live = await cubeSession(host, identity, lines => lines);
  if (!job.enrollmentRooms && restoreTopology(live) !== job.topology) {
    throw new Error('Die Raum- oder Gerätezuordnung hat sich geändert. Bitte die Wiederherstellung erneut prüfen.');
  }
  const saved = await getBackup(host, job.backupId);
  const plan = prepareRestore(saved.lines, live, job.roomId, job.weeksOnly);
  if (!job.enrollmentRooms && plan.skipped.some(item => !job.skipped.some(known => known.name === item.name && known.message === item.message))) {
    throw new Error('Der Cube liefert abweichende Gerätedaten. Bitte die Wiederherstellung erneut prüfen.');
  }
  let tasks = restoreTasks(plan).filter(task => job.keys.includes(task.key));
  if (job.enrollmentRooms) {
    const enrollmentRooms = reconcileEnrollment(job, plan, tasks);
    const queued = new Set(enrollmentRooms.filter(room => room.state === 'queued').map(room => room.roomId));
    const tasksByKey = new Map(tasks.filter(task => queued.has(task.room?.id)).map(task => [task.key, task]));
    tasks = job.keys.map(key => tasksByKey.get(key)).filter(Boolean);
    job = { ...job, enrollmentRooms };
  }
  const pending = tasks.map(({ name }) => name);
  const keys = tasks.map(({ key }) => key);
  if (!tasks.length) {
    await saveRestoreJob(host, { ...job, active: false, state: 'done', pending, keys, radio: null,
      message: job.enrollmentRooms?.some(room => ['partial', 'blocked'].includes(room.state))
        ? 'Einige Räume haben offene Hinweise.' : 'Alle vorgesehenen Änderungen wurden vom Cube zurückgelesen.' });
    return;
  }

  const now = Date.now();
  // Older queued jobs tracked only the last task.
  const legacyAttempts = job.lastKey ? { [job.lastKey]: { count: job.attempts, retryAt: job.retryAt ?? job.nextAt } } : {};
  const history = job.sendHistory ?? legacyAttempts;
  const sendHistory = Object.fromEntries(keys.filter(key => history[key]).map(key => [key, history[key]]));
  const ready = tasks.filter(task => (sendHistory[task.key]?.retryAt ?? 0) <= now);
  const inFlight = tasks.filter(task => sendHistory[task.key]?.retryAt > now);
  const radio = tasks.some(task => task.key !== 'names') ? restoreRadioReading(live) : null;
  if (!ready.length) {
    await saveRestoreJob(host, { ...job, state: 'verifying', radio, pending, keys, sendHistory, errors: 0,
      nextAt: Math.min(now + restoreReadInterval, ...inFlight.map(task => sendHistory[task.key].retryAt)),
      message: 'Wartet auf Bestätigung für ' + inFlight.length + ' ausstehende Änderungen …' });
    return;
  }
  const task = ready[0];
  const count = key => sendHistory[key]?.count ?? 0;
  if (count(task.key) >= 3) {
    if (job.enrollmentRooms) {
      const room = job.enrollmentRooms.find(item => item.roomId === task.room.id && item.state === 'queued');
      const remaining = tasks.filter(item => item.room.id !== room.roomId);
      const note = task.name + ' wurde nach drei Versuchen nicht bestätigt.';
      await saveRestoreJob(host, { ...job, active: remaining.length > 0, state: remaining.length ? 'queued' : 'error', radio,
        nextAt: now, keys: remaining.map(item => item.key), pending: remaining.map(item => item.name),
        enrollmentRooms: job.enrollmentRooms.map(item => item === room
          ? { ...item, state: 'blocked', notes: [...item.notes, note] } : item),
        message: note });
      return;
    }
    await saveRestoreJob(host, { ...job, active: false, state: 'error', radio, pending, keys, sendHistory,
      message: task.name + ' wurde nach drei Versuchen nicht bestätigt. Bitte erneut prüfen. ' + (job.lastMessage ?? '') });
    return;
  }
  if (task.key !== 'names' && !hasRestoreBudget(radio)) {
    const reasons = [];
    if (radio.duty >= restoreRadioLimits.pauseDuty) reasons.push('freies Funkbudget');
    if (radio.slots < restoreRadioLimits.minSlots) reasons.push('freie Plätze in der Warteschlange');
    await saveRestoreJob(host, { ...job, state: 'waiting', radio, pending, keys, sendHistory, errors: 0,
      nextAt: now + (inFlight.length ? restoreReadInterval : 60_000), message: 'Wartet auf ' + reasons.join(' und ') + '.' });
    return;
  }
  const batch = task.room ? ready.filter(item => item.room?.id === task.room.id && count(item.key) < 3) : [task];
  const label = batch.length > 1 ? task.room.name + ' · ' + batch.length + ' Wochentage' : task.name;
  // Persist the whole batch before writing in case the service stops mid-transfer.
  const reserved = { ...sendHistory };
  for (const item of batch) reserved[item.key] = { count: count(item.key) + 1, retryAt: now + 60_000 + restoreResendDelay };
  const sending = { ...job, radio, pending, keys, errors: 0, sendHistory: reserved,
    currentRoomId: task.room?.id, state: 'sending', nextAt: now + restoreReadInterval, message: 'Überträgt ' + label + ' …' };
  await saveRestoreJob(host, sending);
  const sent = new Set();
  let result;
  try {
    result = await restoreBatch(host, identity, live, plan, batch, key => sent.add(key));
  } catch (error) {
    result = { confirmed: false, message: error.message };
  }
  const checkedAt = Date.now();
  for (const key of sent) sendHistory[key] = { count: reserved[key].count, retryAt: checkedAt + restoreResendDelay };
  await saveRestoreJob(host, { ...sending, state: 'verifying', lastMessage: result.message, sendHistory,
    nextAt: checkedAt + (result.confirmed ? 0 : restoreReadInterval),
    message: result.confirmed ? label + ' bestätigt. Prüft die nächsten Änderungen.'
      : (result.message ? label + ' · ' + result.message : 'Prüft die Bestätigung für ' + label + ' …') });
}

async function processRestoreJobs() {
  if (roomBusy) return;
  roomBusy = true;
  try {
    for (const host of cubeHosts) {
      const job = await readRestoreJob(host);
      if (!job?.active || job.nextAt > Date.now()) continue;
      try {
        await withCube(() => processRestoreJob(host, job));
      } catch (error) {
        const latest = await readRestoreJob(host);
        const errors = (latest.errors ?? 0) + 1;
        await saveRestoreJob(host, { ...latest, errors, active: errors < 3, state: errors < 3 ? 'waiting' : 'error',
          nextAt: Math.max(latest.nextAt, Date.now() + 60_000), message: error.message });
      }
    }
  } catch (error) {
    console.error('Wiederherstellungsauftrag', error.message);
  } finally { roomBusy = false; }
}

function backupFile(host, id) {
  return new URL('cube-backup-' + host + '-' + id + '.json', settingsRoot);
}
async function saveBackup(host, lines, reason, roomId = null) {
  const summary = roomId == null ? validateCubeBackup(lines) : validateRoomBackup(lines, roomId);
  const backup = { id: 'b-' + randomUUID(), cube: host, capturedAt: new Date().toISOString(), reason, roomId, ...summary, lines };
  await writeFile(backupFile(host, backup.id), JSON.stringify(backup) + '\n', { mode: 0o600, flag: 'wx' });
  return backup;
}
async function getBackup(host, id) {
  if (backupId.test(id)) return JSON.parse(await readFile(backupFile(host, id), 'utf8'));
  if (!snapshotId.test(id)) throw new Error('Ungültige Sicherungs-ID.');
  const raw = JSON.parse(await readFile(new URL(id + '/max-backup.json', snapshotRoot), 'utf8'));
  const lines = raw.cubes[host]?.lines;
  if (!lines) throw new Error('Cube fehlt in der Sicherung.');
  return { id, cube: host, capturedAt: raw.captured_at, reason: 'Archiv', ...validateCubeBackup(lines), lines };
}
async function cubeBackup(request, response, url) {
  const host = url.searchParams.get('cube');
  if (!validHost(host)) return json(response, 400, { error: 'Unbekannter Cube.' });
  if (request.method === 'GET') {
    if (url.searchParams.get('job') === '1') return json(response, 200, { job: restoreJobStatus(await readRestoreJob(host)) });
    const id = url.searchParams.get('id');
    if (id) {
      const backup = await getBackup(host, id);
      response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store',
        'Content-Disposition': 'attachment; filename="max-' + host + '-' + backup.id + '.json"' });
      return response.end(JSON.stringify(backup));
    }
    const prefix = 'cube-backup-' + host + '-';
    const files = await readdir(settingsRoot);
    const ids = files.filter(file => file.startsWith(prefix) && file.endsWith('.json'))
      .map(file => file.slice(prefix.length, -5)).filter(id => backupId.test(id));
    const backups = [];
    for (const id of [...ids, ...await listSnapshots()]) {
      try {
        const { lines, ...entry } = await getBackup(host, id);
        entry.roomOptions = readRooms(readMetadata(lines).data)
          .filter(room => entry.roomId == null || room.id === entry.roomId)
          .map(({ id, name }) => ({ id, name }));
        backups.push(entry);
      } catch (error) { console.error('Cube-Sicherung', id, error.message); }
    }
    backups.sort((a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt));
    return json(response, 200, { backups });
  }
  if (request.method !== 'POST') return json(response, 405, { error: 'Methode nicht unterstützt.' });
  if (request.headers.origin !== 'http://' + request.headers.host
      || request.headers['content-type'] !== 'application/json') {
    return json(response, 403, { error: 'Aktion nur über das Dashboard möglich.' });
  }
  const size = Number(request.headers['content-length']);
  if (!Number.isInteger(size) || size < 2 || size > 512) return json(response, 400, { error: 'Ungültige Anfrage.' });
  let input;
  try {
    let body = '';
    for await (const chunk of request) body += chunk.toString('utf8');
    input = JSON.parse(body);
    if (input?.roomId != null && (!Number.isInteger(input.roomId) || input.roomId < 1 || input.roomId > 255)) {
      throw new Error('Ungültige Raum-ID.');
    }
    if (!['capture', 'preview', 'restore', 'delete', 'cancel-restore'].includes(input?.action)
        || (!['capture', 'cancel-restore'].includes(input.action) && typeof input.id !== 'string')) throw new Error('Unbekannte Aktion.');
  } catch (error) { return json(response, 400, { error: error.message }); }
  if (roomBusy) return json(response, 409, { error: 'Ein Cube wird gerade verarbeitet.' });
  roomBusy = true;
  try {
    const existingJob = await readRestoreJob(host);
    if (input.action === 'cancel-restore') {
      if (!existingJob?.active) return json(response, 200, { job: restoreJobStatus(existingJob) });
      const job = { ...existingJob, active: false, state: 'cancelled',
        message: 'Auftrag abgebrochen. Bereits übertragene Änderungen bleiben bestehen.' };
      await saveRestoreJob(host, job);
      return json(response, 200, { job: restoreJobStatus(job) });
    }
    if (existingJob?.active && (input.action === 'restore' || input.action === 'delete' && input.id === existingJob.backupId)) {
      return json(response, 409, { error: 'Auf diesem Cube läuft bereits eine Wiederherstellung.' });
    }
    if (input.action === 'delete') {
      if (!backupId.test(input.id) || input.confirmed !== true) {
        return json(response, 400, { error: 'Wähle eine einzelne Cube-Sicherung aus und bestätige das Löschen.' });
      }
      try {
        await unlink(backupFile(host, input.id));
      } catch (error) {
        if (error.code === 'ENOENT') return json(response, 404, { error: 'Die Sicherung ist für diesen Cube nicht vorhanden.' });
        throw error;
      }
      return json(response, 200, { deleted: input.id });
    }
    return await withCube(async () => {
      const identity = await cubeIdentity(host);
      const live = await cubeSession(host, identity, lines => lines);
      if (input.action === 'capture') {
        const { lines, ...backup } = await saveBackup(host, live, 'Manuell');
        return json(response, 201, { backup });
      }
      const saved = await getBackup(host, input.id);
      const header = saved.lines.find(line => line.startsWith('H:'))?.slice(2).split(',');
      if (saved.cube !== host || header?.[0] !== identity.serial || header?.[1]?.toUpperCase() !== identity.address) {
        throw new Error('Die Sicherung gehört zu einem anderen Cube.');
      }
      const roomId = input.roomId ?? null;
      if (saved.roomId != null && saved.roomId !== roomId) {
        throw new Error('Diese Sicherung gilt nur für den darin gespeicherten Raum.');
      }
      const weeksOnly = input.weeksOnly === true;
      const plan = prepareRestore(saved.lines, live, roomId, weeksOnly);
      const significant = live.filter(line => line.startsWith('M:') || line.startsWith('C:'));
      const token = createHash('sha256').update(JSON.stringify([host, input.id, roomId, weeksOnly, significant, saved.lines])).digest('hex');
      const radio = plan.weekRequests.length || plan.configurations.length ? restoreRadioReading(live) : null;
      const radioBlocked = Boolean(radio && !hasRestoreBudget(radio));
      const preview = { names: plan.names, configurations: plan.configurations.length, radio, radioBlocked, radioLimits: restoreRadioLimits,
        skipped: plan.skipped, mappings: plan.mappings, needsEnrollment: plan.needsEnrollment,
        weeks: plan.weekRequests.map(({ room, days }) => ({ name: room.name, days: Object.keys(days) })) };
      if (input.action === 'preview') {
        return json(response, 200, { token, preview: { ...preview, changesByRoom: weeksOnly ? [] : restorePreviewChanges(plan) } });
      }
      if (input.token !== token) return json(response, 409, { error: 'Die Daten haben sich geändert. Bitte Vorschau erneut laden.' });
      const tasks = restoreTasks(plan);
      if (!tasks.length) throw new Error('Die Sicherung enthält keine ausstehenden Änderungen.');
      let safetyId;
      try {
        safetyId = (await saveBackup(host, live, 'Vor Wiederherstellung',
          roomId == null ? null : plan.mappings[0]?.roomId ?? null)).id;
      } catch (error) {
        if (error.code) throw error;
        safetyId = 'restore-before-' + randomUUID() + '.json';
        await writeFile(new URL(safetyId, settingsRoot),
          JSON.stringify({ cube: host, capturedAt: new Date().toISOString(), lines: live }) + '\n',
          { mode: 0o600, flag: 'wx' });
      }
      const job = { backupId: input.id, roomId, weeksOnly, serial: identity.serial, address: identity.address,
        topology: restoreTopology(live), keys: tasks.map(({ key }) => key), total: tasks.length,
        pending: tasks.map(({ name }) => name), skipped: plan.skipped, safetyId, active: true,
        state: radioBlocked ? 'waiting' : 'queued', radio, nextAt: Date.now(),
        message: 'Wiederherstellung eingeplant.' };
      await saveRestoreJob(host, job);
      return json(response, 202, { job: restoreJobStatus(job) });
    });
  } catch (error) {
    return json(response, 409, { error: error.message });
  } finally { roomBusy = false; }
}

async function deviceEnrollment(request, response) {
  if (request.headers.origin !== 'http://' + request.headers.host
      || request.headers['content-type'] !== 'application/json') {
    return json(response, 403, { error: 'Aktion nur über das Dashboard möglich.' });
  }
  const size = Number(request.headers['content-length']);
  if (!Number.isInteger(size) || size < 2 || size > 768) return json(response, 400, { error: 'Ungültige Anfrage.' });
  let input;
  try {
    request.setEncoding('utf8');
    let body = '';
    for await (const chunk of request) body += chunk;
    input = JSON.parse(body);
    if (!validHost(input?.cube) || !['inspect', 'detect', 'assign'].includes(input.action)) {
      throw new Error('Unbekannte Anlernaktion.');
    }
    if (input.backupId !== undefined && (typeof input.backupId !== 'string'
      || (!backupId.test(input.backupId) && !snapshotId.test(input.backupId)))) {
      throw new Error('Ungültige Sicherung für die Gerätezuordnung.');
    }
    if (input.restoreWeeks === true && !input.backupId) throw new Error('Wähle eine Sicherung für die Wochenpläne.');
    if (input.action === 'assign' && (!/^[0-9A-F]{6}$/.test(input.address ?? '')
        || !/^[A-Za-z0-9]{10}$/.test(input.serial ?? '')
        || (input.roomId != null ? !Number.isInteger(input.roomId) || input.roomId < 1 || input.roomId > 255
          : typeof input.newRoom !== 'string' || !input.newRoom.trim()))) {
      throw new Error('Gerät und Zielraum sind erforderlich.');
    }
  } catch (error) { return json(response, 400, { error: error.message }); }
  if (roomBusy) return json(response, 409, { code: 'CUBE_BUSY', error: 'Ein Cube wird gerade verarbeitet.' });
  roomBusy = true;
  try {
    const host = input.cube;
    const autoBackup = input.action === 'assign' && input.restoreWeeks === true ? await getBackup(host, input.backupId) : null;
    const existing = autoBackup ? await readRestoreJob(host) : null;
    if (existing?.active && (!existing.enrollmentRooms || existing.backupId !== autoBackup.id)) {
      return json(response, 409, { error: 'Auf dem Cube läuft eine Wiederherstellung aus einem anderen Auftrag.' });
    }
    let verifiedLines;
    let verifiedIdentity;
    const id = input.backupId ?? await activeId();
    let saved;
    if (input.backupId) saved = (autoBackup ?? await getBackup(host, id)).lines;
    else if (id) {
      const archived = JSON.parse(await readFile(new URL(id + '/max-backup.json', snapshotRoot), 'utf8'));
      saved = archived.cubes[host]?.lines;
    }
    const result = await withCube(async () => {
      const identity = await cubeIdentity(host);
      if (saved) {
        const archived = readCubeIdentity(saved);
        if (archived.serial !== identity.serial || archived.address !== identity.address) {
          throw new Error('Die Sicherung gehört zu einem anderen Cube.');
        }
      }
      if (input.action === 'inspect') return cubeSession(host, identity, lines => enrollmentOptions(lines, identity, saved));
      if (input.action === 'detect') return detectDevice(host, identity, saved);
      return assignDevice(host, identity, saved, {
        address: input.address, serial: input.serial, roomId: input.roomId, newRoom: input.newRoom?.trim(),
      }, async lines => {
        const file = new URL('device-enrollment-' + randomUUID() + '.json', settingsRoot);
        await writeFile(file, JSON.stringify({ cube: host, capturedAt: new Date().toISOString(), lines }) + '\n',
          { mode: 0o600, flag: 'wx' });
      }, lines => { verifiedLines = lines; verifiedIdentity = identity; });
    });
    if (autoBackup) {
      try {
        result.weekRestore = restoreJobStatus(await queueEnrollmentRestore(host, verifiedIdentity,
          autoBackup, verifiedLines, result, input.serial, existing));
      } catch (error) {
        result.weekRestoreError = error.message;
        console.error('Wochenplan nach Anlernen', error.message);
      }
    }
    return json(response, 200, result);
  } catch (error) {
    console.error('Gerät anlernen', error.message);
    return json(response, 409, { error: error.message });
  } finally { roomBusy = false; }
}

async function deviceManagement(request, response) {
  if (request.headers.origin !== 'http://' + request.headers.host
      || request.headers['content-type'] !== 'application/json') {
    return json(response, 403, { error: 'Aktion nur über das Dashboard möglich.' });
  }
  const size = Number(request.headers['content-length']);
  if (!Number.isInteger(size) || size < 2 || size > 8192) return json(response, 400, { error: 'Ungültige Anfrage.' });
  let input;
  try {
    let body = '';
    request.setEncoding('utf8');
    for await (const chunk of request) body += chunk;
    input = JSON.parse(body);
    const validRoom = id => Number.isInteger(id) && id >= 1 && id <= 255;
    if (!validHost(input?.cube) || input.confirmed !== true) throw new Error('Cube und Bestätigung sind erforderlich.');
    if (input.force !== undefined && (input.action !== 'remove' || typeof input.force !== 'boolean')) {
      throw new Error('Ungültige Option zum Entfernen.');
    }
    if (['create-room', 'delete-room'].includes(input.action)) {
      if (typeof input.name !== 'string' || !input.name.trim() || Buffer.byteLength(input.name, 'utf8') > 50
          || (input.action === 'delete-room' && (!validRoom(input.roomId) || !Array.isArray(input.members)
            || input.members.length > 255 || input.members.some(member => typeof member !== 'string'
              || !/^[0-9A-F]{6}\/[A-Za-z0-9]{10}$/.test(member))))) {
        throw new Error('Bitte Raumname und Geräteliste prüfen.');
      }
    } else if (!['move', 'remove', 'display'].includes(input.action)
        || !/^[0-9A-F]{6}$/.test(input.address ?? '') || !/^[A-Za-z0-9]{10}$/.test(input.serial ?? '')
        || (input.sourceRoomId !== 0 && !validRoom(input.sourceRoomId))
        || (input.action === 'move' && !validRoom(input.roomId))
        || (input.action === 'display' && !['actual', 'target'].includes(input.display))) {
      throw new Error('Bitte Gerät und Ziel prüfen.');
    }
  } catch (error) { return json(response, 400, { error: error.message }); }
  if (roomBusy) return json(response, 409, { error: 'Ein Cube wird gerade verarbeitet.' });
  roomBusy = true;
  try {
    const result = await withCube(async () => {
      const identity = await cubeIdentity(input.cube);
      const backup = async lines => {
        if (input.action === 'delete-room' && input.members.length) {
          let fullRoom;
          try { fullRoom = validateRoomBackup(lines, input.roomId); } catch { /* Save the available raw data instead. */ }
          if (fullRoom) return (await saveBackup(input.cube, lines, 'Vor Raumlöschung', input.roomId)).id;
        }
        const file = 'device-management-' + randomUUID() + '.json';
        await writeFile(new URL(file, settingsRoot),
          JSON.stringify({ cube: input.cube, capturedAt: new Date().toISOString(), lines }) + '\n',
          { mode: 0o600, flag: 'wx' });
        return file;
      };
      const result = input.action === 'display' ? await setWallDisplay(input.cube, identity, input)
        : ['create-room', 'delete-room'].includes(input.action) ? await manageRoom(input.cube, identity, input, backup)
          : await manageDevice(input.cube, identity, input, backup);
      if (result.confirmed) {
        try {
          const status = await readCubeStatus(input.cube, identity);
          liveStatus.cubes[input.cube] = { checkedAt: new Date().toISOString(), ...status };
        } catch { /* The regular poll will refresh the room list. */ }
      }
      return result;
    });
    if (input.action === 'remove') {
      diagnostics.record(input.cube, 'Gerät entfernen', result.confirmed ? 'Entfernung vom Cube zurückgelesen'
        : result.message ?? 'Entfernung offen');
    }
    return json(response, 200, result);
  } catch (error) {
    console.error('Geräteverwaltung', error.message);
    return json(response, 409, { error: error.message });
  } finally { roomBusy = false; }
}

async function cubeClock(request, response) {
  if (request.headers.origin !== 'http://' + request.headers.host
      || request.headers['content-type'] !== 'application/json') {
    return json(response, 403, { error: 'Aktion nur über das Dashboard möglich.' });
  }
  const size = Number(request.headers['content-length']);
  if (!Number.isInteger(size) || size < 2 || size > 512) return json(response, 400, { error: 'Ungültige Anfrage.' });
  let input;
  try {
    let body = '';
    for await (const chunk of request) body += chunk.toString('utf8');
    input = JSON.parse(body);
    if (!validHost(input?.cube) || !['read', 'apply'].includes(input.action)) throw new Error('Cube oder Aktion ungültig.');
    if (input.action === 'apply') zoneBytes(input.zone, input.automatic);
  } catch (error) { return json(response, 400, { error: error.message }); }
  if (roomBusy) return json(response, 409, { error: 'Ein Cube wird gerade verarbeitet.' });
  roomBusy = true;
  try {
    const result = await withCube(async () => {
      const identity = await cubeIdentity(input.cube);
      if (input.action === 'apply') return configureClock(input.cube, identity, input.zone, input.automatic);
      const { clock, zone } = await cubeSession(input.cube, identity, lines => readClock(lines, identity));
      const options = [['Europe/Berlin', true], ['Europe/Berlin', false], ['UTC', false]];
      const matching = options.find(([name, automatic]) => zone?.equals(zoneBytes(name, automatic)));
      return { clock, zone: matching?.[0], automatic: matching?.[1] };
    });
    return json(response, 200, result);
  } catch (error) {
    return json(response, 502, { error: error.message });
  } finally { roomBusy = false; }
}

async function weekProgram(request, response) {
  if (request.headers.origin !== 'http://' + request.headers.host
      || request.headers['content-type'] !== 'application/json') {
    return json(response, 403, { error: 'Änderungen sind nur über das Dashboard möglich.' });
  }
  const size = Number(request.headers['content-length']);
  if (!Number.isInteger(size) || size < 2 || size > 12_288) return json(response, 400, { error: 'Ungültige Anfrage.' });
  let input;
  let daysToWrite;
  try {
    request.setEncoding('utf8');
    let body = '';
    for await (const chunk of request) body += chunk;
    input = JSON.parse(body);
    if (!validHost(input?.cube) || !Array.isArray(input.rooms) || !input.rooms.length || input.rooms.length > 32
        || input.rooms.some(room => room?.cube !== input.cube
          || !Number.isInteger(room.roomId) || room.roomId < 1 || room.roomId > 255)
        || (input.preview !== true && (typeof input.token !== 'string' || !/^[a-f0-9]{64}$/.test(input.token)))) {
      throw new Error('Bitte nur Räume des ausgewählten Cubes und eine gültige Vorschau angeben.');
    }
    daysToWrite = normalizeScheduleChanges(input.days);
  } catch (error) {
    return json(response, 400, { error: error.message });
  }
  if (roomBusy) return json(response, 409, { error: 'Der Cube wird gerade abgefragt.' });
  roomBusy = true;
  try {
    return await withCube(async () => {
      const host = input.cube;
      const cube = { info: await cubeIdentity(host) };
      const selectedRooms = [...new Set(input.rooms.map(room => room.roomId))].sort((a, b) => a - b);
      const { plans, unchanged, radio } = await cubeSession(host, cube.info, lines => {
        const { data } = readMetadata(lines);
        const plans = buildWeekPlan(lines, { devices: readDevices(data) }, selectedRooms, daysToWrite);
        const unchanged = readRooms(data).filter(room => selectedRooms.includes(room.id)
          && !plans.some(plan => plan.roomId === room.id))
          .map(room => ({ cube: host, roomId: room.id, name: room.name }));
        const radio = input.preview === true && plans.length ? [{ cube: host, ...weekRadioStatus(lines) }] : [];
        return { plans, unchanged, radio };
      });
      const changes = plans.map(plan => ({
        cube: host, roomId: plan.roomId, name: plan.name, days: Object.keys(plan.changes),
        thermostats: plan.guards.map(({ device, original }) => ({
          address: device.address, name: device.name, original: original.toString('base64'),
        })),
      }));
      const token = createHash('sha256').update(JSON.stringify([cube.info.serial, host, changes, unchanged, daysToWrite])).digest('hex');
      if (input.preview === true) return json(response, 200, {
        token, unchanged, radio,
        rooms: changes.map(room => ({ ...room, thermostats: room.thermostats.map(({ original, ...device }) => device) })),
      });
      if (input.token !== token) return json(response, 409, { error: 'Stand hat sich geändert. Bitte Vorschau erneut laden.' });
      if (!changes.length) return json(response, 200, { rooms: [] });
      const backup = new URL('week-program-' + randomUUID() + '.json', settingsRoot);
      await writeFile(backup, JSON.stringify({ capturedAt: new Date().toISOString(), rooms: changes, days: daysToWrite }) + '\n',
        { mode: 0o600, flag: 'wx' });
      const rooms = [];
      const liveWeeks = liveStatus.cubes[host]?.weeks;
      for (const plan of plans) {
        const [result] = await applyWeekPlan(host, cube, [plan]);
        if (liveWeeks) for (const item of result.thermostats) if (item.week) liveWeeks[item.address] = item.week;
        rooms.push({ ...result, cube: host });
      }
      return json(response, 200, { rooms });
    });
  } catch (error) {
    console.error('Wochenprogramm', error.message);
    return json(response, 502, { error: error.message });
  } finally {
    roomBusy = false;
  }
}

function thermostatError(lines, address) {
  const { data } = readMetadata(lines);
  const device = readDevices(data).find(item => item.address === address && [1, 2, 3].includes(item.typeId));
  const status = decodeStatus(lines).get(address);
  if (!device || !status || !(status[5] & 0x10)) throw new Error('Kein gültiger Status für das gewählte Thermostat.');
  return Boolean(status[5] & 0x08);
}

async function acknowledgeThermostatError(host, identity, address) {
  const sent = await cubeSession(host, identity, async (lines, socket, readLine) => {
    if (!thermostatError(lines, address)) return false;
    const radio = weekRadioStatus(lines);
    if (radio.duty >= 100 || radio.slots === 0) throw new Error('Funkbudget oder Warteschlange voll.');
    const backup = new URL('device-error-before-clear-' + randomUUID() + '.json', settingsRoot);
    await writeFile(backup, JSON.stringify({ cube: host, address, capturedAt: new Date().toISOString(), lines }) + '\n',
      { mode: 0o600, flag: 'wx' });
    socket.write('r:01,' + Buffer.from(address, 'hex').toString('base64') + '\r\n');
    let reply;
    do { reply = await readLine(); } while (!reply.startsWith('S:'));
    if (!/^S:[0-9a-f]{2},0,[0-9a-f]{2}$/i.test(reply.trim())) {
      throw new Error('Cube hat die Quittierung abgelehnt (' + reply + ').');
    }
    return true;
  });
  const cleared = !sent || await cubeSession(host, identity, lines => !thermostatError(lines, address));
  return { cleared, sent };
}

async function deviceConfiguration(request, response) {
  const origin = 'http://' + request.headers.host;
  if (request.headers.origin !== origin || request.headers['content-type'] !== 'application/json') {
    return json(response, 403, { error: 'Änderungen sind nur über das Dashboard möglich.' });
  }
  const size = Number(request.headers['content-length']);
  if (!Number.isInteger(size) || size < 2 || size > 2048) return json(response, 400, { error: 'Ungültige Anfrage.' });
  let input;
  try {
    request.setEncoding('utf8');
    let body = '';
    for await (const chunk of request) body += chunk;
    input = JSON.parse(body);
    if (!validHost(input?.cube) || typeof input.address !== 'string' || !/^[0-9A-F]{6}$/.test(input.address)) {
      throw new Error('Bitte einen Cube und ein Thermostat auswählen.');
    }
    const deviceAction = ['acknowledge-error', 'inspect-status'].includes(input.action);
    if (!deviceAction && (typeof input.allRooms !== 'boolean'
        || (input.roomIds !== undefined && (input.allRooms || !Array.isArray(input.roomIds)
          || input.roomIds.length < 1 || input.roomIds.length > 255
          || input.roomIds.some(id => !Number.isInteger(id) || id < 1 || id > 255)))
        || (input.addresses !== undefined && (!Array.isArray(input.addresses) || !input.addresses.length
          || input.addresses.some(address => typeof address !== 'string' || !/^[0-9A-F]{6}$/.test(address))))
        || (input.roomId !== undefined && (!Number.isInteger(input.roomId) || input.roomId < 1 || input.roomId > 255))
        || (input.preview !== true && (typeof input.token !== 'string' || !/^[a-f0-9]{64}$/.test(input.token))))) {
      throw new Error('Gerät und gültige Vorschau sind erforderlich.');
    }
    if (!deviceAction) validateChanges(input.changes);
  } catch (error) {
    return json(response, 400, { error: error.message });
  }
  if (roomBusy) return json(response, 409, { error: 'Der Cube wird gerade abgefragt.' });
  roomBusy = true;
  try {
    return await withCube(async () => {
      const host = input.cube;
      const sourceCube = { info: await cubeIdentity(host) };
      if (input.action === 'inspect-status') {
        const status = await readCubeStatus(host, sourceCube.info);
        liveStatus.cubes[host] = { checkedAt: new Date().toISOString(), ...status };
        if (status.metadataError) throw new Error(status.metadataError);
        if (!status.topology.some(device => device.address === input.address && [1, 2, 3].includes(device.typeId))) {
          throw new Error('Thermostat fehlt in der aktuellen Geräteliste.');
        }
        return json(response, 200, { hasStatus: status.devices[input.address]?.batteryLow != null,
          hasConfiguration: Boolean(status.configurations[input.address]) });
      }
      if (input.action === 'acknowledge-error') {
        const result = await acknowledgeThermostatError(host, sourceCube.info, input.address);
        const reading = liveStatus.cubes[host]?.devices?.[input.address];
        if (result.cleared && reading) delete reading.deviceError;
        return json(response, 200, result);
      }
      const plans = await cubeSession(host, sourceCube.info, lines => {
        const { data } = readMetadata(lines);
        const roomIds = new Set(readRooms(data).map(room => room.id));
        const records = decodeConfigurations(lines);
        const thermostats = readDevices(data).filter(device =>
          [1, 2, 3].includes(device.typeId) && thermostatConfiguration(records.get(device.address), device));
        const source = input.roomId === undefined
          ? thermostats.some(device => device.address === input.address)
          : roomIds.has(input.roomId) && thermostats.some(device => device.roomId === input.roomId);
        if (!source) throw new Error('Für die Auswahl ist am Cube kein Thermostat verfügbar.');
        if (input.roomIds?.some(id => !roomIds.has(id) || !thermostats.some(device => device.roomId === id))) {
          throw new Error('Mindestens ein gewählter Raum hat kein verfügbares Thermostat auf diesem Cube.');
        }
        const targets = thermostats.filter(device => input.allRooms ? roomIds.has(device.roomId)
          : input.roomIds ? input.roomIds.includes(device.roomId)
            : input.roomId !== undefined ? device.roomId === input.roomId : device.address === input.address);
        if (input.addresses?.some(address => !targets.some(device => device.address === address))) {
          throw new Error('Mindestens ein offenes Thermostat ist in diesem Bereich nicht mehr verfügbar.');
        }
        const selected = input.addresses ? targets.filter(device => input.addresses.includes(device.address)) : targets;
        const statuses = decodeStatus(lines);
        return buildConfigurationPlan(lines, selected, input.changes).map(plan => ({
          ...plan, deviceError: Boolean(statuses.get(plan.device.address)?.[5] & 0x08),
        }));
      });
      const preview = plans.map(({ device, original, fields, after, deviceError }) => ({
        cube: host, roomId: device.roomId, address: device.address, name: device.name,
        previous: original.toString('base64'), deviceError, changes: Object.fromEntries(fields.map(key => [key, after[key]])),
      }));
      const token = createHash('sha256').update(JSON.stringify([sourceCube.info.serial, host, preview])).digest('hex');
      if (input.preview === true) {
        return json(response, 200, {
          token, devices: preview.map(({ previous, ...item }) => item),
        });
      }
      if (input.token !== token) return json(response, 409, { error: 'Stand hat sich geändert. Bitte Vorschau erneut laden.' });
      if (!preview.length) return json(response, 200, { devices: [] });
      const backup = new URL('configuration-' + randomUUID() + '.json', settingsRoot);
      await writeFile(backup, JSON.stringify({ capturedAt: new Date().toISOString(), devices: preview }) + '\n',
        { mode: 0o600, flag: 'wx' });
      const result = await applyConfiguration(host, sourceCube, plans);
      const liveConfigs = liveStatus.cubes[host]?.configurations;
      if (liveConfigs) {
        for (const item of result) if (item.configuration) liveConfigs[item.address] = item.configuration;
      }
      return json(response, 200, { devices: result.map(item => ({ ...item, cube: host })) });
    });
  } catch (error) {
    console.error('Gerätekonfiguration', error.message);
    return json(response, 502, { error: error.message });
  } finally {
    roomBusy = false;
  }
}

async function updateMetadataName(request, response, kind) {
  const host = request.headers.host;
  if (request.headers.origin !== 'http://' + host || request.headers['content-type'] !== 'application/json') {
    return json(response, 403, { error: 'Änderungen sind nur über das Dashboard möglich.' });
  }
  const length = Number(request.headers['content-length']);
  if (!Number.isInteger(length) || length < 2 || length > 512) return json(response, 400, { error: 'Ungültige Anfrage.' });
  let body = '';
  request.setEncoding('utf8');
  for await (const chunk of request) body += chunk;
  let input;
  try { input = JSON.parse(body); } catch {}
  const name = typeof input?.name === 'string' ? input.name.trim() : '';
  const cube = input?.cube;
  const roomId = input?.roomId;
  const address = input?.address;
  const serial = input?.serial;
  const validTarget = kind === 'room' ? Number.isInteger(roomId) && roomId > 0 && roomId <= 255
      && (input.previousName === undefined || typeof input.previousName === 'string')
    : typeof address === 'string' && /^[0-9A-F]{6}$/.test(address)
      && (serial === undefined || typeof serial === 'string' && /^[A-Za-z0-9]{10}$/.test(serial));
  if (!validHost(cube) || !validTarget
      || !name || Buffer.byteLength(name, 'utf8') > 50 || /[\u0000-\u001f\u007f]/.test(name)) {
    return json(response, 400, { error: 'Ziel und ein Name mit 1 bis 50 UTF-8-Bytes sind erforderlich.' });
  }
  if (roomBusy) return json(response, 409, { error: 'Der Cube wird gerade abgefragt.' });
  roomBusy = true;
  try {
    async function backup(original) {
      const stamp = new Date().toISOString().replaceAll(':', '-');
      const file = new URL(kind + '-metadata-' + cube + '-' + stamp + '.json', settingsRoot);
      await writeFile(file, JSON.stringify({ cube, roomId, address, block: original.toString('base64') }) + '\n',
        { flag: 'wx', mode: 0o600 });
    }
    const updated = await withCube(async () => {
      const identity = await cubeIdentity(cube);
      if (kind === 'room') return { rooms: await renameRoom(cube, identity, roomId, name, backup, input.previousName) };
      return { deviceNames: await renameDevice(cube, identity, { address, serial }, name, backup) };
    });
    liveStatus.cubes[cube] = { ...liveStatus.cubes[cube], ...updated };
    return json(response, 200, updated);
  } catch (error) {
    if (error.code === 'DEVICE_NOT_FOUND') return json(response, 404, { error: error.message });
    console.error('Metadaten umbenennen', error.message);
    return json(response, 502, { error: error.message });
  } finally {
    roomBusy = false;
  }
}

async function roomTemperature(request, response) {
  const host = request.headers.host;
  const allowedHost = lanHost ? host === lanHost : /^(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(host ?? '');
  if (!allowedHost
      || request.headers.origin !== 'http://' + host
      || request.headers['content-type'] !== 'application/json') {
    return json(response, 403, { error: 'Nur über das lokale Dashboard verfügbar.' });
  }
  const length = Number(request.headers['content-length']);
  if (!Number.isInteger(length) || length < 2 || length > 128) {
    return json(response, 400, { error: 'Ungültige Anfrage.' });
  }
  if (roomBusy) return json(response, 409, { error: 'Der Cube wird gerade abgefragt.' });
  roomBusy = true;
  try {
    let body = '';
    for await (const chunk of request) body += chunk.toString('utf8');
    let input;
    try { input = JSON.parse(body); } catch {}
    const target = input?.target;
    const cubeHost = input?.cube;
    const roomId = input?.roomId;
    const mode = input?.mode ?? '';
    if (!['', 'auto', 'manual'].includes(mode)) {
      return json(response, 400, { error: 'Ungültiger Betriebsmodus.' });
    }
    if (!validHost(cubeHost)
        || !Number.isInteger(roomId) || roomId < 1 || roomId > 255) {
      return json(response, 400, { error: 'Cube und Raum müssen angegeben werden.' });
    }
    if (target !== null && (typeof target !== 'number' || target < 5 || target > 30
        || !Number.isInteger(target * 2))) {
      return json(response, 400, { error: 'Sollwert muss zwischen 5 und 30 °C im 0,5-°C-Raster liegen.' });
    }
    const script = fileURLToPath(new URL('set-room-temperature.mjs', import.meta.url));
    const { stdout } = await withCube(async () => {
      await cubeIdentity(cubeHost);
      if (target !== null || mode) diagnostics.record(cubeHost, 'Raumsteuerung', 'Sollwert oder Betriebsmodus angefordert');
      return run(process.execPath,
        [script, fileURLToPath(identityFile(cubeHost)), cubeHost, '--room-id=' + roomId,
          target === null ? (mode ? '--mode' : '--read') : String(target), mode],
        { timeout: 28000, maxBuffer: 8192 });
    });
    const reading = JSON.parse(stdout);
    const liveDevices = liveStatus.cubes[cubeHost]?.devices;
    if (liveDevices) {
      for (const { address, name, ...status } of reading.thermostats) {
        if (status.mode) liveDevices[address] = status;
      }
    }
    return json(response, 200, reading);
  } catch (error) {
    const message = error.stderr?.match(/^Error: (.+)$/m)?.[1];
    console.error('Raumsteuerung', message ?? error.message);
    return json(response, 502, { error: message ?? 'Cube-Rückmeldung nicht verfügbar. Sollwerte erneut auslesen.' });
  } finally {
    roomBusy = false;
  }
}

const diagnostics = createDiagnostics(settingsRoot);
setCubeDiagnostics(diagnostics);
diagnostics.record(null, 'Dienst', 'MAX! Manager gestartet.');
setInterval(() => { void diagnostics.prune(); }, 60 * 60_000).unref();
setInterval(processRestoreJobs, 5_000).unref();

createServer(async (request, response) => {
  const localAddress = request.socket.remoteAddress?.replace(/^::ffff:/, '');
  if (request.method === 'GET' && request.url === '/healthz' && localAddress === '127.0.0.1') {
    response.writeHead(204).end();
    return;
  }
  if (lanHost && (!isLanClient(request.socket.remoteAddress)
      || request.headers.host !== lanHost)) {
    return json(response, 403, { error: 'Zugriff nur aus dem Heimnetz.' });
  }
  const url = new URL(request.url, 'http://localhost');
  if (request.method === 'GET' && url.pathname === '/diagnostics') {
    try { return json(response, 200, { entries: await diagnostics.entries() }); }
    catch { return json(response, 503, { error: 'Das Diagnoseprotokoll konnte nicht geladen werden.' }); }
  }
  if (url.pathname === '/cube-backup') {
    try { await cubeBackup(request, response, url); }
    catch (error) { json(response, error.code === 'ENOENT' ? 404 : 409, { error: error.message }); }
    return;
  }
  if (url.pathname === '/room-order') {
    try { await roomOrder(request, response); }
    catch (error) {
      console.error('Raumreihenfolge', error.message);
      json(response, 503, { error: 'Die Raumreihenfolge konnte nicht geladen oder gespeichert werden.' });
    }
    return;
  }
  if (url.pathname === '/cube-names') {
    try {
      await cubeNames(request, response);
    } catch (error) {
      console.error('Cube-Namen', error.message);
      json(response, 503, { error: 'Cube-Namen konnten nicht gespeichert oder geladen werden.' });
    }
    return;
  }
  if (request.method === 'GET' && url.pathname === '/cube-hosts') return json(response, 200, { hosts: cubeHosts });
  if (request.method === 'GET' && url.pathname === '/live-status') {
    if (url.searchParams.get('start') === '1') void pollStatuses();
    return json(response, 200, liveStatus);
  }
  if (request.method === 'POST' && url.pathname === '/device-management') {
    await deviceManagement(request, response);
    return;
  }
  if (request.method === 'POST' && url.pathname === '/device-enrollment') {
    await deviceEnrollment(request, response);
    return;
  }
  if (request.method === 'POST' && url.pathname === '/cube-clock') {
    await cubeClock(request, response);
    return;
  }
  if (request.method === 'POST' && url.pathname === '/week-program') {
    await weekProgram(request, response);
    return;
  }
  if (request.method === 'POST' && url.pathname === '/device-configuration') {
    await deviceConfiguration(request, response);
    return;
  }
  if (request.method === 'POST' && ['/room-name', '/device-name'].includes(url.pathname)) {
    await updateMetadataName(request, response, url.pathname === '/room-name' ? 'room' : 'device');
    return;
  }
  if (request.method === 'POST' && url.pathname === '/room-temperature') {
    await roomTemperature(request, response);
    return;
  }
  const route = routes.get(url.pathname);
  if (request.method !== 'GET' || !route) {
    response.writeHead(request.method === 'GET' ? 404 : 405).end();
    return;
  }
  try {
    const [file, contentType, section] = route;
    let snapshot;
    let downloadName;
    if (!file) {
      const isBackup = url.pathname === '/backup';
      const selected = (isBackup || url.pathname === '/snapshot') ? url.searchParams.get('id') : null;
      if (selected !== null && !snapshotId.test(selected)) {
        response.writeHead(400).end();
        return;
      }
      const active = await activeId();
      if (isBackup || url.pathname === '/snapshot') {
        const history = await listSnapshots();
        if (selected !== null && !history.includes(selected)) {
          response.writeHead(404).end();
          return;
        }
        const id = selected ?? active;
        if (isBackup) {
          if (!id || !history.includes(id)) {
            response.writeHead(404).end();
            return;
          }
          snapshot = JSON.parse(await readFile(new URL(id + '/max-backup.json', snapshotRoot), 'utf8'));
          downloadName = 'max-backup-' + id + '.json';
        } else {
          snapshot = { ...await readSnapshot(id), history, active };
        }
      } else {
        snapshot = await readSnapshot(active);
      }
    }
    const body = file
      ? await readFile(new URL(file, import.meta.url))
      : JSON.stringify(section ? snapshot[section] : snapshot);
    response.writeHead(200, {
      'Content-Type': contentType + '; charset=utf-8',
      'Cache-Control': 'no-store',
      ...(downloadName && { "Content-Disposition": "attachment; filename=" + downloadName }),
    }).end(body);
  } catch (error) {
    console.error(request.url, error.code ?? error.message);
    response.writeHead(error.code === 'ENOENT' ? 404 : 503).end();
  }
}).listen(port, host, () => {
  console.log('MAX! Manager: http://' + host + ':' + port);
});






























