import { readFileSync, writeFileSync } from 'node:fs';

const read = filename => JSON.parse(readFileSync(new URL(filename, import.meta.url), 'utf8'));
const inventory = read('max-inventory.json');
const schedules = read('max-schedules.json');
if (!inventory.captured_at || inventory.captured_at !== schedules.captured_at) {
  throw new Error('Inventar und Wochenprogramme stammen aus unterschiedlichen Sicherungen.');
}
writeFileSync(new URL('dashboard-data.js', import.meta.url),
  'globalThis.maxDashboardData = ' + JSON.stringify([inventory, schedules]) + ';\n');
