const weekdays = ['Samstag', 'Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag'];

export function decodeConfigurations(lines) {
  return new Map(lines.filter(line => line.startsWith('C:')).map(line => {
    const [address, encoded] = line.slice(2).split(',');
    return [address.toUpperCase(), Buffer.from(encoded, 'base64')];
  }));
}

export function thermostatConfiguration(data, device) {
  if (![1, 2, 3].includes(device.typeId) || !data) return null;
  const radiator = device.typeId !== 3;
  if (data.length < (radiator ? 29 : 22) || data[0] !== data.length - 1
      || data[4] !== device.typeId || data.subarray(1, 4).toString('hex').toUpperCase() !== device.address
      || data.subarray(8, 18).toString('ascii') !== device.serial) {
    throw new Error('Ungültige Thermostatkonfiguration für ' + device.address);
  }

  const configuration = {
    comfortC: data[18] / 2,
    ecoC: data[19] / 2,
    maxSetpointC: data[20] / 2,
    minSetpointC: data[21] / 2,
  };
  if (radiator) {
    Object.assign(configuration, {
      temperatureOffsetC: (data[22] - 7) / 2,
      windowOpenC: data[23] / 2,
      windowOpenMinutes: data[24] * 5,
      boostMinutes: data[25] >> 5 === 7 ? 60 : (data[25] >> 5) * 5,
      boostValvePercent: (data[25] & 31) * 5,
      descalingDay: weekdays[data[26] >> 5] ?? null,
      descalingHour: data[26] & 31,
      maxValvePercent: Math.round(data[27] * 100 / 255),
      valveOffsetPercent: Math.round(data[28] * 100 / 255),
    });
  }
  return configuration;
}
