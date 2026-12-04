'use strict';
// ============================================================
//  test/ai-grounding.test.js — lib/ai-grounding.js (controllo anti-invenzione).
//
//  Paletto #2 «niente invenzioni»: verifica che extractEntities estragga le
//  entità REALI dal contesto §8b e che checkGrounding (a) citi i device/VLAN del
//  contesto effettivamente nominati e (b) segnali gli IP/MAC citati ma ASSENTI
//  dai dati (possibile invenzione), senza falsi positivi su CIDR/maschere/IP noti.
// ============================================================
const test = require('node:test');
const assert = require('node:assert');
const { extractEntities, checkGrounding } = require('../lib/ai-grounding.js');

function ctx() {
  return {
    project: { id: 2, name: 'Sede' },
    vlans: [
      { id: 20, name: 'Uffici', subnet: '10.0.20.0/24', gateway: '10.0.20.1' },
      { id: 30, name: 'IoT', subnet: '10.0.30.0/24' },
    ],
    devices: [
      { id: 'n1', name: 'SW-Core', ip: '10.0.20.2', mac: 'aa:bb:cc:dd:ee:ff', vlan: 20 },
      { id: 'n2', name: 'AP', ip: '10.0.20.5', mac: '11:22:33:44:55:66', vlan: 20 },
    ],
    facts: {
      drift: { undocumented: [{ ip: '10.0.20.50', mac: 'de:ad:be:ef:00:01', vlan: 20 }] },
      ipam: [{ vlan: 20, used: 38, free: 216, nextFree: '10.0.20.39' }],
    },
  };
}

test('extractEntities: raccoglie device/ip/mac/vlan dal contesto §8b', () => {
  const e = extractEntities(ctx());
  assert.equal(e.devices.length, 2);
  assert.ok(e.ips.includes('10.0.20.2'), 'IP device');
  assert.ok(e.ips.includes('10.0.20.1'), 'gateway VLAN');
  assert.ok(e.ips.includes('10.0.20.0'), 'indirizzo di rete (subnet base)');
  assert.ok(e.ips.includes('10.0.20.50'), 'IP non-documentato dai liveFacts');
  assert.ok(e.ips.includes('10.0.20.39'), 'nextFree IPAM');
  assert.ok(e.macs.includes('aa:bb:cc:dd:ee:ff') && e.macs.includes('de:ad:be:ef:00:01'));
  assert.ok(e.vlans.includes(20) && e.vlans.includes(30));
});

test('extractEntities: normalizza i MAC (lowercase, trattini → due punti)', () => {
  const e = extractEntities({ devices: [{ id: 'x', mac: 'AA-BB-CC-DD-EE-FF' }] });
  assert.deepEqual(e.macs, ['aa:bb:cc:dd:ee:ff']);
});

test('extractEntities: un MAC alla Cisco o senza separatori e\' un MAC NOTO (la chiave e\' quella di mac-class)', () => {
  const e = extractEntities({ devices: [{ id: 'x', mac: 'aabb.ccdd.eeff' }, { id: 'y', mac: '112233445566' }] });
  assert.deepEqual([...e.macs].sort(), ['11:22:33:44:55:66', 'aa:bb:cc:dd:ee:ff']);
});

test('checkGrounding: citare con i due punti un MAC documentato alla Cisco NON e\' un\'invenzione', () => {
  const r = checkGrounding('Lo switch ha il MAC aa:bb:cc:dd:ee:ff.', extractEntities({ devices: [{ id: 'x', name: 'SW', mac: 'aabb.ccdd.eeff' }] }));
  assert.ok(!r.unknownRefs.some(u => u.kind === 'mac'), 'il MAC e\' nei dati: non va segnalato');
});

test('checkGrounding: cita il device nominato per NOME', () => {
  const r = checkGrounding('Lo switch SW-Core gestisce la VLAN 20.', extractEntities(ctx()));
  assert.ok(r.citations.some(c => c.kind === 'device' && c.id === 'n1'), 'SW-Core citato');
  assert.ok(r.citations.some(c => c.kind === 'vlan' && c.vlan === 20), 'VLAN 20 citata');
  assert.equal(r.unknownRefs.length, 0, 'nessuna invenzione');
});

test('checkGrounding: cita il device nominato per IP/MAC', () => {
  const e = extractEntities(ctx());
  const byIp = checkGrounding('Il nodo 10.0.20.2 risponde.', e);
  assert.ok(byIp.citations.some(c => c.id === 'n1'));
  assert.equal(byIp.unknownRefs.length, 0, 'IP documentato → non è invenzione');
  const byMac = checkGrounding('Vedo aa:bb:cc:dd:ee:ff in tabella.', e);
  assert.ok(byMac.citations.some(c => c.id === 'n1'));
});

test('checkGrounding: SEGNALA un IP inventato (assente dal contesto)', () => {
  const r = checkGrounding('Aggiungi anche il server 203.0.113.250.', extractEntities(ctx()));
  assert.ok(r.unknownRefs.some(u => u.kind === 'ip' && u.value === '203.0.113.250'), 'IP finto segnalato');
});

test('checkGrounding: SEGNALA un MAC inventato', () => {
  const r = checkGrounding('Risulta ca:fe:ba:be:00:99 sulla porta 3.', extractEntities(ctx()));
  assert.ok(r.unknownRefs.some(u => u.kind === 'mac' && u.value.toLowerCase() === 'ca:fe:ba:be:00:99'));
});

test('checkGrounding: NON segnala CIDR di rete né maschere', () => {
  const r = checkGrounding('La rete 10.0.30.0/24 usa maschera 255.255.255.0.', extractEntities(ctx()));
  assert.equal(r.unknownRefs.length, 0, 'CIDR e netmask non sono host inventati');
});

test('checkGrounding: NON scambia un OID SNMP per un IP inventato', () => {
  // Spezzoni come 1.3.6.1 / 2.1.43.11 dentro il Printer-MIB non sono host.
  const r = checkGrounding('Leggi il toner con l\'OID 1.3.6.1.2.1.43.11.1.1.9 via SNMP.', extractEntities(ctx()));
  assert.equal(r.unknownRefs.length, 0, 'gli ottetti interni a un OID non sono IP inventati');
  // L'argine sugli IP veri NON deve allentarsi: un host estraneo resta segnalato.
  const r2 = checkGrounding('Vedo l\'OID 1.3.6.1.2.1.1 ma anche il nodo 203.0.113.7.', extractEntities(ctx()));
  assert.ok(r2.unknownRefs.some(u => u.value === '203.0.113.7'), 'l\'IP estraneo resta segnalato');
  assert.ok(!r2.unknownRefs.some(u => u.value === '1.3.6.1'), 'l\'OID non è segnalato');
});

test('checkGrounding: NON segnala l\'IP non-documentato (è nel contesto via liveFacts)', () => {
  const r = checkGrounding('Il misterioso 10.0.20.50 è da adottare.', extractEntities(ctx()));
  assert.equal(r.unknownRefs.length, 0, 'IP presente nei liveFacts → noto, non invenzione');
});

test('checkGrounding: match a parola intera (nome corto non matcha dentro un\'altra parola)', () => {
  const e = extractEntities({ devices: [{ id: 'n2', name: 'AP', ip: '', mac: '' }] });
  assert.equal(checkGrounding('La parola APPLE non è un device.', e).citations.length, 0, 'AP dentro APPLE → no');
  assert.equal(checkGrounding('L\'AP è acceso.', e).citations.length, 1, 'AP come parola → sì');
});

test('checkGrounding: input vuoti/sporchi non lanciano e tornano vuoti', () => {
  assert.deepEqual(checkGrounding('', null), { citations: [], unknownRefs: [] });
  assert.deepEqual(checkGrounding(null, undefined), { citations: [], unknownRefs: [] });
  assert.deepEqual(checkGrounding('testo', { devices: 'x', ips: 5 }), { citations: [], unknownRefs: [] });
  assert.doesNotThrow(() => extractEntities(null));
  assert.doesNotThrow(() => extractEntities({ devices: 'nope', vlans: 3, facts: 7 }));
});

// ── Il digest deve conoscere TUTTO ciò che è uscito ──────────────────────────
// Trappola «definizioni duplicate»: il contesto e il digest anti-invenzione sono
// due letture dello stesso oggetto. Quando al contesto si aggiungono reti senza
// VLAN, indirizzi di porta e VM, il digest deve seguirle — altrimenti il modello
// che cita il gateway della DMZ (dato che gli abbiamo passato NOI) si prende un
// ⚠ «riferimento non trovato»: il controllo punirebbe le risposte giuste.
test('digest: reti dichiarate, IP di porta e IP delle VM sono entità NOTE', () => {
  const ctx = {
    devices: [
      { id: 'rt1', name: 'RT-EDGE', ip: '10.10.10.1',
        ports: { list: [{ port: '2', name: 'WAN', ip: '203.0.113.7' }] } },
      { id: 'hv1', name: 'ESXi-01', ip: '10.10.10.20',
        vms: [{ name: 'DC-01', ip: '10.10.10.21', mac: 'f8:bc:12:00:00:01', vlan: 10 }] },
    ],
    vlans: [],
    networks: [{ cidr: '192.168.77.0/24', gateway: '192.168.77.1', name: 'DMZ' }],
  };
  const ent = extractEntities(ctx);
  for (const ip of ['203.0.113.7', '10.10.10.21', '192.168.77.1', '192.168.77.0']) {
    assert.ok(ent.ips.includes(ip), `IP del contesto assente dal digest: ${ip}`);
  }
  assert.ok(ent.macs.includes('f8:bc:12:00:00:01'), 'MAC della VM nel digest');
  const out = checkGrounding('Il lato WAN di RT-EDGE è 203.0.113.7 e il gateway DMZ è 192.168.77.1.', ent);
  assert.deepEqual(out.unknownRefs, [], 'nessuna falsa accusa di invenzione');
  assert.ok(out.citations.some(c => c.id === 'rt1'), 'RT-EDGE citato');
});

test('digest: un IP MAI passato al modello resta un riferimento sconosciuto', () => {
  const ent = extractEntities({ devices: [{ id: 'a', name: 'A', ip: '10.0.0.1' }], vlans: [] });
  const out = checkGrounding('Ho trovato anche 172.16.9.9 nella rete.', ent);
  assert.deepEqual(out.unknownRefs, [{ kind: 'ip', value: '172.16.9.9' }]);
});

// ── Il controllo deve conoscere TUTTO ciò che è uscito ─────────────────────
// Un IP che l'app ha MESSO nel contesto e che il digest non conosce non produce
// un buco: produce un'ACCUSA. Il modello cita correttamente un indirizzo che gli
// abbiamo dato noi e si prende un ⚠ «riferimento non trovato» — il controllo
// anti-invenzione che punisce la risposta giusta.
// ⚠️ È già successo: 'unverified' (presenza non verificabile, la sweep non
// copriva quella subnet) è nato nel contesto DOPO l'elenco delle categorie drift,
// e l'elenco non se n'è accorto per un rilascio intero.
test('extractEntities: anche gli IP/MAC dei NON VERIFICABILI sono roba nostra, non invenzioni', () => {
  const c = {
    project: { id: 3, name: 'Sede' },
    devices: [{ id: 'n1', name: 'SW-Core', ip: '10.0.20.2' }],
    facts: { drift: { unverified: [{ id: 'n9', name: 'SRV-9', ip: '10.0.99.9', mac: 'de:ad:be:ef:99:99', reason: 'subnet non coperta' }] } },
  };
  const e = extractEntities(c);
  assert.ok(e.ips.includes('10.0.99.9'), 'IP di un non-verificabile: è NEL contesto, quindi è nel digest');
  assert.ok(e.macs.includes('de:ad:be:ef:99:99'), 'e il suo MAC pure');
  const r = checkGrounding('SRV-9 (10.0.99.9) non è verificabile: la scansione non copriva quella subnet.', e);
  assert.equal(r.unknownRefs.length, 0,
    'la risposta CORRETTA non deve prendersi un «riferimento non trovato»: sarebbe il controllo che accusa sé stesso');
});

// Ogni categoria di drift che porta indirizzi deve stare nel digest: l'elenco
// delle categorie è nel modulo, e qui si prova che nessuna resti fuori.
test('extractEntities: nessuna categoria di drift con indirizzi resta fuori dal digest', () => {
  const perCategoria = {
    absent: { id: 'a', name: 'A', ip: '10.1.0.1', mac: 'aa:00:00:00:00:01' },
    undocumented: { ip: '10.1.0.2', mac: 'aa:00:00:00:00:02' },
    ipChanged: { id: 'c', name: 'C', mac: 'aa:00:00:00:00:03', from: '10.1.0.3', to: '10.1.0.4' },
    unverified: { id: 'd', name: 'D', ip: '10.1.0.5', mac: 'aa:00:00:00:00:05' },
  };
  for (const [cat, e] of Object.entries(perCategoria)) {
    const ent = extractEntities({ facts: { drift: { [cat]: [e] } } });
    for (const ip of [e.ip, e.from, e.to].filter(Boolean)) {
      assert.ok(ent.ips.includes(ip), cat + ': ' + ip + ' esce nel contesto ma il digest non lo conosce');
    }
    assert.ok(ent.macs.includes(e.mac), cat + ': il MAC esce nel contesto ma il digest non lo conosce');
  }
});

test('⭐ gli indirizzi si confrontano per CHIAVE, non per stringa (tre difetti in due righe)', () => {
  const c1 = (ip) => ({ devices: [{ id: 'n1', name: 'SW-Core', ip, mac: '' }], vlans: [] });

  // ① Zeri iniziali su un indirizzo DOCUMENTATO. '192.168.001.005' è LO STESSO
  //    indirizzo di '192.168.1.5': è deciso dentro `addrKey` (lib/cidr.js) e una
  //    prova (F1) lo pinna dal principio. Prima: né citato né segnalato, cioè
  //    silenzio su un indirizzo che è nostro.
  const a = checkGrounding('Il nodo 192.168.001.005 risponde.', extractEntities(c1('192.168.1.5')));
  assert.deepEqual(a.citations, [{ kind: 'device', id: 'n1', name: 'SW-Core' }]);
  assert.deepEqual(a.unknownRefs, []);

  // ② ⚠️ Lo stesso difetto sull'altro lato è un BUCO nel paletto #2: un indirizzo
  //    INVENTATO con uno zero davanti passava senza che nessuno lo segnalasse,
  //    perché `_validIp` lo scartava e il ciclo faceva `continue`. A valle «non
  //    ho niente da dire» non si distingue da «va bene» — un ripiego è
  //    un'affermazione.
  const b = checkGrounding('Aggiungi il server 203.000.113.250.', extractEntities(c1('10.0.0.1')));
  assert.deepEqual(b.unknownRefs, [{ kind: 'ip', value: '203.000.113.250' }]);

  // ③ E il confronto per stringa citava per PREFISSO: `text.includes('10.0.0.1')`
  //    è vero dentro '10.0.0.100', quindi il chip saltava a un ALTRO nodo. È lo
  //    stesso difetto che `_wordHit` risolve per i NOMI («AP» dentro «APPLE») e
  //    che nessuno aveva risolto per gli indirizzi.
  const c = checkGrounding('Il nodo 10.0.0.100 è giù.', extractEntities(c1('10.0.0.1')));
  assert.deepEqual(c.citations, [], 'un indirizzo che CONTIENE il nostro non è il nostro');
  assert.deepEqual(c.unknownRefs, [{ kind: 'ip', value: '10.0.0.100' }]);

  // Controprove — ciò che funzionava deve continuare a funzionare.
  assert.equal(checkGrounding('Il nodo 10.0.0.1 è giù.', extractEntities(c1('10.0.0.1'))).citations.length, 1);
  const oid = checkGrounding('Leggi l\'OID 1.3.6.1.2.1.43.11.1.1.9 via SNMP.', extractEntities(c1('10.0.0.1')));
  assert.deepEqual(oid.citations, [], 'un OID non cita un device');
  assert.deepEqual(oid.unknownRefs, [], 'un OID non è un indirizzo inventato');
  // Le maschere restano benigne anche con gli zeri davanti, perché si guarda la chiave.
  assert.deepEqual(checkGrounding('maschera 255.255.255.000', extractEntities(c1('10.0.0.1'))).unknownRefs, []);
  // Una rete non è un host, con o senza zeri.
  assert.deepEqual(checkGrounding('la rete 010.0.030.0/24', extractEntities(c1('10.0.0.1'))).unknownRefs, []);
});

test('extractEntities: le reti delle sedi e dei collegamenti sono dati veri, non invenzioni', () => {
  const ent = extractEntities({ organization: {
    sites: [{ name: 'A', subnets: ['10.9.0.0/24'] }],
    uplinks: [{ site: 'A', deliveryVlan: 835 }],
    links: [{ a: 'A', b: 'B', reach: { a: [], b: ['10.8.0.0/16'] } }],
  } });
  assert.ok(ent.ips.includes('10.9.0.0') && ent.ips.includes('10.8.0.0'));
  assert.ok(ent.vlans.includes(835));
});
