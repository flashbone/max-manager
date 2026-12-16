import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export async function until(check, label, timeout = 16_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = await check();
    if (result) return result;
    await delay(200);
  }
  throw new Error(label);
}

export async function withChrome(url, executable, check) {
  const profile = await mkdtemp(join(tmpdir(), 'max-manager-ui-'));
  const browser = spawn(executable, ['--headless', '--disable-gpu', '--no-first-run', '--disable-background-networking',
    '--remote-debugging-port=0', '--user-data-dir='+profile, url], { windowsHide:true, stdio:['ignore','ignore','pipe'] });
  let startupError;
  let browserOutput = '';
  browser.stderr.on('data', chunk => { browserOutput = (browserOutput + chunk).slice(-2000); });
  browser.on('error', error => { startupError = error; });
  let socket;
  try {
    const tab = await until(async () => {
      if (startupError) throw startupError;
      if (browser.exitCode !== null) throw new Error(browserOutput || 'Chrome wurde vorzeitig beendet.');
      try {
        const [port] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/);
        const response = await fetch('http://127.0.0.1:' + port + '/json/list');
        return (await response.json()).find(tab => tab.type === 'page' && tab.url === url);
      } catch {
        return null;
      }
    }, 'Browser konnte nicht geöffnet werden');
    socket = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.onerror = reject;
    });
    let next = 0;
    const pending = new Map();
    const posts = [];
    socket.onmessage = event => {
      const message = JSON.parse(event.data);
      pending.get(message.id)?.(message);
      if (message.method === 'Network.requestWillBeSent' && message.params.request.method === 'POST') {
        posts.push(message.params.request.url);
      }
    };
    const request = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++next;
      pending.set(id, message => {
        pending.delete(id);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
      });
      socket.send(JSON.stringify({ id, method, params }));
    });
    const run = async expression => {
      const response = await request('Runtime.evaluate', { expression, returnByValue: true });
      if (response.exceptionDetails) {
        throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
      }
      return response.result?.value;
    };
    await request('Network.enable');
    await check({ run, request, posts });
  } finally {
    socket?.close();
    browser.kill();
    await delay(300);
    await rm(profile, { recursive: true, force: true }).catch(() => {});
  }
}
