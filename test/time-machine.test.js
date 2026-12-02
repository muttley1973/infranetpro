'use strict';
// ============================================================
// TIME MACHINE — la logica pura della barra del tempo (lib/time-machine.js)
// ============================================================
// Le prove non dipendono dal fuso della macchina che le lancia: le tacche si controllano con i metodi LOCALI di Date
// (getHours, getDay…), e i timbri del server («YYYY-MM-DD HH:MM:SS», UTC) con Date.UTC.
const { test } = require('node:test');
const assert = require('node:assert');
const T = require('../lib/time-machine.js');

const DAY = 86400e3, HOUR = 3600e3;

test('tmParseAt: il timbro del server è UTC, non ora locale', () => {
  assert.equal(T.tmParseAt('2026-10-28 16:49:51'), Date.UTC(2026, 9, 28, 16, 49, 51));
  assert.equal(T.tmParseAt('2026-10-28T16:49:51Z'), Date.UTC(2026, 9, 28, 16, 49, 51));
  assert.equal(T.tmParseAt('2026-10-28T16:49:51.250Z'), Date.UTC(2026, 9, 28, 16, 49, 51, 250));
  assert.equal(T.tmParseAt('2026-10-28 16:49'), Date.UTC(2026, 9, 28, 16, 49, 0), 'senza secondi');
  assert.equal(T.tmParseAt(1234), 1234, 'un numero resta com\'è');
  for (const bad of ['', null, undefined, 'ieri', NaN, '2026-13-45 99:99:99']) assert.ok(Number.isNaN(T.tmParseAt(bad)), String(bad));
});

test('tmStateCounts: nodi e cavi grezzi, zero se manca l\'elenco', () => {
  assert.deepEqual(T.tmStateCounts({ nodes: [1, 2, 3], links: [1] }), { nodes: 3, links: 1 });
  assert.deepEqual(T.tmStateCounts({}), { nodes: 0, links: 0 });
  assert.deepEqual(T.tmStateCounts(null), { nodes: 0, links: 0 });
  assert.deepEqual(T.tmStateCounts({ nodes: 'x', links: {} }), { nodes: 0, links: 0 });
});

test('scale: dalla più larga alla più stretta, congelate, con la rotella si scende fino a 15 minuti', () => {
  assert.ok(Object.isFrozen(T.TM_SCALES));
  const ms = T.TM_SCALES.map((s) => s.ms);
  assert.deepEqual(ms, ms.slice().sort((a, b) => b - a), 'ordine decrescente');
  assert.equal(new Set(T.TM_SCALES.map((s) => s.k)).size, T.TM_SCALES.length, 'nomi unici');
  assert.equal(T.TM_SCALES[0].k, '1y');
  assert.equal(T.TM_SCALES[T.TM_SCALES.length - 1].k, '15m');
});

test('tmPickScale: la più stretta che contiene tutta la storia, fra 1 settimana e 1 anno', () => {
  const now = Date.UTC(2026, 11, 2), k = (i) => T.TM_SCALES[i].k;
  assert.equal(k(T.tmPickScale(NaN, now)), '6w', 'senza dati: sei settimane');
  assert.equal(k(T.tmPickScale(now - 20 * DAY, now)), '6w');
  assert.equal(k(T.tmPickScale(now - 3 * DAY, now)), '1w', 'mai più stretta di una settimana');
  assert.equal(k(T.tmPickScale(now - HOUR, now)), '1w');
  assert.equal(k(T.tmPickScale(now - 80 * DAY, now)), '3m');
  assert.equal(k(T.tmPickScale(now - 900 * DAY, now)), '1y', 'mai più larga di un anno');
});

test('tmClampEnd: mai oltre adesso, mai con il bordo sinistro oltre la storia', () => {
  const now = Date.UTC(2026, 11, 2), win = 42 * DAY, oldest = now - 100 * DAY;
  assert.equal(T.tmClampEnd(now + 5 * DAY, win, now, oldest), now, 'oltre adesso → adesso');
  assert.equal(T.tmClampEnd(now - 10 * DAY, win, now, oldest), now - 10 * DAY, 'dentro: invariato');
  const minEnd = T.tmClampEnd(oldest - 500 * DAY, win, now, oldest);
  assert.ok(minEnd - win <= oldest, 'il bordo sinistro arriva alla storia più vecchia');
  assert.ok(minEnd - win > oldest - 0.1 * win, 'e non la supera di più di un po\' d\'aria');
  assert.equal(T.tmClampEnd(NaN, win, now, oldest), now, 'senza bordo: adesso');
  assert.equal(T.tmClampEnd(now - DAY, win, now, NaN), now, 'senza storia non c\'è niente da scorrere: ferma su adesso');
  assert.equal(T.tmClampEnd(now - 90 * DAY, 400 * DAY, now, now - 30 * DAY), now, 'finestra più larga della storia: ferma su adesso');
});

test('tmTicks: sei settimane su 800 px = i lunedì, a distanza di una settimana', () => {
  const t1 = new Date(2026, 11, 2, 12).getTime(), t0 = t1 - 42 * DAY;
  const ticks = T.tmTicks(t0, t1, 800, { locale: 'it' });
  assert.ok(ticks.length >= 5 && ticks.length <= 7, 'circa sei: ' + ticks.length);
  ticks.forEach((x) => {
    const d = new Date(x.t);
    assert.equal(d.getDay(), 1, 'è un lunedì');
    assert.equal(d.getHours(), 0, 'a mezzanotte locale');
    assert.ok(x.t >= t0 && x.t <= t1);
    assert.equal(typeof x.label, 'string');
    assert.ok(x.label.length > 0);
  });
  for (let i = 1; i < ticks.length; i++) assert.ok(ticks[i].t > ticks[i - 1].t, 'in ordine');
});

test('tmTicks: una giornata su 800 px = ore intere allineate, con la mezzanotte in grassetto', () => {
  const t0 = new Date(2026, 10, 3, 3).getTime(), t1 = t0 + DAY;
  const ticks = T.tmTicks(t0, t1, 800);
  assert.ok(ticks.length >= 4, 'almeno quattro tacche: ' + ticks.length);
  const step = ticks.length > 1 ? Math.round((ticks[1].t - ticks[0].t) / HOUR) : 0;
  assert.ok([1, 3, 6, 12].includes(step), 'passo di ore intere: ' + step);
  ticks.forEach((x) => {
    const d = new Date(x.t);
    assert.equal(d.getMinutes(), 0);
    assert.equal(d.getHours() % step, 0, 'allineata al passo');
    assert.equal(x.major, d.getHours() === 0, 'solo la mezzanotte è major');
  });
});

test('tmTicks: un anno su 800 px = il primo di ogni mese (o di ogni trimestre)', () => {
  const t1 = new Date(2026, 11, 2).getTime(), t0 = new Date(2025, 11, 2).getTime();
  const ticks = T.tmTicks(t0, t1, 800);
  assert.ok(ticks.length >= 3);
  ticks.forEach((x) => { const d = new Date(x.t); assert.equal(d.getDate(), 1); assert.equal(d.getHours(), 0); });
  assert.ok(ticks.some((x) => x.major && new Date(x.t).getMonth() === 0), 'gennaio è major');
});

test('tmTicks: distanza minima fra due tacche e finestra degenere', () => {
  const t1 = Date.UTC(2026, 11, 2), t0 = t1 - 14 * DAY;
  const ticks = T.tmTicks(t0, t1, 900, { minPx: 80 });
  for (let i = 1; i < ticks.length; i++) assert.ok((ticks[i].t - ticks[i - 1].t) / (t1 - t0) * 900 >= 79, 'mai più fitte di minPx');
  assert.deepEqual(T.tmTicks(10, 10, 800), []);
  assert.deepEqual(T.tmTicks(0, 100, 0), []);
});

test('tmGroupPoints: i punti vicini si fondono, i lontani no; il gruppo è il suo membro più recente', () => {
  const t0 = 0, t1 = 1000, W = 1000;   // 1 px = 1 ms
  const pts = [{ id: 'a', t: 100 }, { id: 'b', t: 110 }, { id: 'c', t: 118 }, { id: 'd', t: 400 }, { id: 'e', t: 900, label: 'nome' }];
  const g = T.tmGroupPoints(pts, t0, t1, W, 22);
  assert.equal(g.length, 3);
  assert.equal(g[0].count, 3, 'a, b, c: a catena (10 e 8 px)');
  assert.equal(g[0].last.id, 'c');
  assert.equal(g[0].x, 109, 'x = centro dei membri');
  assert.equal(g[1].count, 1);
  assert.equal(g[2].named, true, 'un punto con un nome si segnala');
  assert.equal(g[0].named, false);
});

test('tmGroupPoints: fuori finestra non conta, ordine d\'ingresso irrilevante, dati sporchi ignorati', () => {
  const g = T.tmGroupPoints([{ id: 'z', t: 5000 }, { id: 'ok', t: 500 }, null, { id: 'nan', t: NaN }, { id: 'dx', t: -5000 }], 0, 1000, 1000, 22);
  assert.deepEqual(g.map((x) => x.last.id), ['ok']);
  assert.deepEqual(T.tmGroupPoints([], 0, 10, 10, 5), []);
  assert.deepEqual(T.tmGroupPoints([{ id: 'a', t: 1 }], 10, 10, 10, 5), [], 'finestra degenere');
  const stessi = T.tmGroupPoints([{ id: 'a', t: 500 }, { id: 'b', t: 500 }], 0, 1000, 1000, 22);
  assert.equal(stessi.length, 1, 'due punti nello stesso istante = un gruppo');
  assert.equal(stessi[0].count, 2);
});

test('tmSamples: fotografie e Verifiche nell\'ordine del tempo, solo i cambi', () => {
  const snaps = [{ at: '2026-10-28 16:49:51', nodes: 37, links: 29 }, { at: '2026-10-29 10:44:04', nodes: 38, links: 29 }, { at: '2026-10-30 10:00:00', label: 'senza conteggi' }];
  const ver = [{ at: '2026-10-29 09:00:00', totals: { nodes: 37, cables: 29 } }, { at: '2026-11-03 18:00:00', totals: { nodes: 40, cables: 32 } }, { at: '2026-11-04 08:00:00', totals: { nodes: 40, cables: 32 } }, { at: 'rotto', totals: { nodes: 1, cables: 1 } }, { at: '2026-11-05 00:00:00' }];
  const s = T.tmSamples(snaps, ver);
  assert.deepEqual(s.map((x) => [x.nodes, x.cables]), [[37, 29], [38, 29], [40, 32]], 'il 37/29 ripetuto e il 40/32 ripetuto spariscono');
  assert.ok(s[0].t < s[1].t && s[1].t < s[2].t);
  assert.deepEqual(T.tmSamples(null, undefined), []);
});

test('tmCurve: due linee a gradino, il valore di prima entra dal bordo, mai fuori dal riquadro', () => {
  const S = [{ t: 100, nodes: 37, cables: 29 }, { t: 200, nodes: 38, cables: 29 }, { t: 400, nodes: 40, cables: 32 }];
  const c = T.tmCurve(S, 150, 500, 700, 50);
  assert.ok(c, 'c\'è qualcosa da disegnare');
  assert.match(c.nodes, /^M0 /, 'entra dal bordo sinistro con il valore di prima (37)');
  assert.match(c.nodes, /H700$/, 'arriva al bordo destro');
  assert.match(c.cables, /^M0 /);
  assert.equal(c.lastNodes, 40);
  assert.equal(c.lastCables, 32);
  const ys = (c.nodes + c.cables).match(/[MV]\S*? ?(-?[\d.]+)|V(-?[\d.]+)/g);
  assert.ok(ys.length > 0);
  for (const m of (c.nodes + c.cables).matchAll(/V(-?[\d.]+)|M[\d.]+ (-?[\d.]+)/g)) { const y = Number(m[1] || m[2]); assert.ok(y >= 0 && y <= 50, 'y dentro: ' + y); }
  // Ognuna ha la SUA scala (stanno in due corsie): entrambe salgono di 3 e finiscono in cima alla propria corsia, alla stessa altezza
  // — con una scala sola la linea dei nodi (37→40) stava più in alto di quella dei cavi (29→32).
  const yEnd = (p) => Number(/V(-?[\d.]+)H[\d.]+$/.exec(p)[1]);
  assert.equal(yEnd(c.nodes), yEnd(c.cables), 'ognuna sale fino in cima alla sua corsia');
  assert.ok(c.nodesRange.lo < 37 && c.nodesRange.hi > 40 && c.cablesRange.lo < 29 && c.cablesRange.hi > 32, 'ogni scala contiene i valori della sua serie');
});

test('tmCurve: una serie che varia poco NON viene schiacciata da una che varia molto (scale separate)', () => {
  const S = [{ t: 0, nodes: 10, cables: 5 }, { t: 50, nodes: 50, cables: 6 }, { t: 100, nodes: 50, cables: 6 }];
  const c = T.tmCurve(S, 0, 100, 100, 50);
  const ys = (p) => [...p.matchAll(/(?:M[\d.]+ |V)(-?[\d.]+)/g)].map((m) => Number(m[1]));
  const [c0, c1] = ys(c.cables);
  assert.ok(Math.abs(c0 - c1) >= 8, 'un cavo in più si vede come un gradino vero (' + Math.abs(c0 - c1).toFixed(1) + ' px), non come un pelo');
  const [n0, n1] = ys(c.nodes);
  assert.ok(Math.abs(n0 - n1) > 30, 'i nodi (10→50) occupano quasi tutta la loro corsia');
});

test('tmCurve: senza campioni prima della finestra la linea parte dal primo; senza niente in finestra → null', () => {
  const S = [{ t: 300, nodes: 10, cables: 5 }, { t: 600, nodes: 12, cables: 5 }];
  const c = T.tmCurve(S, 0, 1000, 1000, 40);
  assert.match(c.nodes, /^M300 /, 'prima del primo campione non si sa: nessuna linea');
  assert.equal(T.tmCurve(S, 0, 100, 100, 40), null, 'finestra senza campioni né un valore di prima');
  assert.equal(T.tmCurve([], 0, 100, 100, 40), null);
  assert.equal(T.tmCurve(S, 5, 5, 100, 40), null);
  const dopo = T.tmCurve(S, 700, 900, 200, 40);
  assert.ok(dopo && /^M0 /.test(dopo.nodes), 'finestra dopo tutto: il valore di prima la attraversa');
});

test('tmCurve: una serie piatta non diventa una linea attaccata al bordo', () => {
  const c = T.tmCurve([{ t: 0, nodes: 40, cables: 40 }, { t: 10, nodes: 40, cables: 40 }], 0, 100, 100, 40);
  assert.ok(c.nodesRange.hi - c.nodesRange.lo >= 4 && c.cablesRange.hi - c.cablesRange.lo >= 4, 'la scala si allarga attorno al valore');
  const y = Number(/^M[\d.]+ (-?[\d.]+)/.exec(c.nodes)[1]);
  assert.ok(y > 10 && y < 30, 'la linea sta a metà: ' + y);
});

test('tmAuditKind: la categoria si legge dalla FORMA del nome', () => {
  const k = T.tmAuditKind;
  for (const a of ['device-add', 'cable-add', 'wifi-add', 'project-create', 'discovery-import']) assert.equal(k(a), 'add', a);
  for (const a of ['device-remove', 'cable-remove', 'vm-remove']) assert.equal(k(a), 'remove', a);
  for (const a of ['device-rename', 'vlan-change', 'drift-apply', 'drift-ipchange', 'project-rename', 'qualcosa-di-nuovo']) assert.equal(k(a), 'change', a);
  assert.equal(k('restore'), 'restore');
  for (const a of ['snmp-sync', '', null, undefined]) assert.equal(k(a), null, 'rumore: ' + a);
});

test('tmBin: colonne larghe quanto serve, la categoria più forte vince', () => {
  const items = [{ t: 1, kind: 'add' }, { t: 2, kind: 'remove' }, { t: 3, kind: 'change' }, { t: 500, kind: 'add' }, { t: 5000, kind: 'add' }, { t: NaN, kind: 'add' }];
  const b = T.tmBin(items, 0, 1000, 1000, 10);
  assert.equal(b.length, 2, 'fuori finestra e NaN scartati');
  assert.equal(b[0].count, 3);
  assert.equal(b[0].kind, 'remove', 'remove batte change batte add');
  assert.equal(b[1].count, 1);
  assert.ok(b[0].x < b[1].x);
  assert.deepEqual(T.tmBin([], 0, 10, 10, 2), []);
  assert.equal(T.tmBin([{ t: 1, kind: 'ok' }, { t: 2, kind: 'warn' }], 0, 100, 100, 50, (k) => (k === 'warn' ? 2 : 1))[0].kind, 'warn', 'ordine proprio per le Verifiche');
});

test('tmDiffKeys: aggiunti, tolti e in comune per CHIAVE, mai per posizione', () => {
  const past = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'c' }, { x: 1 }];
  const now = [{ id: 'b' }, { id: 'c' }, { id: 'd' }, { id: 'e' }, null];
  const d = T.tmDiffKeys(past, now, (x) => x && x.id);
  assert.deepEqual(d.added.map((x) => x.id).sort(), ['d', 'e']);
  assert.deepEqual(d.removed.map((x) => x.id), ['a']);
  assert.equal(d.kept, 2, 'b e c; il doppione conta una volta');
  assert.deepEqual(T.tmDiffKeys(null, undefined), { added: [], removed: [], kept: 0 });
  const cavi = T.tmDiffKeys([{ src: 'p1', dst: 'p2' }], [{ src: 'p1', dst: 'p2' }, { src: 'p3', dst: 'p4' }], (l) => l.src + '|' + l.dst);
  assert.equal(cavi.added.length, 1);
  assert.equal(cavi.kept, 1);
});

test('tmDelta: la differenza netta, null se manca un conteggio', () => {
  assert.deepEqual(T.tmDelta({ nodes: 38, links: 29 }, { nodes: 40, links: 32 }), { nodes: 2, links: 3 });
  assert.deepEqual(T.tmDelta({ nodes: 40, links: 32 }, { nodes: 38, links: 29 }), { nodes: -2, links: -3 });
  assert.equal(T.tmDelta({ nodes: 1 }, { nodes: 2, links: 1 }), null);
  assert.equal(T.tmDelta(null, { nodes: 1, links: 1 }), null);
});

// ── cosa e' cambiato: «solo i cambiamenti» ──────────────────────────────────────────────────────────────────────────────────────────
const { classifyField } = require('../lib/project-schema.js');

test('tmChangeMarks: tolti, modificati (solo campi scritti da una persona) e aggiunti dopo', () => {
  const past = {
    nodes: [{ id: 'sw1', name: 'SW', ip: '10.0.0.2', x: 10, y: 10 }, { id: 'pc1', name: 'PC', ip: '10.0.0.50' }, { id: 'old', name: 'Vecchio' }, { id: 'ap1', name: 'AP' }],
    links: [{ id: 'l1', src: 'sw1-1', dst: 'pc1-1' }, { id: 'l2', src: 'sw1-2', dst: 'old-1' }, { id: 'l3', src: 'sw1-3', dst: 'ap1-1', mode: 'access' }],
    ports: { 'sw1-1': { desc: 'verso PC' } },
  };
  const now = {
    nodes: [{ id: 'sw1', name: 'SW', ip: '10.0.0.2', x: 99, y: 99, snmpStatus: 'ok', lastSeen: 123 }, { id: 'pc1', name: 'PC-Anna', ip: '10.0.0.50' }, { id: 'ap1', name: 'AP' }, { id: 'nuovo', name: 'Nuovo' }],
    links: [{ id: 'l1', src: 'sw1-1', dst: 'pc1-1' }, { id: 'l3', src: 'sw1-3', dst: 'ap1-1', mode: 'trunk' }, { id: 'l4', src: 'sw1-4', dst: 'nuovo-1' }],
    ports: { 'sw1-1': { desc: 'verso PC' } },
  };
  const m = T.tmChangeMarks(past, now, classifyField);
  assert.deepEqual(m.nodes, { pc1: 'mod', old: 'removed' }, 'pc1 ha un altro nome; old non c\'e\' piu\'; sw1 e ap1 NO: spostarlo e le misure non contano');
  assert.deepEqual(m.links, { l2: 'removed', l3: 'mod' }, 'l2 tolto, l3 ha cambiato modo; l1 uguale');
  assert.deepEqual(m.counts, { nodesAdded: 1, nodesRemoved: 1, nodesMod: 1, nodesLearned: 0, linksAdded: 1, linksRemoved: 1, linksMod: 1, other: 0 });
});

test('tmChangeMarks: una porta cambiata conta per il suo apparato; il prefisso di un altro id non si confonde; vuoto = assente', () => {
  const past = { nodes: [{ id: 'sw', name: 'A' }, { id: 'sw-1', name: 'B' }], links: [], ports: { 'sw-1': { desc: 'x' }, 'sw-1-1': { desc: 'y' } } };
  const now = { nodes: [{ id: 'sw', name: 'A', notes: '' }, { id: 'sw-1', name: 'B' }], links: [], ports: { 'sw-1': { desc: 'x' }, 'sw-1-1': { desc: 'CAMBIATA' } } };
  const m = T.tmChangeMarks(past, now, classifyField);
  assert.deepEqual(m.nodes, { 'sw-1': 'mod' }, 'la porta sw-1-1 e\' di sw-1, non di sw; notes \'\' = notes assente');
});

test('tmChangeMarks: un campo non classificato non conta, e senza classificatore non si evidenzia niente', () => {
  const past = { nodes: [{ id: 'a', qualcosaDiNuovo: 1 }], links: [] };
  const now = { nodes: [{ id: 'a', qualcosaDiNuovo: 2 }], links: [] };
  assert.deepEqual(T.tmChangeMarks(past, now, classifyField).nodes, {}, '«non lo so» non e\' una modifica');
  assert.deepEqual(T.tmChangeMarks({ nodes: [{ id: 'a', name: 'x' }], links: [] }, { nodes: [{ id: 'a', name: 'y' }], links: [] }).nodes, {}, 'senza classificatore: niente');
  assert.deepEqual(T.tmChangeMarks(null, undefined, classifyField), {
    nodes: {}, links: {}, detail: { nodes: {}, links: {} }, other: [],
    counts: { nodesAdded: 0, nodesRemoved: 0, nodesMod: 0, nodesLearned: 0, linksAdded: 0, linksRemoved: 0, linksMod: 0, other: 0 },
  });
});

test('tmMarkClass: evidenzia i cambiati, attenua il resto, e con l\'opzione spenta non fa niente', () => {
  const marks = { nodes: { a: 'removed', b: 'mod' }, links: {} };
  assert.equal(T.tmMarkClass(marks, 'nodes', 'a'), ' tt-chg-removed');
  assert.equal(T.tmMarkClass(marks, 'nodes', 'b'), ' tt-chg-mod');
  assert.equal(T.tmMarkClass(marks, 'nodes', 'c'), ' tt-dim');
  assert.equal(T.tmMarkClass(marks, 'links', 'l1'), ' tt-dim');
  assert.equal(T.tmMarkClass(marks, 'nodes', 'constructor'), ' tt-dim', 'una chiave di Object.prototype non e\' un cambiamento');
  assert.equal(T.tmMarkClass(null, 'nodes', 'a'), '');
});

// ── il DETTAGLIO: campo per campo, da dove viene il valore, cosa è «imparato» e cosa è «cambiato» ───────────────────────────────────────
const { fieldOrigin, markFromRead } = require('../lib/field-provenance.js');
const _mark = (past, now) => T.tmChangeMarks(past, now, classifyField, { origin: fieldOrigin });
const _f = (m, id) => (m.detail.nodes[id] || { fields: [] }).fields;

test("tmChangeMarks: il dettaglio dice prima, dopo e come (riempito, svuotato, cambiato)", () => {
  const past = { nodes: [{ id: 'a', name: 'A', ip: '10.0.0.1', notes: 'vecchia', brand: '' }], links: [], ports: { 'a-1': { desc: 'su', vlan: 10 } } };
  const now = { nodes: [{ id: 'a', name: 'A', ip: '10.0.0.9', notes: '', brand: 'Acme' }], links: [], ports: { 'a-1': { desc: 'su', vlan: 20 } } };
  const m = _mark(past, now);
  const by = (k, port) => _f(m, 'a').find((f) => f.key === k && (!port || f.port === port));
  assert.deepEqual([by('ip').before, by('ip').after, by('ip').how], ['10.0.0.1', '10.0.0.9', 'changed']);
  assert.equal(by('notes').how, 'cleared');
  assert.equal(by('brand').how, 'filled');
  assert.deepEqual([by('vlan', 'a-1').scope, by('vlan', 'a-1').before, by('vlan', 'a-1').after], ['port', 10, 20], 'la porta porta il suo id e il suo scope');
  assert.equal(by('desc'), undefined, 'un campo uguale non compare');
});

test("tmChangeMarks: un campo che una LETTURA ha riempito è «imparato», non «modificato»; se lo cambia, è una modifica", () => {
  const past = { nodes: [{ id: 'sw', name: 'SW' }, { id: 'fw', name: 'FW', firmwareVer: '1.0', copiedFromRead: { firmwareVer: true } }, { id: 'pc', name: 'PC' }], links: [], ports: {} };
  const now = {
    nodes: [
      { id: 'sw', name: 'SW', firmwareVer: '2.3', serialNumber: 'S1', copiedFromRead: { firmwareVer: true, serialNumber: true } },
      { id: 'fw', name: 'FW', firmwareVer: '1.1', copiedFromRead: { firmwareVer: true } },
      { id: 'pc', name: 'PC', firmwareVer: 'scritto a mano' },
    ], links: [], ports: {},
  };
  const m = _mark(past, now);
  assert.equal(m.nodes.sw, 'learned', 'firmware e matricola riempiti dal Sync: l app ha imparato, la rete non ha fatto niente');
  assert.equal(m.nodes.fw, 'mod', 'un firmware aggiornato dalla lettura è una modifica vera');
  assert.equal(m.nodes.pc, 'mod', 'senza il segno di lettura non si afferma che sia stato il Sync');
  assert.equal(_f(m, 'sw')[0].by, 'read');
  assert.equal(_f(m, 'pc')[0].by, null, 'mai «scritto da una persona»: se non lo sappiamo, null');
  assert.equal(m.counts.nodesLearned, 1);
  assert.equal(m.counts.nodesMod, 2);
});

test("tmChangeMarks: un apparato con una modifica vera E un campo imparato resta «modificato»", () => {
  const past = { nodes: [{ id: 'a', name: 'A' }], links: [], ports: {} };
  const now = { nodes: [{ id: 'a', name: 'B', model: 'X1', copiedFromRead: { model: true } }], links: [], ports: {} };
  const m = _mark(past, now);
  assert.equal(m.nodes.a, 'mod');
  assert.equal(_f(m, 'a').length, 2, 'il dettaglio li racconta tutti e due');
});

test("tmChangeMarks: spec, VM e radio si guardano campo per campo; misure e credenziali non entrano mai", () => {
  const past = {
    nodes: [{
      id: 'h', name: 'HV', spec: { swRole: 'core' },
      vms: [{ id: 'v1', name: 'web', vcpu: 2, proof: { seen: 1 }, snmpSeen: { a: 1 }, integration: { community: 'SEGRETO-VECCHIO' } }, { id: 'v2', name: 'db' }],
      radios: [{ band: '2.4', standard: 'wifi5', ssids: [{ id: 's1', ssid: 'Ospiti', security: 'open', vlan: 30 }] }],
    }], links: [], ports: {},
  };
  const now = {
    nodes: [{
      id: 'h', name: 'HV', spec: { swRole: 'access' },
      vms: [{ id: 'v1', name: 'web', vcpu: 4, proof: { seen: 2 }, snmpSeen: { a: 2 }, integration: { community: 'SEGRETO-NUOVO' } }, { id: 'v3', name: 'cache' }],
      radios: [{ band: '2.4', standard: 'wifi5', ssids: [{ id: 's1', ssid: 'Ospiti', security: 'wpa3-personal', vlan: 30 }, { id: 's2', ssid: 'Uffici', security: 'wpa3-personal', vlan: 10 }] }],
    }], links: [], ports: {},
  };
  const m = _mark(past, now), F = _f(m, 'h');
  assert.equal(m.nodes.h, 'mod');
  assert.deepEqual(F.filter((f) => f.scope === 'spec').map((f) => [f.key, f.before, f.after]), [['swRole', 'core', 'access']]);
  assert.deepEqual(F.filter((f) => f.scope === 'vm' && f.how === 'changed').map((f) => [f.item, f.key, f.before, f.after]), [['web', 'vcpu', 2, 4]], 'solo la CPU: proof e snmpSeen sono misure');
  assert.deepEqual(F.filter((f) => f.scope === 'vm' && f.key === 'vm').map((f) => [f.how, f.item]).sort(), [['added', 'cache'], ['removed', 'db']]);
  assert.deepEqual(F.filter((f) => f.scope === 'ssid').map((f) => [f.how, f.item, f.key]).sort(), [['added', 'Uffici', 'ssid'], ['changed', 'Ospiti', 'security']]);
  assert.ok(!JSON.stringify(m).includes('SEGRETO'), 'una credenziale non finisce mai nel dettaglio');
});

test("tmChangeMarks: solo misure sulle VM non rendono «modificato» l apparato", () => {
  const past = { nodes: [{ id: 'h', name: 'HV', vms: [{ id: 'v1', name: 'web', proof: { a: 1 }, stateAuto: false }] }], links: [], ports: {} };
  const now = { nodes: [{ id: 'h', name: 'HV', vms: [{ id: 'v1', name: 'web', proof: { a: 2 }, stateAuto: true, snmpSeen: { x: 1 } }] }], links: [], ports: {} };
  assert.deepEqual(_mark(past, now).nodes, {});
});

test("tmChangeMarks: i parametri fuori dagli apparati (VLAN, subnet, rack, LAG) finiscono in «other»", () => {
  const past = {
    nodes: [], links: [], ports: {},
    vlanNames: { 10: 'Uffici', 20: 'Server' }, mgmtVlans: [99], voiceVlans: [20],
    ipam: { vlans: { 10: { subnet: '10.0.10.0/24', gateway: '10.0.10.1' } }, prefixes: [{ cidr: '10.0.10.0/24', vlan: 10, gateway: '10.0.10.1' }] },
    racks: [{ id: 'r1', name: 'Rack A', sizeU: 24, x: 1, y: 1 }], lagGroups: { g1: 'Po1' },
    floorView: { x: 0, y: 0, zoom: 1 }, currentRack: 'r1',
  };
  const now = {
    nodes: [], links: [], ports: {},
    vlanNames: { 10: 'Uffici', 20: 'Server DB', 30: 'Ospiti' }, mgmtVlans: [99, 100], voiceVlans: [20],
    ipam: { vlans: { 10: { subnet: '10.0.10.0/24', gateway: '10.0.10.254' } }, prefixes: [{ cidr: '10.0.10.0/24', vlan: 10, gateway: '10.0.10.1' }, { cidr: '10.0.30.0/24', vlan: 30 }] },
    racks: [{ id: 'r1', name: 'Rack A', sizeU: 42, x: 500, y: 500 }], lagGroups: {},
    floorView: { x: 900, y: 900, zoom: 3 }, currentRack: 'r2',
  };
  const m = _mark(past, now), O = m.other;
  const find = (area, id) => O.find((e) => e.area === area && String(e.id) === String(id));
  assert.equal(find('vlan', 20).how, 'changed'); assert.deepEqual([find('vlan', 20).before, find('vlan', 20).after], ['Server', 'Server DB']);
  assert.equal(find('vlan', 30).how, 'added');
  assert.equal(find('vlan', 10), undefined, 'una VLAN uguale non compare');
  assert.deepEqual([find('vlanRole', 'mgmtVlans').before, find('vlanRole', 'mgmtVlans').after], [[99], [99, 100]]);
  assert.equal(find('vlanRole', 'voiceVlans'), undefined);
  assert.deepEqual(find('subnet', 10).fields.map((f) => [f.key, f.before, f.after]), [['gateway', '10.0.10.1', '10.0.10.254']]);
  assert.equal(find('prefix', '10.0.30.0/24').how, 'added');
  assert.deepEqual(find('rack', 'r1').fields.map((f) => [f.key, f.before, f.after]), [['sizeU', 24, 42]], 'la posizione del rack sul disegno non è una modifica');
  assert.equal(find('lag', 'g1').how, 'removed');
  assert.ok(!O.some((e) => /floorView|currentRack/.test(e.id)), 'la vista (zoom, pan, rack corrente) non è una modifica');
  assert.equal(m.counts.other, O.length);
});

test("tmChangeMarks: senza modifiche tutto è vuoto", () => {
  const s = { nodes: [{ id: 'a', name: 'A' }], links: [{ id: 'l', src: 'a-1', dst: 'a-2' }], ports: { 'a-1': { desc: 'x' } }, vlanNames: { 1: 'x' } };
  const m = _mark(s, JSON.parse(JSON.stringify(s)));
  assert.deepEqual([m.nodes, m.links, m.other, m.detail], [{}, {}, [], { nodes: {}, links: {} }]);
});

test("tmMarkClass: un apparato «imparato» si evidenzia piano solo se lo si chiede, altrimenti si attenua", () => {
  const marks = { nodes: { s: 'learned' }, links: {} };
  assert.equal(T.tmMarkClass(marks, 'nodes', 's'), ' tt-dim');
  marks.showLearned = true;
  assert.equal(T.tmMarkClass(marks, 'nodes', 's'), ' tt-chg-learned');
});

test("fieldOrigin: «read» solo quando il registro e il record lo dicono, mai «una persona»", () => {
  const rec = { model: 'X', copiedFromRead: { model: true }, hostname: 'h' };
  assert.equal(fieldOrigin('node', rec, 'model'), 'read', 'segno di copia sul campo pieno');
  assert.equal(fieldOrigin('node', { model: 'X' }, 'model'), null, 'senza segno: non lo sappiamo');
  assert.equal(fieldOrigin('node', { model: '', copiedFromRead: { model: true } }, 'model'), null, 'una marca su un campo vuoto non conta');
  assert.equal(fieldOrigin('node', rec, 'hostname'), null, 'persona e lettura scrivono nello stesso campo: non si sa');
  assert.equal(fieldOrigin('node', rec, 'notes'), null, 'campo fuori registro: nessuna affermazione');
  assert.equal(fieldOrigin('port', { ifName: 'Gi1' }, 'ifName'), 'read', 'campo della sola lettura');
  assert.equal(fieldOrigin('port', { vlan: 10 }, 'vlan'), 'read', 'la base e della lettura, la persona ha vlanOvr');
  assert.equal(fieldOrigin('port', { status: 'active' }, 'status'), null, 'lo stato lo semina anche il cavo disegnato');
  assert.equal(fieldOrigin('port', { lagGroup: 'snmp-lag-sw1-1' }, 'lagGroup'), 'read');
  assert.equal(fieldOrigin('port', { lagGroup: 'nb-lag-7' }, 'lagGroup'), null, 'il DCIM dichiara, non legge');
  assert.equal(fieldOrigin('node', null, 'model'), null);
  const r = {}; markFromRead(r, 'x'); assert.equal(fieldOrigin('node', r, 'x'), null, 'x non è nel registro');
});

test("tmChangeMarks: i lucchetti «…Manual» non sono modifiche; lo stato di una VM scritto dalla Verifica è «letto»", () => {
  const past = { nodes: [{ id: 'a', name: 'A', vms: [{ id: 'v', name: 'web' }] }], links: [], ports: {} };
  const now = { nodes: [{ id: 'a', name: 'A', brandManual: true, statusManual: true, vms: [{ id: 'v', name: 'web', state: 'running', stateAuto: true }] }], links: [], ports: {} };
  const m = _mark(past, now);
  assert.deepEqual(_f(m, 'a').map((f) => f.key), ['state'], 'solo lo stato della VM, nessun lucchetto');
  assert.equal(_f(m, 'a')[0].by, 'read');
  assert.equal(m.nodes.a, 'learned', 'riempito dalla Verifica: imparato, non modificato');
});
