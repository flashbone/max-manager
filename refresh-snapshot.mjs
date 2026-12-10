import { createConnection } from 'node:net';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readCubeHosts } from './cube-hosts.mjs';
import { isIPv4 } from 'node:net';
const timeoutMs = 8000;
const maxBytes = 1_000_000;

function captureCube(host) {
  return new Promise((resolveCapture, reject) => {
    const socket = createConnection({ host, port: 62910 });
    const timeout = setTimeout(() => finish(new Error(host + ': Zeitlimit beim Auslesen')), timeoutMs);
    const lines = [];
    let pending = '';
    let bytes = 0;

    function finish(error) {
      clearTimeout(timeout);
      socket.destroy();
      if (error) reject(error);
      else resolveCapture({ lines, error: null });
    }

    socket.setEncoding('ascii');
    socket.on('error', finish);
    socket.on('end', () => finish(new Error(host + ': Verbindung endete vor dem L-Datensatz')));
    socket.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > maxBytes) {
        finish(new Error(host + ': Antwort zu groß'));
        return;
      }
      pending += chunk;
      const complete = pending.split('\n');
      pending = complete.pop();
      for (const raw of complete) {
        const line = raw.replace(/\r$/, '');
        if (!line) continue;
        lines.push(line);
        if (line.startsWith('L:')) {
          finish();
          return;
        }
      }
    });
  });
}

function validateCapture(snapshot) {
  if (!Number.isFinite(Date.parse(snapshot.captured_at))) throw new Error('Zeitpunkt der Sicherung fehlt');
  const hosts = Object.keys(snapshot.cubes ?? {});
  if (!hosts.length || !hosts.every(isIPv4)) throw new Error('Die Sicherung enthält keine gültigen Cube-Adressen.');
  for (const host of hosts) {
    const cube = snapshot.cubes[host];
    if (!cube || cube.error || !['H:', 'M:', 'C:', 'L:']
      .every(prefix => cube.lines?.some(line => line.startsWith(prefix) && line.length > 2))) {
      throw new Error(host + ': unvollständige Sicherung');
    }
  }
}

function decode(script, args) {
  return execFileSync(process.execPath, [fileURLToPath(new URL(script, import.meta.url)), ...args], {
    encoding: 'utf8',
    maxBuffer: 8_000_000,
  });
}

async function main() {
  const args = process.argv.slice(2);
  const activate = args.at(-1) === '--activate';
  if (activate) args.pop();
  const [mode, first, second, ...extra] = args;
  if (extra.length || (mode === '--from-file' ? !first || !second : mode !== '--capture' || !first || second)) {
    throw new Error('Aufruf: node refresh-snapshot.mjs --from-file <Sicherung> <Zielordner> oder --capture <Zielordner>, jeweils optional mit --activate');
  }

  const root = resolve(mode === '--from-file' ? second : first);
  let snapshot;
  if (mode === '--from-file') {
    snapshot = JSON.parse(await readFile(resolve(first), 'utf8'));
  } else {
    const cubes = {};
    for (const host of readCubeHosts()) cubes[host] = await captureCube(host);
    snapshot = { captured_at: new Date().toISOString(), cubes };
  }
  validateCapture(snapshot);

  await mkdir(root, { recursive: true, mode: 0o700 });
  const temp = await mkdtemp(join(root, '.pending-'));
  try {
    const raw = join(temp, 'max-backup.json');
    const inventory = join(temp, 'max-inventory.json');
    const schedules = join(temp, 'max-schedules.json');
    await writeFile(raw, JSON.stringify(snapshot, null, 2) + '\n', { mode: 0o600 });
    const inventoryJson = decode('decode-inventory.mjs', [raw]);
    const parsed = JSON.parse(inventoryJson);
    for (const [host, cube] of Object.entries(parsed.cubes)) {
      if (!cube.info || !cube.devices.every(device => device.hasConfiguration)) {
        throw new Error(host + ': Gerätekonfiguration unvollständig');
      }
    }
    await writeFile(inventory, inventoryJson, { mode: 0o600 });
    await writeFile(schedules, decode('decode-schedules.mjs', [raw, inventory]), { mode: 0o600 });

    // Rename within the same directory so readers only see complete exports.
    const folder = new Date(snapshot.captured_at).toISOString().replaceAll(':', '-');
    const destination = join(root, folder);
    await rename(temp, destination);
    if (activate) decode('activate-snapshot.mjs', [root, folder]);
    console.log(destination);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});


