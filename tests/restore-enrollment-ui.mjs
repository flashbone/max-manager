import assert from 'node:assert/strict';
import { until, withChrome } from './chrome-session.mjs';

export async function checkRestoreEnrollment({ origin, executable, cube, backupId, devices, releaseRadio }) {
  const url = new URL('/?tab=backup', origin).href;
  await withChrome(url, executable, async ({ run, posts }) => {
    const click = label => until(() => run(`(() => {
      const button = [...document.querySelectorAll('button')]
        .find(item => item.textContent.trim() === ${JSON.stringify(label)});
      if (!button || button.disabled) return false;
      button.click();
      return true;
    })()`), 'Schaltfläche fehlt oder ist gesperrt: ' + label);
    const waitForRoom = (name, status) => until(() => run(`[...document.querySelectorAll('#cube-setup section li')]
      .some(item => item.textContent.startsWith(${JSON.stringify(name + ' · ')})
        && item.textContent.includes(${JSON.stringify(status)}))`), name + ' zeigt nicht den Status „' + status + '“.');

    await until(() => run(`(() => {
      const picker = document.querySelector('#cube-backups .backup-actions select');
      const id = ${JSON.stringify(backupId)};
      if (!picker || picker.disabled || ![...picker.options].some(option => option.value === id)) return false;
      picker.value = id;
      picker.dispatchEvent(new Event('change'));
      return true;
    })()`), 'Sicherung fehlt in der Auswahl');
    await click('Wiederherstellung prüfen');
    await until(() => run(`(() => {
      const params = new URLSearchParams(location.search);
      return params.get('tab') === 'setup'
        && params.get('cube') === ${JSON.stringify(cube)}
        && params.get('enrollmentBackup') === ${JSON.stringify(backupId)}
        && [...document.querySelectorAll('h3')].some(item => item.textContent === 'Wochenplan-Rücksicherung pro Raum');
    })()`), 'Weiterleitung zur Ersteinrichtung mit gewählter Sicherung fehlt');

    for (const { address, room, status } of devices) {
      await click('Anlernen starten');
      await until(() => run(`document.querySelector('#cube-setup article:nth-child(2) form select')?.value
        === ${JSON.stringify(address)}`), 'Erkanntes Gerät wurde nicht ausgewählt');
      await click('Gerät dem Raum zuordnen');
      await until(() => run(`document.querySelector('#cube-setup article:nth-child(2) > p[role="status"]')
        ?.textContent.includes(${JSON.stringify('Zuordnung zu „' + room + '“ vom Cube bestätigt')})`),
      'Bestätigung der Raumzuordnung für ' + room + ' fehlt');
      await waitForRoom(room, status);
    }

    await releaseRadio();
    for (const room of ['Flur', 'Büro']) await waitForRoom(room, 'Bestätigt · 1 von 1 Tagen bestätigt');
    const [preview, ...enrollments] = posts.map(path => new URL(path).pathname);
    assert.equal(preview, '/cube-backup');
    assert.ok(enrollments.length >= devices.length * 2 && enrollments.every(path => path === '/device-enrollment'));
  });
}
