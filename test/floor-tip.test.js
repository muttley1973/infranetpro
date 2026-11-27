'use strict';
// lib/floor-tip.js — la scheda al passaggio del puntatore su un apparato della planimetria.
// Si prova con un progetto finto di quattro oggetti: la lib non conosce DOM, TYPES né stato.
const { test } = require('node:test');
const assert = require('node:assert');
const { farEnds, floorTipModel } = require('../lib/floor-tip.js');

// ── un mondo minimo: nodi, porte, cavi ───────────────────────────────────────
// Un cavo è una lista di coppie adiacenti (come i segmenti di lib/link-model.js).
function world(nodes, links) {
    const byId = Object.fromEntries(nodes.map(n => [n.id, n]));
    const nodeOfPort = pid => byId[pid.slice(0, pid.lastIndexOf('-'))] || null;
    const linksForPort = pid => links.filter(l => l.pairs.some(([a, b]) => a === pid || b === pid));
    const adjacent = (l, pid) => {
        const out = new Set();
        for (const [a, b] of l.pairs) { if (a === pid) out.add(b); if (b === pid) out.add(a); }
        return [...out];
    };
    return { linksForPort, adjacent, nodeOfPort, isPassive: n => !!n.passive };
}

test('farEnds: un cavo diretto porta alla porta dello switch', () => {
    const w = world(
        [{ id: 'pc1' }, { id: 'sw1' }],
        [{ pairs: [['pc1-1', 'sw1-12']] }]
    );
    const r = farEnds(['pc1-1'], w, 'pc1');
    assert.deepStrictEqual(r.map(x => [x.pid, x.node.id]), [['sw1-12', 'sw1']]);
});

test('farEnds: passa oltre presa a muro e patch panel fino al primo apparato vero', () => {
    const w = world(
        [{ id: 'pc1' }, { id: 'wp1', passive: true }, { id: 'pp1', passive: true }, { id: 'sw1' }],
        [
            { pairs: [['pc1-1', 'wp1-1']] },
            { pairs: [['wp1-1', 'pp1-5']] },
            { pairs: [['pp1-5', 'sw1-12']] },
        ]
    );
    const r = farEnds(['pc1-1'], w, 'pc1');
    assert.deepStrictEqual(r.map(x => x.pid), ['sw1-12']);
});

test('farEnds: lo stesso cavo con i passivi DENTRO i segmenti', () => {
    const w = world(
        [{ id: 'pc1' }, { id: 'wp1', passive: true }, { id: 'sw1' }],
        [{ pairs: [['pc1-1', 'wp1-1'], ['wp1-1', 'sw1-3']] }]
    );
    assert.deepStrictEqual(farEnds(['pc1-1'], w, 'pc1').map(x => x.pid), ['sw1-3']);
});

test('farEnds: non si ferma sul proprio apparato e non torna indietro', () => {
    const w = world(
        [{ id: 'sw1' }, { id: 'sw2' }],
        [{ pairs: [['sw1-1', 'sw2-1']] }, { pairs: [['sw1-2', 'sw1-3']] }]
    );
    // dal cavo interno sw1-2 → sw1-3 non esce nulla (è lui stesso)
    assert.deepStrictEqual(farEnds(['sw1-2'], w, 'sw1'), []);
    // da sw1-1 si arriva a sw2-1 e basta
    assert.deepStrictEqual(farEnds(['sw1-1'], w, 'sw1').map(x => x.pid), ['sw2-1']);
});

test('farEnds: un anello di passivi non resta a girare', () => {
    const w = world(
        [{ id: 'pc1' }, { id: 'a', passive: true }, { id: 'b', passive: true }],
        [
            { pairs: [['pc1-1', 'a-1']] },
            { pairs: [['a-1', 'b-1']] },
            { pairs: [['b-1', 'a-1']] },
        ]
    );
    assert.deepStrictEqual(farEnds(['pc1-1'], w, 'pc1'), []);
});

test('farEnds: più cavi, più capi, nell\'ordine in cui si trovano', () => {
    const w = world(
        [{ id: 'srv' }, { id: 'sw1' }, { id: 'sw2' }],
        [{ pairs: [['srv-1', 'sw1-7']] }, { pairs: [['srv-2', 'sw2-7']] }]
    );
    assert.deepStrictEqual(farEnds(['srv-1', 'srv-2'], w, 'srv').map(x => x.node.id), ['sw1', 'sw2']);
});

test('farEnds: nessun cavo = nessun capo (mai un capo inventato)', () => {
    const w = world([{ id: 'pc1' }], []);
    assert.deepStrictEqual(farEnds(['pc1-1'], w, 'pc1'), []);
});

// ── il modello ───────────────────────────────────────────────────────────────
test('floorTipModel: il titolo è il nome; senza nome il tipo; senza tipo l\'indirizzo', () => {
    assert.strictEqual(floorTipModel({ name: 'PC-Anna', typeName: 'PC' }).title, 'PC-Anna');
    assert.strictEqual(floorTipModel({ typeName: 'Stampante', ip: '10.0.0.5' }).title, 'Stampante');
    assert.strictEqual(floorTipModel({ ip: '10.0.0.5' }).title, '10.0.0.5');
    assert.strictEqual(floorTipModel({}).title, '');
});

test('floorTipModel: il tipo non si ripete se il titolo lo dice già', () => {
    assert.deepStrictEqual(floorTipModel({ name: 'Webcam', typeName: 'webcam' }).sub, []);
    assert.deepStrictEqual(floorTipModel({ name: 'Cam-ingresso', typeName: 'Webcam' }).sub, ['Webcam']);
});

test('floorTipModel: marca e modello su una riga, senza ripetere la marca', () => {
    assert.deepStrictEqual(floorTipModel({ name: 'x', brand: 'Cisco', model: 'C9200-24P' }).sub, ['Cisco C9200-24P']);
    assert.deepStrictEqual(floorTipModel({ name: 'x', brand: 'Cisco', model: 'Cisco C9200' }).sub, ['Cisco C9200']);
    assert.deepStrictEqual(floorTipModel({ name: 'x', brand: 'Hikvision' }).sub, ['Hikvision']);
    assert.deepStrictEqual(floorTipModel({ name: 'x', model: 'DS-2CD' }).sub, ['DS-2CD']);
});

test('floorTipModel: una riga per ogni dato presente, nessuna per quello assente', () => {
    const m = floorTipModel({ name: 'x', ip: '10.0.0.5', mac: 'aa:bb:cc:dd:ee:ff', vlan: '20 – Uffici' });
    assert.deepStrictEqual(m.rows.map(r => r.key), ['ip', 'mac', 'vlan']);
    const v = floorTipModel({ name: 'x', ip: '', mac: '  ', vlan: '' });
    assert.deepStrictEqual(v.rows, []);
});

test('floorTipModel: l\'utente assegnato c\'è, per primo, solo se dichiarato', () => {
    const m = floorTipModel({ name: 'x', user: ' Mario Rossi ', ip: '10.0.0.5', mac: 'aa:bb:cc:dd:ee:ff' });
    assert.deepStrictEqual(m.rows.map(r => r.key), ['user', 'ip', 'mac']);
    assert.strictEqual(m.rows[0].value, 'Mario Rossi');
    assert.deepStrictEqual(floorTipModel({ name: 'x', user: '   ' }).rows, []);
    assert.deepStrictEqual(floorTipModel({ name: 'x', ip: '10.0.0.5' }).rows.map(r => r.key), ['ip']);
});

test('floorTipModel: l\'IPv6 si mostra solo se manca l\'IPv4', () => {
    assert.strictEqual(floorTipModel({ name: 'x', ip: '10.0.0.5', ip6: 'fe80::1' }).rows[0].value, '10.0.0.5');
    assert.strictEqual(floorTipModel({ name: 'x', ip6: 'fe80::1' }).rows[0].value, 'fe80::1');
});

test('floorTipModel: l\'altro capo — doppioni fusi, due righe e «+N»', () => {
    const peers = [
        { name: 'SW1', port: 'Gi1/0/1' },
        { name: 'SW1', port: 'Gi1/0/1' },     // doppione esatto
        { name: 'SW1', port: 'Gi1/0/2' },
        { name: 'SW2', port: '' },
        { name: '', port: 'Gi1/0/9' },         // senza nome: non si scrive
    ];
    const m = floorTipModel({ name: 'x', peers });
    assert.deepStrictEqual(m.peers, [{ name: 'SW1', port: 'Gi1/0/1' }, { name: 'SW1', port: 'Gi1/0/2' }]);
    assert.strictEqual(m.more, 1);
    assert.deepStrictEqual(floorTipModel({ name: 'x' }).peers, []);
    assert.strictEqual(floorTipModel({ name: 'x' }).more, 0);
});

test('floorTipModel: lo stato c\'è solo se ha una parola e un genere noto', () => {
    assert.deepStrictEqual(
        floorTipModel({ name: 'x', state: { kind: 'bad', word: 'Contraddetto', why: 'La sonda non l\'ha trovato.' } }).state,
        { kind: 'bad', word: 'Contraddetto', why: 'La sonda non l\'ha trovato.' });
    assert.strictEqual(floorTipModel({ name: 'x', state: { kind: 'bad', word: '' } }).state, null);
    assert.strictEqual(floorTipModel({ name: 'x', state: { kind: 'sconosciuto', word: 'boh' } }).state, null);
    assert.strictEqual(floorTipModel({ name: 'x', state: null }).state, null);
    assert.strictEqual(floorTipModel({ name: 'x' }).state, null);
    // senza motivo: stringa vuota, mai undefined (il disegno non deve testare due volte)
    assert.strictEqual(floorTipModel({ name: 'x', state: { kind: 'ok', word: 'Risponde' } }).state.why, '');
});

test('floorTipModel: non muta l\'input', () => {
    const peers = [{ name: 'SW1', port: '1' }];
    const info = { name: 'x', peers, state: { kind: 'ok', word: 'a' } };
    const copy = JSON.stringify(info);
    floorTipModel(info);
    assert.strictEqual(JSON.stringify(info), copy);
});
