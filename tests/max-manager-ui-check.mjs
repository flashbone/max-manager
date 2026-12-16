import assert from 'node:assert/strict';
import { until, withChrome } from './chrome-session.mjs';

const origin = new URL(process.argv[2]).origin;
const executable = process.argv[3] ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
try {
  await withChrome(origin+'/', executable, async browser => {
    const { run, request, posts } = browser;
    const cards="document.querySelectorAll('#devices .room-card')";
    const card="document.querySelector('#devices .room-card')";
    const change=(selector,value)=>run(`(()=>{const n=document.querySelector(${JSON.stringify(selector)});n.value=${JSON.stringify(value)};n.dispatchEvent(new Event('change'));})()`);
    const {hosts}=await (await fetch(origin+'/cube-hosts')).json();
    await until(()=>run(`document.querySelector('#cube')?.options.length===${hosts.length}`),'Cube-Auswahl fehlt');
    assert.deepEqual(await run("Array.from(document.querySelector('#cube').options, option => option.value)"),hosts);
    for (const host of hosts) {
      await change('#cube',host);
      await until(()=>run(cards+'.length > 0'),'Räume für '+host+' fehlen',38_000);
    }
    await change('#cube',hosts[0]);
    assert.equal(await run(card+".querySelector('.device-disclosure').open"),false);
    assert.ok(await run(card+".querySelector('.battery-status').textContent.length > 0"));
    for(const style of ['compact','monitor','focus']){
      await change('#room-design',style);
      assert.equal(await run("document.querySelector('#devices').dataset.roomDesign"),style);
    }
    const colors=new Set();
    for(const scheme of ['sage','blue','sand','lavender','graphite']){
      await change('#room-color',scheme);
      colors.add(await run('getComputedStyle(document.documentElement).backgroundColor'));
    }
    assert.equal(colors.size,5);
    await run(card+".querySelector('.room-section-group').open=true");
    await run(card+".querySelector('.device-disclosure').open=true");
    assert.ok(await run(card+".querySelector('.room-devices article:first-child .primary-device')!==null"));
    assert.ok(await run(card+".textContent.includes('Wochenprogramm')"));
    assert.ok(await run(card+".textContent.includes('Gerätekonfiguration')"));
    await run(card+".querySelector('.option-info').click()");
    assert.equal(await run(card+".querySelector('.option-info').getAttribute('aria-expanded')"),'true');
    for (const control of ['metric-soll','metric-mode']) {
      await run(card+`.querySelector('button.${control}').click()`);
      assert.equal(await run(card+`.querySelector('button.${control}').getAttribute('aria-expanded')`),'true');
    }
    await change('#room',await run("document.querySelector('#room option:nth-child(2)').value"));
    await until(()=>run(cards+'.length === 1'),'Einzelraumfilter fehlt');
    await change('#cube',hosts.at(-1));
    await until(()=>run(cards+'.length > 0'),'Räume der letzten Cube-Auswahl fehlen');
    const status=()=>run("document.querySelector('#live-note').textContent");
    const initial=await status();
    assert.match(initial,/30 Sekunden/);
    await until(async()=>{const text=await status();return text&&text!==initial&&text.includes('30 Sekunden');},'Keine neue automatische Live-Abfrage',40_000);
    console.log('PASS Live-Ansicht, Cube-Auswahl, Filter, periodische Statusabfrage, Designs, Farben, Batteriestatus, Geräteansicht, Hauptgerät, Geräteinfo und Sollwert-/Modusdialoge');
    for(const [tab,name] of [['backup','Backup & Restore'],['setup','Ersteinrichtung']]){
      await request('Page.navigate',{url:origin+'/?tab='+tab});
      await until(()=>run(`location.search===${JSON.stringify('?tab='+tab)}&&document.querySelector('nav [aria-current=page]')?.textContent===${JSON.stringify(name)}`),'Tab '+name+' fehlt');
      assert.equal(await run('document.documentElement.dataset.colorTheme'),'graphite');
      const selector=tab==='backup'?'#cube-backups > article':'#cube-setup > article:first-child form > label:first-child select option';
      await until(()=>run(`document.querySelectorAll(${JSON.stringify(selector)}).length===${hosts.length}`),'Cube-Liste in '+name+' fehlt');
    }
    assert.deepEqual(posts,[]);
    console.log('PASS Backup & Restore, Ersteinrichtung und gespeicherte Palette; keine schreibenden HTTP-Aufrufe');
  });
}catch(error){
  console.error(error);
  process.exitCode=1;
}
