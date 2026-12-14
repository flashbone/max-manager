import { appendFile, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';

const calendar = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin', dateStyle: 'short' });
const filename = /^diagnostics-(\d{4}-\d{2}-\d{2})\.jsonl$/;

export function createDiagnostics(directory, { now = () => new Date(), maxBytes = 128 * 1024 } = {}) {
  let queue = Promise.resolve();
  let failed = false;
  const recent = new Map();
  const file = name => new URL(name, directory);

  async function recentFiles(at) {
    const today = calendar.format(at);
    const previous = new Date(today + 'T12:00:00Z');
    previous.setUTCDate(previous.getUTCDate() - 1);
    const keep = [today, calendar.format(previous)];
    const names = [];
    for (const name of await readdir(directory)) {
      const match = filename.exec(name);
      if (!match) continue;
      if (keep.includes(match[1])) names.push(name);
      else await unlink(file(name)).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
    return names.sort();
  }

  async function contents(name) {
    try { return await readFile(file(name), 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return ''; throw error; }
  }

  function enqueue(action) {
    const result = queue.then(action);
    queue = result.then(() => { failed = false; }, error => {
      if (!failed) console.error('Diagnoseprotokoll', error.code ?? error.message);
      failed = true;
    });
    return result;
  }

  function record(cube, event, message, previousAt) {
    const at = now();
    const line = JSON.stringify({ at: at.toISOString(), cube, event, message: message.slice(0, 400), previousAt }) + '\n';
    const size = Buffer.byteLength(line);
    if (size > maxBytes) return;
    void enqueue(async () => {
      await recentFiles(at);
      const name = 'diagnostics-' + calendar.format(at) + '.jsonl';
      const existing = await contents(name);
      if (Buffer.byteLength(existing) + size <= maxBytes) {
        await appendFile(file(name), line, { mode: 0o600 });
        return;
      }
      const bytes = Buffer.from(existing);
      const start = bytes.indexOf(10, Math.max(0, bytes.length + size - maxBytes - 1)) + 1;
      const tail = start ? bytes.subarray(start) : Buffer.alloc(0);
      await writeFile(file('.diagnostics.tmp'), Buffer.concat([tail, Buffer.from(line)]), { mode: 0o600 });
      await rename(file('.diagnostics.tmp'), file(name));
    });
  }

  function observe(cube, event, message) {
    const at = now();
    const prior = recent.get(cube);
    const changed = !prior || prior.event !== event || prior.message !== message;
    if (changed || at - prior.loggedAt >= 15 * 60_000 || calendar.format(at) !== calendar.format(prior.loggedAt)) {
      record(cube, event, message, changed ? prior?.lastAt.toISOString() : undefined);
      recent.set(cube, { event, message, loggedAt: at, lastAt: at });
    } else {
      prior.lastAt = at;
    }
  }

  function entries() {
    return enqueue(async () => {
      const files = await recentFiles(now());
      const records = [];
      for (const name of files) {
        for (const line of (await contents(name)).split('\n').filter(Boolean)) records.push(JSON.parse(line));
      }
      return records.reverse();
    });
  }

  return { record, observe, entries, prune: () => enqueue(() => recentFiles(now())) };
}
