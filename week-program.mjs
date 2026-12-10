export const days = ['Samstag', 'Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag'];
const slotsPerDay = 13;
const minutesPerDay = 1440;

function clock(minutes) {
  return [Math.floor(minutes / 60), minutes % 60]
    .map(value => String(value).padStart(2, '0')).join(':');
}

export function decodeWeek(data, device) {
  // The captured wall thermostat format has 4 temperature bytes before
  // the profile and 3 bytes after it. Radiator thermostats start at byte 29.
  const offset = device.typeId === 3 ? 22 : 29;
  const trailingBytes = device.typeId === 3 ? 3 : 0;
  if (!data || data.length !== offset + days.length * slotsPerDay * 2 + trailingBytes
      || data[0] !== data.length - 1 || data[4] !== device.typeId
      || data.subarray(1, 4).toString('hex').toUpperCase() !== device.address
      || data.subarray(8, 18).toString('ascii') !== device.serial) {
    throw new Error('Fehlender oder unerwarteter Konfigurationsdatensatz');
  }
  return Object.fromEntries(days.map((day, dayIndex) => {
    const periods = [];
    let start = 0;
    for (let slot = 0; slot < slotsPerDay; slot++) {
      const word = data.readUInt16BE(offset + (dayIndex * slotsPerDay + slot) * 2);
      const end = (word & 0x1ff) * 5;
      const temperatureC = (word >> 9) / 2;
      if (end <= start || end > minutesPerDay || temperatureC < 4.5 || temperatureC > 30.5) {
        throw new Error(day + ': ungültiges Zeitfenster bei ' + clock(start));
      }
      periods.push({ from: clock(start), until: clock(end), temperatureC });
      if (end === minutesPerDay) return [day, periods];
      start = end;
    }
    throw new Error(day + ': kein Tagesende um 24:00');
  }));
}


