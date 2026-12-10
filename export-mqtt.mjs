import { readFileSync } from 'node:fs';

const [input = 'max-inventory.json', ...extra] = process.argv.slice(2);
if (extra.length) throw new Error('Aufruf: node export-mqtt.mjs [max-inventory.json]');
const { captured_at, cubes } = JSON.parse(readFileSync(input, 'utf8'));
if (!Number.isFinite(Date.parse(captured_at)) || !cubes) throw new Error('Ungültiges Inventar');

const messages = [];
function entity(namespace, component, key, state, details, device) {
  if (state == null) return;
  const id = namespace + '_' + key;
  const stateTopic = 'max_manager/snapshot/' + namespace + '/' + key;
  messages.push({
    topic: 'homeassistant/' + component + '/' + id + '/config',
    retain: true,
    payload: JSON.stringify({
      ...details,
      unique_id: 'max_manager_' + id,
      state_topic: stateTopic,
      json_attributes_topic: stateTopic + '/attributes',
      device,
    }),
  }, {
    topic: stateTopic, retain: true, payload: String(state),
  }, {
    topic: stateTopic + '/attributes', retain: true, payload: JSON.stringify({ captured_at }),
  });
}

for (const cube of Object.values(cubes)) {
  if (!/^[0-9a-f]{6}$/i.test(cube.info?.address)) throw new Error('Cube-Funkadresse fehlt');
  for (const item of cube.devices) {
    const status = item.status;
    if (!status) continue;
    if (!/^[0-9a-f]{6}$/i.test(item.address)) throw new Error('Geräte-Funkadresse fehlt');
    const namespace = (cube.info.address + '_' + item.address).toLowerCase();
    const device = {
      identifiers: ['max_manager_' + namespace],
      name: (item.name || item.type) + ' (MAX! Sicherung)',
      manufacturer: 'eQ-3',
      model: item.type,
    };
    const add = (component, key, state, details) =>
      entity(namespace, component, key, state, details, device);
    add('sensor', 'target', status.targetTemperatureC,
      { name: 'Solltemperatur', device_class: 'temperature', unit_of_measurement: '°C' });
    add('sensor', 'actual', status.actualTemperatureC,
      { name: 'Isttemperatur', device_class: 'temperature', unit_of_measurement: '°C' });
    add('sensor', 'valve', status.valvePercent, { name: 'Ventilöffnung', unit_of_measurement: '%' });
    add('sensor', 'mode', status.mode, { name: 'Betriebsmodus' });
    add('binary_sensor', 'window', status.windowOpen == null ? null : status.windowOpen ? 'ON' : 'OFF',
      { name: 'Fenster', device_class: 'window' });
    add('binary_sensor', 'battery', status.batteryLow == null ? null : status.batteryLow ? 'ON' : 'OFF',
      { name: 'Batterie schwach', device_class: 'battery' });
  }
}
console.log(JSON.stringify({ captured_at, messages }, null, 2));
