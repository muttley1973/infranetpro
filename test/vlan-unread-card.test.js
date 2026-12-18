'use strict';
// ============================================================
// Le VLAN di cui lo switch non ha dato la tabella MAC si DICONO nella scheda dello switch.
//
// «Non letto» non è «vuoto»: senza questa riga, chi guarda la Verifica crede che in quelle VLAN non ci sia nessuno.
// La riga compare solo se la lettura ha lasciato VLAN senza risposta (`fdbVlansUnread`), scrive gli intervalli
// («20-22,30»), è nella lingua dell'interfaccia e NON nomina nessun costruttore: il giro per VLAN vale per ogni
// switch che tiene una tabella per VLAN (paletto vendor-neutral).
// Si prova sul pannello disegnato davvero, nello stub, nelle due lingue.
// ============================================================
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { loadApp, run } = require('../tools/smoke-dom-stub.js');

const ROOT = path.join(__dirname, '..');
let APP;
test('load app (vlan-unread-card)', () => { APP = loadApp(ROOT); assert.ok(APP.ctx); });

function pannello(lang, unread) {
  const out = run(APP.ctx, `(() => {
    try {
      setLang(${JSON.stringify(lang)});
      state = _buildDefaultState(); if(typeof _migrateState==='function') _migrateState(state);
      state.nodes.push({ id:'sw1', type:'switch', name:'SW1', rackId:state.currentRack, rackU:1, sizeU:1, ports:4, ip:'10.0.0.1',
        snmpStatus:'ok', ${unread ? 'fdbVlansUnread:' + JSON.stringify(unread) + ',' : ''}
        integration:{ driver:'snmp-v2c', host:'10.0.0.1' } });
      if(typeof _invalidateIdx==='function') _invalidateIdx();
      _propsExplicit = true; selType='node'; selId='sw1'; renderProps();
      const html = document.getElementById('props-panel').innerHTML || '';
      setLang('it');
      return JSON.stringify({ ok:true, html });
    } catch(e){ try{ setLang('it'); }catch(_){} return JSON.stringify({ ok:false, err:String(e&&e.stack||e) }); }
  })()`);
  const r = JSON.parse(out);
  assert.ok(r.ok, 'il pannello lancia: ' + r.err);
  return r.html;
}
const carta = (html) => (html.match(/<div class="vlan-unread-card"[\s\S]*?<\/div>/) || [''])[0];

test('senza VLAN non lette la riga non c\'è', () => {
  assert.equal(carta(pannello('it', null)), '');
  assert.equal(carta(pannello('it', [])), '');
});

test('con VLAN non lette la riga le dice a intervalli, in italiano', () => {
  const c = carta(pannello('it', [20, 21, 22, 30]));
  assert.ok(c, 'la riga manca');
  assert.match(c, /VLAN 20-22,30/);
  assert.match(c, /non ha risposto/);
});

test('e in inglese', () => {
  const c = carta(pannello('en', [20, 30]));
  assert.match(c, /VLAN 20,30/);
  assert.match(c, /did not answer/);
});

test('né la riga né il suggerimento nominano un costruttore', () => {
  const html = pannello('it', [20]);
  const c = carta(html) + (html.match(/data-tip="[^"]*Alcuni switch[^"]*"/) || [''])[0];
  assert.ok(c.length > 50);
  assert.doesNotMatch(c, /cisco|juniper|aruba|huawei|extreme|mikrotik|zyxel|arista|hp/i);
  const en = pannello('en', [20]);
  assert.doesNotMatch(carta(en) + (en.match(/data-tip="[^"]*Some switches[^"]*"/) || [''])[0], /cisco|juniper|aruba|huawei|extreme|mikrotik|zyxel|arista|hp/i);
});
