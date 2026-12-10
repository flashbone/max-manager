export function decodeStatus(lines) {
  const records = new Map();
  for (const line of lines.filter(line => line.startsWith('L:'))) {
    const data = Buffer.from(line.slice(2), 'base64');
    for (let offset = 0; offset < data.length;) {
      const end = offset + data[offset] + 1;
      if (end > data.length || end - offset < 7) {
        throw new Error('Ungültiger Statusdatensatz bei Byte ' + offset);
      }
      const record = data.subarray(offset, end);
      records.set(record.subarray(1, 4).toString('hex').toUpperCase(), record);
      offset = end;
    }
  }
  return records;
}

export function deviceStatus(record, typeId) {
  if (!record) return null;
  const status = { batteryLow: (record[5] & 0x10) ? Boolean(record[6] & 0x80) : null };
  if (record[5] & 0x08) status.deviceError = true;
  if (typeId === 4) {
    const contact = record[6] & 3;
    if (record[6] & 0x40) status.linkError = true;
    return { ...status, windowOpen: !(record[5] & 0x10) ? null
      : contact === 0 ? false : contact === 2 ? true : null };
  }
  if (![1, 2, 3].includes(typeId) || record.length < 9) return status;

  const target = (record[8] & 0x7f) / 2;
  status.mode = ['auto', 'manual', 'vacation', 'boost'][record[6] & 3];
  status.targetTemperatureC = target >= 4.5 && target <= 30.5 ? target : null;
  if (typeId === 3 && record.length >= 13) {
    if ((record[5] & 0x10) && [0, 4].includes(record[7])) {
      status.displayTemperature = record[7] === 4 ? 'actual' : 'target';
    }
    status.actualTemperatureC = (((record[8] & 0x80) << 1) + record[12]) / 10;
  }
  if (typeId !== 3) {
    if (record[7] <= 100) status.valvePercent = record[7];
    // In vacation mode these bytes carry the end date, not the measured temperature.
    if ((record[5] & 0x10) && record.length >= 12 && status.mode !== 'vacation' && record[9] <= 1) {
      const measured = record.readUInt16BE(9);
      if (measured > 0) status.actualTemperatureC = measured / 10;
    }
  }
  return status;
}
