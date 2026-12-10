import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';

const [root, id, ...extra] = process.argv.slice(2);
if (!root || !id || extra.length || !/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z$/.test(id)) {
  throw new Error('Aufruf: node activate-snapshot.mjs <Sicherungsordner> <Sicherungs-ID>');
}

const directory = resolve(root);
const [inventory, schedules] = await Promise.all(
  ['max-inventory.json', 'max-schedules.json'].map(async filename =>
    JSON.parse(await readFile(join(directory, id, filename), 'utf8'))),
);
if (!inventory.captured_at || inventory.captured_at !== schedules.captured_at
    || new Date(inventory.captured_at).toISOString().replaceAll(':', '-') !== id) {
  throw new Error('Sicherungs-ID und Exporte stimmen nicht überein');
}
const pending = join(directory, '.active-' + randomUUID());
try {
  await writeFile(pending, id + '\n', { flag: 'wx', mode: 0o600 });
  await rename(pending, join(directory, 'active'));
} finally {
  await unlink(pending).catch(error => { if (error.code !== 'ENOENT') throw error; });
}
console.log('Aktive Sicherung: ' + id);

