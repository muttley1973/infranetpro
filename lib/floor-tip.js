/* ============================================================
   InfraNet Pro — lib/floor-tip.js
   La scheda che compare fermando il puntatore su un apparato della planimetria.

   PERCHE' ESISTE
   Sulla mappa un apparato e' un'icona e due righe di etichetta: per sapere a
   quale presa e' collegato, che indirizzo ha, se la Verifica lo ha trovato, si
   apriva il pannello — a ogni passaggio. La scheda dice quelle quattro cose al
   passaggio del puntatore, senza cambiare selezione e senza nessuna scrittura.

   I PALETTI
   · SOLO LETTURA di cio' che il progetto sa gia': niente campo nuovo, niente
     verdetto nuovo. Un dato che non c'e' NON compare (mai un «—» che sembri una
     lettura, mai uno zero al posto di «non letto»).
   · NIENTE «ONLINE» INVENTATO: lo stato si dice solo quando qualcosa l'ha
     misurato (la Verifica, il poll SNMP). Senza misura la riga di stato manca.
   · L'ALTRO CAPO DEL CAVO si cerca SOLO tra le porte collegate, passando oltre
     i passivi (presa a muro, patch panel) fino al primo apparato vero: e' il
     «a quale porta dello switch sono attaccato» che prima si ricostruiva a mano.

   PURA: nessun DOM, nessun i18n, nessun accesso a TYPES o allo stato. Le parole
   arrivano gia' localizzate dal chiamante e gli accessi al progetto sono
   funzioni passate in `ctx`, cosi' la lib si prova con quattro oggetti finti.
   ============================================================ */
(function (root, factory) {
    if (typeof module !== 'undefined' && module.exports) module.exports = factory();
    else Object.assign(root, factory());
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    function _str(v) { return v == null ? '' : String(v).trim(); }

    // Quante porte al massimo si visitano cercando l'altro capo. Un cavo che non
    // si chiude (o un anello di passivi) non deve tenere impegnato il puntatore.
    const MAX_VISITED = 200;

    /**
     * Le porte degli apparati veri («non passivi») raggiunte dai cavi che partono
     * dalle porte `startPids`, attraversando i passivi.
     *
     * @param {string[]} startPids  porte dell'apparato da cui si parte
     * @param {object} ctx
     * @param {(pid:string)=>object[]} ctx.linksForPort   cavi che toccano la porta
     * @param {(link:object, pid:string)=>string[]} ctx.adjacent  porte «dall'altro lato» di quel cavo
     * @param {(pid:string)=>(object|null)} ctx.nodeOfPort  l'apparato a cui la porta appartiene
     * @param {(node:object)=>boolean} ctx.isPassive        presa a muro, patch panel, cassetto…
     * @param {string} selfId  l'apparato di partenza (mai il proprio capo)
     * @returns {{pid:string, node:object}[]} in ordine di scoperta, senza doppioni
     */
    function farEnds(startPids, ctx, selfId) {
        const out = [];
        const seen = new Set(startPids);
        const queue = startPids.slice();
        let visited = 0;
        while (queue.length && visited < MAX_VISITED) {
            const pid = queue.shift();
            visited++;
            for (const link of ctx.linksForPort(pid) || []) {
                for (const adj of ctx.adjacent(link, pid) || []) {
                    if (seen.has(adj)) continue;
                    seen.add(adj);
                    const node = ctx.nodeOfPort(adj);
                    if (!node || node.id === selfId) continue;
                    if (ctx.isPassive(node)) queue.push(adj);   // si prosegue oltre il passivo
                    else out.push({ pid: adj, node });
                }
            }
        }
        return out;
    }

    // Marca e modello su UNA riga: se il modello comincia gia' con la marca
    // («Cisco C9200» con marca «Cisco») non si ripete — «Cisco Cisco C9200» e'
    // un'etichetta che nessuno ha scritto.
    function _hardware(brand, model) {
        const b = _str(brand), m = _str(model);
        if (b && m && m.toLowerCase().startsWith(b.toLowerCase())) return m;
        return [b, m].filter(Boolean).join(' ');
    }

    const STATE_KINDS = ['ok', 'warn', 'bad', 'muted'];
    const MAX_PEERS = 2;

    /**
     * Cosa scrive la scheda, in forma neutra (il chiamante la disegna).
     *
     * @param {object} info
     * @param {string} info.name      nome (dichiarato o derivato) — il titolo
     * @param {string} info.typeName  tipo gia' localizzato
     * @param {string} [info.brand]   marca (gia' ripulita dai segnaposto)
     * @param {string} [info.model]
     * @param {string} [info.ip]  @param {string} [info.ip6]  @param {string} [info.mac]
     * @param {string} [info.user]    l'utente assegnato (dichiarato nel progetto)
     * @param {string} [info.vlan]    etichetta VLAN gia' pronta, o '' se non c'e'
     * @param {{name:string, port:string}[]} [info.peers]  l'altro capo dei cavi
     * @param {{kind:string, word:string, why?:string}|null} [info.state]
     * @returns {{title:string, sub:string[], rows:{key:string,value:string}[],
     *   peers:{name:string,port:string}[], more:number,
     *   state:({kind:string,word:string,why:string}|null)}}
     */
    function floorTipModel(info) {
        const i = info || {};
        const addr = _str(i.ip) || _str(i.ip6);
        const typeName = _str(i.typeName);
        const title = _str(i.name) || typeName || addr;

        // Il tipo non si ripete se il titolo lo dice gia' (nome derivato «PC-Dell»
        // sta accanto a «PC / Workstation», un nome «Webcam» no).
        const sub = [];
        if (typeName && typeName.toLowerCase() !== title.toLowerCase()) sub.push(typeName);
        const hw = _hardware(i.brand, i.model);
        if (hw && hw.toLowerCase() !== title.toLowerCase()) sub.push(hw);

        // Solo cio' che c'e'. Un campo vuoto non diventa una riga. L'utente assegnato
        // viene PRIMA: e' la risposta a «di chi e'?», che l'indirizzo non da'.
        const rows = [];
        if (_str(i.user)) rows.push({ key: 'user', value: _str(i.user) });
        if (addr) rows.push({ key: 'ip', value: addr });
        if (_str(i.mac)) rows.push({ key: 'mac', value: _str(i.mac) });
        if (_str(i.vlan)) rows.push({ key: 'vlan', value: _str(i.vlan) });

        // L'altro capo: senza doppioni (due cavi paralleli verso lo stesso switch
        // sono UNA riga se la porta e' la stessa), le prime due e «+N».
        const seen = new Set();
        const peers = [];
        for (const p of Array.isArray(i.peers) ? i.peers : []) {
            const name = _str(p && p.name);
            if (!name) continue;
            const port = _str(p && p.port);
            const k = name + '\u0000' + port;
            if (seen.has(k)) continue;
            seen.add(k);
            peers.push({ name, port });
        }

        const st = i.state;
        const state = (st && STATE_KINDS.includes(st.kind) && _str(st.word))
            ? { kind: st.kind, word: _str(st.word), why: _str(st.why) }
            : null;

        return {
            title, sub, rows,
            peers: peers.slice(0, MAX_PEERS),
            more: Math.max(0, peers.length - MAX_PEERS),
            state,
        };
    }

    return { farEnds, floorTipModel };
}));
