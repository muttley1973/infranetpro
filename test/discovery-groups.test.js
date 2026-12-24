'use strict';
// ============================================================
// RISULTATI DI «SCOPRI»: due gruppi per certezza, una riga per apparato, il perche' della certezza in una scheda di pillole.
//  · «Sicuri» (certezza alta) e «Da controllare» (media o bassa), ognuno con la sua testata.
//  · La scelta di DOVE va l'apparato (rack o planimetria) resta su ogni riga: tendina del tipo + icona di destinazione.
//  · In riga solo cio' che chiede attenzione; fonte, modello, evidenze e confronto col progetto stanno nella scheda che si apre dalla certezza.
// Reso testato via la DOM-stub harness leggendo l'innerHTML di #disc-tbody (come discovery-preselect.test.js).
// ============================================================
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { loadApp, run } = require('../tools/smoke-dom-stub.js');

const ROOT = path.join(__dirname, '..');
let APP;
test('load app (disc-groups)', () => { APP = loadApp(ROOT); assert.ok(APP.ctx); });

function render() {
  const out = run(APP.ctx, `(() => {
    state = _buildDefaultState(); if(typeof _migrateState==='function') _migrateState(state);
    window._discTypeMap = {}; window._discSelMap = {};
    window._discResults = [
      { ip:'192.168.1.1',  alive:true, mac:'D4:1A:D1:82:11:20', vendor:'Zyxel', snmpReachable:true, confidence:{score:100,level:'high'} },
      { ip:'192.168.1.90', alive:true, mac:'00:50:79:66:68:23', vendor:'Famatech', confidence:{score:55,level:'mid'},
        evidences:[{type:'mac',note:'MAC presente in ARP'},{type:'vendor',note:'Vendor da MAC/OUI'}] },
      { ip:'192.168.1.85', alive:true, confidence:{score:10,level:'low'} },
    ];
    _discRenderTable();
    const html = document.getElementById('disc-tbody').innerHTML || '';
    const chunks = html.split(/<tr /).slice(1);
    return JSON.stringify(chunks.map(c => ({
      kind: /^class="disc-grp-row"/.test(c) ? 'group' : 'row',
      grp: (c.match(/data-grp="(ok|check)"/) || [])[1] || '',
      ip: (c.match(/class="disc-ip">([^<]*)</) || [])[1] || '',
      select: /<select class="disc-type"/.test(c),
      dest: /class="disc-dest"/.test(c),
      confButton: /<button type="button" class="disc-cf" data-act="disc-pop"/.test(c),
      pop: (c.match(/<span class="disc-pop-src" hidden>([\\s\\S]*?)<\\/span><\\/td>/) || [])[1] || '',
      recBadgeInRow: /disc-badge rec-/.test(c),
      title: (c.match(/disc-grp-xp[^>]*>[\\s\\S]*?<b>([^<]*)</) || [])[1] || '',
      expandable: /disc-det-row|disc-xp/.test(c),
    })));
  })()`);
  return JSON.parse(out);
}

test('due gruppi: i sicuri per primi, poi quelli da controllare; ogni gruppo ha la sua testata', () => {
  const rows = render();
  const groups = rows.filter((r) => r.kind === 'group').map((r) => r.title);
  assert.deepEqual(groups, ['Sicuri', 'Da controllare']);
  const order = rows.filter((r) => r.kind === 'row').map((r) => [r.ip, r.grp]);
  assert.deepEqual(order, [['192.168.1.1', 'ok'], ['192.168.1.90', 'check'], ['192.168.1.85', 'check']], 'certezza alta nei sicuri; il resto da controllare, nell\'ordine di prima');
});

test('una riga e basta: niente riga di dettaglio e niente freccia', () => {
  const rows = render();
  assert.ok(rows.every((r) => !r.expandable), 'ne\' righe di dettaglio ne\' frecce: il perche\' sta nella scheda');
  assert.equal(rows.filter((r) => r.kind === 'row').length, 3);
});

test('la certezza e\' un bottone che apre la scheda di pillole: fonte, cosa ha visto, nel progetto', () => {
  const rows = render().filter((r) => r.kind === 'row');
  assert.ok(rows.every((r) => r.confButton), 'ogni riga ha il bottone sulla certezza (tocco e mouse)');
  const mid = rows.find((r) => r.ip === '192.168.1.90').pop;
  assert.match(mid, /Media · 55%/, 'il titolo dice il livello e il voto');
  assert.match(mid, /Da dove viene/); assert.match(mid, /Cosa ha visto/); assert.match(mid, /Nel progetto/);
  assert.match(mid, /<span class="disc-pill"><i class="fas fa-ethernet"[^>]*><\/i> MAC presente in ARP<\/span>/, 'ogni evidenza e\' una pillola con la sua icona');
  assert.match(mid, /<span class="disc-pill"><i class="fas fa-industry"[^>]*><\/i> Vendor da MAC\/OUI<\/span>/);
  assert.match(mid, /disc-badge rec-/, 'il confronto col progetto sta nella scheda');
});

test('dove va l\'apparato si sceglie ancora su ogni riga: tendina del tipo e icona di destinazione', () => {
  const rows = render().filter((r) => r.kind === 'row');
  assert.ok(rows.length === 3 && rows.every((r) => r.select && r.dest), 'tipo e destinazione (rack o planimetria) su tutte le righe');
});

test('il confronto col progetto (nuovo, gia\' presente…) sta sempre in riga, come icona', () => {
  const rows = render().filter((r) => r.kind === 'row');
  assert.ok(rows.every((r) => r.recBadgeInRow), 'il segno del confronto e\' su ogni riga, e non solo nella scheda');
});

test('il sorgente: i gruppi nascono da conf.cls, le righe nascoste restano nel DOM, la scheda e\' una e fissa', () => {
  const fs = require('fs');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'app-discovery.js'), 'utf8');
  assert.match(src, /const grp = conf\.cls === 'high' \? 'ok' : 'check';/);
  assert.match(src, /function _discGroupToggleOpen\(grp\)\{[\s\S]*?tr\.hidden = off/, 'chiudere un gruppo nasconde le righe, non le toglie');
  assert.match(src, /function _discSyncChecks\(\)/, 'caselle di riga, gruppo e «tutti» derivate da una funzione sola');
  assert.match(src, /document\.addEventListener\('keydown', \(e\) => \{ if\(e\.key === 'Escape' && _discPopBtn\)/, 'Esc chiude la scheda prima di chiudere il dialogo');
  const html = fs.readFileSync(path.join(ROOT, 'netmapper.html'), 'utf8');
  assert.match(html, /<div id="disc-pop" class="disc-pop" role="group"[^>]*hidden><\/div>/);
});
