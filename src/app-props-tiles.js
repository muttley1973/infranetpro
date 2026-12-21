// ============================================================
// PROPRIETA' A RIQUADRI — il pannello di un apparato (e quello del progetto/planimetria) non e' piu' una pila di fisarmoniche: e' un RIEPILOGO di riquadri
// (le stesse aree, nello stesso ordine, per ogni tipo di apparato) e, scelto un riquadro, l'area a tutta altezza con «indietro».
//
// NON riscrive i pannelli: SPOSTA le sezioni che `_renderNodeProps` (o `_renderFloorProps`) ha appena disegnato (`<details data-section="…">`) dentro le aree. Gli elementi restano
// gli stessi, quindi campi, azioni delegate e sola lettura funzionano come prima. Una sezione sconosciuta finisce in «Caratteristiche»: non si perde niente.
// Aprire una sezione (`details.open = true`, da codice) porta alla sua area: chi la apriva prima continua a vederla.
// Testi solo con `textContent`: qui non nasce HTML da dati del progetto.
// ============================================================
import { store } from './store.js';
import { vlanPillEl } from './app-vlan-pill.js';   // la VLAN e' una pillola, ovunque
import { t } from './_bridge.js';

// Le aree, nell'ordine in cui si vedono. `sections` = le chiavi `data-section` che vi finiscono.
const AREAS = [
    { key: 'sheet', icon: 'fa-id-card', sections: [] },
    { key: 'specs', icon: 'fa-sliders', sections: ['device-patchpanel', 'device-fiberdrawer'] },
    { key: 'vm', icon: 'fa-display', sections: ['hv-vms'] },
    { key: 'net', icon: 'fa-link', sections: ['network-access', 'wireless', 'node-l3'] },
    { key: 'ports', icon: 'fa-grip', sections: ['chassis', 'layout-ports', 'floor-ports', 'stacking', 'lag-groups', 'if-health'] },
    { key: 'power', icon: 'fa-plug-circle-bolt', sections: ['power-inlets', 'pdu-input', 'pdu-power-connections', 'power-groups'] },
    { key: 'manage', icon: 'fa-gear', sections: ['integration', 'ha', 'backup', 'sensors-health', 'neighbors-health'] },
    { key: 'notes', icon: 'fa-note-sticky', sections: ['panel-skin', 'notes'] },
    { key: 'support', icon: 'fa-phone-volume', sections: ['support'] },   // in fondo: chi chiamare per questo apparato
];
// Il pannello del progetto (nessuna selezione): una sezione per area.
const FLOOR_AREAS = [
    { key: 'nets', icon: 'fa-diagram-project', sections: ['floor-nets'] },   // «Reti e VLAN»: un riquadro solo
    { key: 'rules', icon: 'fa-list-check', sections: ['floor-rules'] },
    { key: 'health', icon: 'fa-heart-pulse', sections: ['floor-health'] },
    { key: 'map', icon: 'fa-map', sections: ['floor-bgimage'] },
];
const FLOOR = '#floor';   // il «nodo» del pannello progetto in `store._propsTiles`
// I campi dell'inventario: stanno nella «Scheda», il resto della fisarmonica del tipo nelle «Caratteristiche».
const INVENTORY = ['brand', 'model', 'serialNumber', 'firmwareVer', 'status', 'warrantyUntil', 'eolDate'];
// Le voci elettriche di PDU, UPS e ATS (`data-nfield`).
const ELECTRIC = ['pduPhase', 'pduCurrentA', 'pduOutletCount', 'atsInputV', 'atsCurrentA', 'atsOutletCount'];
// Ciò che il blocco d'inventario scrive DOPO i suoi campi (quello che dichiara il DCIM, la misura vecchia, lo stato che contraddice): sta con loro.
const INVENTORY_TAIL = '.dcim-src, .prop-inv-stale, .prop-status-note';
const SHEET_TILE = ['model', 'serialNumber', 'status'];
const NET_TILE = ['ip', 'mac', 'hostname'];
const LIST_MAX = 8;   // quante voci di un elenco (reti, VLAN, macchine virtuali) scrive un riquadro, prima di «+N»

// I gruppi aperti dentro un'area che ne ha più d'uno (stato di sola vista): nascono chiusi, e restano come li si lascia.
const _openSubs = new Set();
const _areaOfSection = (key) => ([...AREAS, ...FLOOR_AREAS].find((a) => a.sections.includes(key)) || { key: 'specs' }).key;
const _title = (a) => a.title || t('ptile.' + a.key);   // le schede nate da una sezione portano il suo titolo
const _el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
// Un pulsante che sposta solo la VISTA: resta vivo anche in sola lettura (visualizzatore, Time Machine), v. app-viewer-lock.
const _nav = (cls, text) => { const b = _el('button', cls, text); b.type = 'button'; b.setAttribute('data-panel-nav', ''); return b; };
const _icon = (cls) => { const i = _el('i', 'fas ' + cls); i.setAttribute('aria-hidden', 'true'); return i; };
const _clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

/** Che cosa si vede aperto per QUESTO apparato (o per il progetto) ('' = il riepilogo). Cambiando apparato si riparte dal riepilogo. */
// Due ricordi separati: quello dell'apparato (o del progetto) e quello dei pannelli «di dentro» (porta, VM, cavo…, con `tipo:id`), così tornando
// dalla scheda di una VM o di una porta si è ancora nell'area da cui si era partiti.
const _slot = (nodeId) => (String(nodeId).includes(':') ? '_propsSubTiles' : '_propsTiles');
function _current(nodeId) {
    const st = store[_slot(nodeId)];
    return st && st.nodeId === nodeId ? st.area : '';
}

/** Per chi deve portare la persona su un campo preciso (doppio clic sul retro del rack): il prossimo disegno apre quell'area. */
export function showPropsSection(nodeId, sectionKey) { _openSubs.add(sectionKey); store._propsTiles = { nodeId, area: _areaOfSection(sectionKey) }; }
/** Lo stesso per il pannello del progetto (dalla dashboard a una rete o a una VLAN). */
export function showFloorSection(sectionKey) { showPropsSection(FLOOR, sectionKey); }

/** Per chi deve portare la persona su un elemento del pannello (un campo cambiato nella Time Machine): apre la scheda che lo contiene. */
export function revealInTiles(panel, el) {
    if (!panel || !el || !el.closest('[hidden]')) return;
    const area = el.closest('.ptile-area'), back = panel.querySelector('.ptile-back');
    if (back && !back.hidden) back.click();
    if (area) panel.querySelector('.ptile[data-area="' + area.dataset.area + '"]')?.click();
}

/** L'etichetta e il valore scritto di un campo (input o menu). */
function _field(control) {
    const group = control.closest('.prop-group, label');
    const lab = group ? (group.matches('label') ? group : group.querySelector('label')) : null;
    let label = '';
    if (lab) { const c = lab.cloneNode(true); c.querySelectorAll('input, select, textarea, option, button, a, i, svg, span[class*="cty"]').forEach((x) => x.remove()); label = _clean(c.textContent); }
    let value;
    if (control.tagName === 'SELECT') value = control.selectedIndex >= 0 && control.value !== '' ? _clean(control.options[control.selectedIndex].textContent) : '';
    else if (control.type === 'password') value = '';
    else value = _clean(control.value);
    return { label, value };
}

function _fieldRows(area, names) {
    const rows = [];
    for (const name of names) {
        const c = area.querySelector(`[data-field="${name}"]`);
        if (c) { const f = _field(c); if (f.label) rows.push([f.label, f.value || '—']); }
    }
    return rows;
}

/** I primi tre campi scritti di un'area, con la loro etichetta. */
function _firstFields(area) {
    const rows = [], seen = new Set();
    for (const c of area.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=color]):not([type=password]), select, textarea')) {
        const f = _field(c);
        if (!f.label || seen.has(f.label)) continue;
        seen.add(f.label); rows.push([f.label, f.value || '—']);
        if (rows.length === 3) break;
    }
    return rows;
}

/** Un elenco in un riquadro: una riga per voce, le stesse informazioni principali che dice la sua riga dentro l'area; oltre il tetto, «+N». */
function _listRows(items, row) {
    const all = [...items], rows = all.slice(0, LIST_MAX).map(row);
    if (all.length > LIST_MAX) rows.push([t('ptile.more', { n: all.length - LIST_MAX }), '']);
    return rows;
}
const _txt = (el, sel) => _clean((el.querySelector(sel) || {}).textContent);
// La riga di una rete: la sua VLAN (pillola: sta nel dato `data-vid` anche per le righe che continuano il blocco di quella sopra) e
// l'occupazione (testo). `—` se non ha niente da dire.
function _vlanOcc(r) {
    const v = Number(r.dataset.vid);
    const occ = _txt(r, '.net-prow-occ');
    return v || occ ? { vlan: v || null, text: occ } : '—';
}

/** Le righe di un riquadro: pochi dati veri, letti da cio' che il pannello ha gia' disegnato (mai piu' di quattro). */
function _tileRows(key, area, sections) {
    let rows = [];
    if (key === 'support') {
        const d = (sections[0] && sections[0].dataset) || {};
        if (!d.supName) return [[t('support.supplier'), '—']];
        const r = [[t('support.supplier'), d.supName], [t('support.phone'), d.supPhone || '—', 'sup-phone'], [t('support.contract'), d.supContract || '—']];
        if (d.supUntil) r.push([t('support.untilLabel'), d.supUntil, d.supWarn ? 'warn' : '']);
        return r;
    }
    if (key === 'sheet') rows = _fieldRows(area, SHEET_TILE);
    if (key === 'net') rows = _fieldRows(area, NET_TILE).slice(0, 2);
    if (key === 'specs') rows = _firstFields(area);
    if (key === 'vm') rows = _listRows(area.querySelectorAll('.vm-row'), (r) => [_txt(r, '.vm-row-name'), ((r.querySelector('.vm-row-dot') || {}).title || '—')]);
    if (!rows.length || key === 'ports' || key === 'manage') {
        for (const d of sections) {
            const sum = d.querySelector(':scope > summary');
            const prev = sum && sum.querySelector('.props-collapsible-preview, .props-count-badge');
            if (!prev || !_clean(prev.textContent)) continue;
            const c = sum.querySelector(':scope > span:first-child');
            const warn = prev.classList.contains('pl-warn') || prev.classList.contains('warn') ? 'warn' : (prev.classList.contains('pl-crit') ? 'crit' : (prev.classList.contains('clip') ? 'clip' : ''));   // clip: un testo libero, su una riga
            rows.push([_clean(c ? c.textContent : ''), _clean(prev.textContent), warn]);
        }
    }
    if (!rows.length && key === 'sheet') rows = [...area.querySelectorAll('.dcim-src-row')].map((r) => [_txt(r, '.dcim-src-k'), _txt(r, '.dcim-src-v')]);
    if (!rows.length) rows = _firstFields(area);   // un riquadro non resta muto: senza anteprime, i primi campi
    return key === 'vm' && rows.length ? rows : rows.slice(0, 4);
}

function _buildTile(a, rows, flag, onPick, dropHost) {
    const b = _nav('ptile');
    b.dataset.area = a.key;
    const head = _el('span', 'ptile-head');
    const title = _el('span', 'ptile-title', _title(a));
    if (rows.count) title.append(_el('span', 'ptile-count' + (rows.count.warn ? ' warn' : ''), rows.count.text));
    head.append(_icon(a.icon), title);
    if (flag) head.append(_el('span', 'ptile-flag', t('ptile.check')));
    head.append(_icon('fa-chevron-right'));
    b.append(head);
    // Se qualche riga ha icone a destra, le altre ne riservano il posto: il testo di tutte le righe finisce nello stesso punto.
    const anyIcons = rows.some((x) => x[3] && x[3].length);
    for (const [label, value, tone, icons] of rows) {
        const r = _el('span', 'ptile-row');
        // Una riga che nomina una VLAN porta { vlan, text }: la VLAN e' una pillola, il resto (nome, occupazione) testo accanto.
        const isV = value && typeof value === 'object';
        const v = _el('span', 'ptile-v' + (tone ? ' ' + tone : ''), isV ? '' : value);
        if (isV) { if (value.vlan != null) v.append(vlanPillEl(value.vlan, { size: 'xs' })); if (value.text) v.append(_el('span', 'ptile-vt' + (value.addr ? ' ptile-addr' : ''), value.text)); }
        if (tone === 'clip') v.title = String(isV ? value.text : value);
        for (const [cls, name] of icons || []) { const i = _el('i', cls); i.setAttribute('role', 'img'); i.setAttribute('aria-label', name); i.title = name; v.append(i); }
        if (anyIcons && !(icons && icons.length)) { const slot = _el('i', 'fas fa-fw ptile-slot'); slot.setAttribute('aria-hidden', 'true'); v.append(slot); }
        const isL = label && typeof label === 'object';
        const k = _el('span', 'ptile-k' + (tone && !value ? ' ' + tone : ''), isL ? '' : label);
        if (isL) { k.append(vlanPillEl(label.vlan, { size: 'xs' })); if (label.text) k.append(document.createTextNode(' ' + label.text)); }
        r.append(k, v);   // una riga senza valore (il conteggio) porta lei il colore
        b.append(r);
    }
    // La zona «VM» dell'host riceve un apparato trascinato anche quando e' solo un riquadro.
    if (dropHost) { b.setAttribute('data-vm-dropzone', ''); b.setAttribute('data-host-id', dropHost); b.append(_el('span', 'ptile-hint vm-import-dz', t('hv.vmImportHint'))); }
    b.addEventListener('click', onPick);
    return b;
}

/** Una pillola che porta alla «Scheda». */
function _sheetPill(cls, text, style) {
    const b = _nav(cls, text);
    if (style) b.style.cssText = style;
    b.dataset.ptile = 'sheet';
    return b;
}

/**
 * Le pillole di «Identita' rilevata» salgono sotto il nome dell'apparato, piccole e cliccabili: con che cosa e' stato riconosciuto (SNMP, LAG, trunk,
 * servizi), con quanta sicurezza e il suggerimento sul produttore dal MAC. «SNMP confermato» non si ripete se c'e' gia' la pillola «SNMP». Nel riquadro
 * restano solo gli avvisi. @returns {HTMLElement|null}
 */
function _headerPills(identity) {
    const row = identity.firstElementChild;
    if (!row) return null;
    const out = _el('div', 'ptile-pills');
    const hasSnmp = !!row.querySelector('button[data-goto="integration"]');
    const label = _clean(t('pnl.node.detectedIdentity'));
    out.setAttribute('role', 'group');
    out.setAttribute('aria-label', label);
    for (const el of [...row.children]) {
        const text = _clean(el.textContent), vendor = el.querySelector('strong');
        el.remove();
        if (vendor) {   // il suggerimento sul produttore, in corto: la frase intera resta nel suggerimento al passaggio
            const pill = _sheetPill('id-badge id-badge-info', 'OUI: ' + _clean(vendor.textContent));
            pill.dataset.tip = text;
            out.append(pill);
        }
        else if (text === label || text === '|') continue;
        else if (el.classList.contains('id-badge')) out.append(el);   // SNMP, LAG, Trunk, servizi: il clic porta dove si leggono
        else if (!(hasSnmp && /\bSNMP\b/i.test(text))) out.append(_sheetPill('id-badge', text, el.style.cssText));   // origine e sicurezza
    }
    row.remove();
    return out.childElementCount ? out : null;
}

/**
 * I gruppi del RETRO ancora vuoti (console, USB, rete, ventole, moduli, altre porte) occupavano uno schermo di «nessuno … / + aggiungi»: diventano un solo
 * pulsante che li mostra. Chi ha gia' qualcosa di dichiarato resta com'era; una volta mostrati restano mostrati per quell'apparato.
 */
function _foldEmptyRear(box, nodeId) {
    if (store._propsRearShown === nodeId) return;
    const folded = [];
    for (const btn of box.querySelectorAll('[data-act="rear-item-add"]')) {
        const empty = btn.previousElementSibling, title = empty && empty.previousElementSibling;
        if (empty && title && empty.classList.contains('pwg-empty') && title.classList.contains('pwi-by')) folded.push(title, empty, btn);
    }
    if (folded.length < 6) return;   // con un gruppo solo vuoto non c'e' niente da raccogliere
    const more = _nav('pwg-add ptile-more');
    more.append(_icon('fa-plus'), _el('span', '', ' ' + t('ptile.rearMore')));
    for (const e of folded) e.classList.add('ptile-hidden');
    folded[0].before(more);
    more.addEventListener('click', () => { store._propsRearShown = nodeId; more.remove(); for (const e of folded) e.classList.remove('ptile-hidden'); });
}

/**
 * Riordina il pannello appena disegnato. `nodeId` = l'apparato; il pannello resta com'e' se non ci sono sezioni (stanze, piani)
 * o dove non c'e' un DOM vero (i test con lo stub).
 */
export function applyPropsTiles(panel, nodeId) {
    if (!panel || typeof HTMLElement !== 'function' || !(panel instanceof HTMLElement)) return;
    const children = [...panel.children];
    const first = children.findIndex((c) => c.tagName === 'DETAILS');
    if (first < 0) return;

    const boxes = new Map(AREAS.map((a) => { const d = _el('div', 'ptile-area'); d.dataset.area = a.key; d.hidden = true; return [a.key, d]; }));
    const secs = new Map(AREAS.map((a) => [a.key, []]));
    const take = (key, el) => { boxes.get(key).append(el); if (el.tagName === 'DETAILS') secs.get(key).push(el); };

    // ── Sopra la prima sezione: intestazione, «identita' rilevata», ripiano, nome/dimensione/posizione/colore ──
    const fields = _el('div', 'ptile-fields');
    // Il ripiano (cosa ci sta sopra, ed e' dove si rilascia un apparato trascinato) e «sta sul ripiano…» restano blocchi a se', a tutta larghezza.
    const shelf = _el('div', 'ptile-shelf');
    let identity = null;
    for (const c of children.slice(0, first)) {
        if (c.classList.contains('props-selected-title')) continue;
        if (c.classList.contains('shelf-section') || c.classList.contains('shelf-where')) shelf.append(c);
        else if (c.classList.contains('prop-group')) {
            fields.append(c);
            // il colore: resta il campione (col nome come suggerimento), la scritta occupava una riga intera
            const color = c.querySelector('input[type=color]');
            if (color) { c.classList.add('ptile-color'); const lab = c.querySelector('label > span'); if (lab) { color.title = _clean(lab.textContent); color.setAttribute('aria-label', color.title); } }
        }
        else if (!identity && !c.querySelector('input, select, textarea')) identity = c;
    }

    const flagged = !!(identity && identity.querySelector('[data-act="adopt-retype"], .fa-triangle-exclamation'));
    const pills = identity ? _headerPills(identity) : null;
    if (identity && !identity.childElementCount) { identity.remove(); identity = null; }

    // ── Le sezioni (e cio' che le segue: lo stato letto via SNMP, il bottone d'importazione) ──
    let lastKey = 'specs';
    for (const c of children.slice(first)) {
        if (c.tagName === 'DL') { c.classList.add('ptile-hidden'); continue; }
        if (c.classList.contains('dcim-box')) { take('sheet', c); continue; }   // ciò che dichiara il DCIM è «Scheda»
        if (c.tagName !== 'DETAILS') {
            const host = secs.get('manage').find((d) => d.dataset.section === 'integration') || boxes.get(lastKey).querySelector(':scope > details:last-of-type');
            if (host) (host.querySelector(':scope > .props-collapsible-body') || host).append(c); else take(lastKey, c);
            continue;
        }
        const key = c.dataset.section || '';
        // La fisarmonica del TIPO porta davanti i campi d'inventario: quelli vanno nella «Scheda».
        if (/^device-/.test(key) && !AREAS.some((a) => a.sections.includes(key))) {
            const body = c.querySelector(':scope > .props-collapsible-body') || c;
            const rows = [...body.children].filter((x) => x.tagName !== 'SUMMARY');
            let last = -1;
            rows.forEach((row, i) => { if (INVENTORY.some((f) => row.querySelector(`[data-field="${f}"]`))) last = i; });
            if (last >= 0) {
                const sheet = _el('div', 'ptile-sheet');
                const tail = (i) => !!rows[i] && (rows[i].matches(INVENTORY_TAIL) || (rows[i].matches('.prop-notes-header') && !!rows[i + 1] && rows[i + 1].matches('.dcim-src')));
                while (tail(last + 1)) last++;
                rows.slice(0, last + 1).forEach((row) => sheet.append(row));
                boxes.get('sheet').append(sheet);
            }
            // Le sezioni ANNIDATE nella fisarmonica del tipo (le macchine virtuali; le prese e l'ingresso di PDU/UPS) vanno nella loro area.
            for (const nested of [...body.querySelectorAll('details[data-section]')]) {
                const area = _areaOfSection(nested.dataset.section);
                if (area !== 'specs') take(area, nested);
            }
            // PDU, UPS e ATS: le voci elettriche sono «Alimentazione».
            for (const row of [...body.children]) if (ELECTRIC.some((f) => row.querySelector(`:scope [data-nfield="${f}"]`))) take('power', row);
            if (body.querySelector('input, select, textarea, button')) { lastKey = 'specs'; take('specs', c); }
            else { c.remove(); lastKey = 'sheet'; }
            continue;
        }
        lastKey = _areaOfSection(key);
        take(lastKey, c);
    }
    if (identity) boxes.get('sheet').prepend(identity);
    _foldEmptyRear(boxes.get('power'), nodeId);

    _mount(panel, {
        nodeId, areas: AREAS, boxes, secs, pills, tops: [fields, shelf],
        rows: (key, area, sections) => _tileRows(key, area, sections),
        flag: (key) => key === 'sheet' && flagged,
        drop: (key) => (key === 'vm' ? nodeId : ''),
    });
}

/** La riga chiusa di un gruppo dice che cosa c'è dentro: chi non ha già un'anteprima riceve la scelta spuntata o i primi valori scritti. */
function _rowInfo(d) {
    const sum = d.querySelector(':scope > summary');
    if (!sum || sum.querySelector('.props-collapsible-preview, .props-count-badge')) return;
    const picked = d.querySelector('input[type=radio]:checked');
    const text = picked ? _clean((picked.closest('label') || {}).textContent) : _firstFields(d).map((r) => r[1]).filter((v) => v !== '—').slice(0, 2).join(' · ');
    const info = _el('span', 'props-collapsible-preview', text || '—');
    const chevron = sum.querySelector('.props-collapsible-chevron');
    if (chevron) chevron.before(info); else sum.append(info);
}

/**
 * Riepilogo, barra «indietro» e aree, da aree gia' riempite. `tops` = i blocchi che stanno sopra i riquadri e spariscono dentro un'area;
 * `rows`/`flag`/`drop` dicono che cosa scrive ogni riquadro, se va segnalato e se e' una zona di rilascio.
 */
function _mount(panel, { nodeId, areas, boxes, secs, tops = [], pills = null, rows, flag = () => false, drop = () => '' }) {
    const home = _el('div', 'ptile-home');
    const bar = _el('div', 'ptile-bar');
    const back = _nav('ptile-back'); back.setAttribute('aria-label', t('ptile.back')); back.title = t('ptile.back'); back.append(_icon('fa-arrow-left'));
    // «Indietro» sta in testata, grande, accanto all'icona; la testata resta in cima mentre l'area scorre.
    const title = panel.querySelector(':scope > .props-selected-title');
    if (title) title.prepend(back); else bar.append(back);
    const present = areas.filter((a) => boxes.get(a.key).childElementCount);
    // La riga del titolo di un'area: il nome, e a destra il comando che vale per TUTTA l'area («Cancella tutte»).
    const barTitle = _el('span', 'ptile-bar-title');
    bar.append(barTitle);
    const actions = [];
    for (const a of present) for (const b of boxes.get(a.key).querySelectorAll('[data-bar-action]')) {
        const holder = b.parentElement;
        actions.push([a.key, b]); bar.append(b);
        if (!holder.childElementCount) holder.remove();
    }

    // Dentro i riquadri l'apertura la decide la vista: le sezioni non scrivono più la preferenza salvata (chiudere una sezione nascosta la ricordava
    // «chiusa», e per esempio la «Lettura dal vivo» di una porta smetteva di partire).
    for (const a of present) for (const d of secs.get(a.key)) d.removeAttribute('data-toggle');
    // Più gruppi nella stessa area = righe che si aprono; uno solo = sempre aperto.
    const collapsible = (a) => secs.get(a.key).length > 1;
    for (const a of present) if (collapsible(a)) for (const d of secs.get(a.key)) _rowInfo(d);

    const scroller = panel.parentElement;
    const show = (key, scrollTop) => {
        const area = present.some((a) => a.key === key) ? key : '';
        store[_slot(nodeId)] = { nodeId, area };
        home.hidden = !!area; bar.hidden = back.hidden = !area;
        for (const e of tops) e.hidden = !!area;   // dentro un'area lo spazio e' tutto suo
        if (title) title.classList.toggle('ptile-in', !!area);
        barTitle.textContent = area ? _title(present.find((a) => a.key === area)) : '';
        for (const [key, b] of actions) b.hidden = key !== area;
        for (const a of present) {
            const on = a.key === area;
            boxes.get(a.key).hidden = !on;
            // nascosta = chiusa: cosi' `details.open = true` da codice e' sempre un cambio, e porta qui
            for (const d of secs.get(a.key)) { const want = on && (!collapsible(a) || _openSubs.has(d.dataset.section)); if (d.open !== want) d.open = want; }
        }
        if (scrollTop && scroller) scroller.scrollTop = 0;
    };

    const current = _current(nodeId);
    for (const a of present) {
        home.append(_buildTile(a, rows(a.key, boxes.get(a.key), secs.get(a.key)), flag(a.key), () => show(a.key, true), drop(a.key)));
        const own = secs.get(a.key);
        if (own.length === 1 && boxes.get(a.key).childElementCount === 1) boxes.get(a.key).classList.add('solo');
    }
    back.addEventListener('click', () => show('', true));

    panel.append(...tops, home, bar);
    if (pills) {
        if (title) title.after(pills); else panel.prepend(pills);
        for (const b of pills.querySelectorAll('[data-ptile]')) b.addEventListener('click', () => show(b.dataset.ptile, true));
    }
    for (const a of present) panel.append(boxes.get(a.key));
    for (const a of present) for (const d of secs.get(a.key)) d.addEventListener('toggle', () => {
        if (!d.isConnected) return;
        const here = _current(nodeId) === a.key;
        if (here || d.open) { if (d.open) _openSubs.add(d.dataset.section); else _openSubs.delete(d.dataset.section); }
        if (!here && d.open) show(a.key, false);
    });
    show(current, false);
}

/** Che cosa dice un riquadro del progetto: le prime reti con la loro occupazione, le prime VLAN col nome, mappa e griglia. */
function _floorRows(key, area, sections) {
    const rows = [];
    if (key === 'nets') {
        // una riga per rete: CIDR a sinistra; a destra la sua VLAN e l'occupazione. Dopo le reti, le VLAN che non ne hanno (solo L2).
        const items = [...area.querySelectorAll('.net-prow')];
        rows.push(..._listRows(items, (r) => {
            if (r.classList.contains('vlan-prow')) {
                const icons = [...r.querySelectorAll('.vlan-prow-roles i')].map((i) => [i.className, i.getAttribute('aria-label') || '']);
                return [{ vlan: r.dataset.vid, text: _txt(r, '.vlan-prow-name') }, '', '', icons];
            }
            return [_txt(r, '.net-prow-cidr'), _vlanOcc(r), r.classList.contains('clash') ? 'warn' : ''];
        }));
        // il NUMERO di reti e di VLAN sta nel titolo del riquadro, con gli eventuali conflitti
        const sec = sections[0];
        if (sec) {
            const prev = sec.querySelector(':scope > summary .props-collapsible-preview');
            const conf = prev && prev.classList.contains('warn') ? /·\s*([^·]*)$/.exec(_clean(prev.textContent)) : null;
            rows.count = { text: sec.dataset.nets + ' · ' + sec.dataset.vlans + ' VLAN' + (conf ? ' · ' + conf[1] : ''), warn: !!conf };
        }
        return rows;
    } else if (key === 'rules') {
        // una riga per regola: il nome a sinistra, sì/no a destra
        for (const r of area.querySelectorAll('.rules-row')) {
            const c = r.querySelector('input[type="checkbox"]');
            if (c) rows.push([_txt(r, '.rules-lb b'), t(c.checked ? 'ptile.yes' : 'ptile.no')]);
        }
        return rows;
    } else if (key === 'map') {
        const img = area.querySelector('summary .props-collapsible-preview');
        if (img) rows.push([t('ptile.mapImage'), _clean(img.textContent)]);
        for (const [sel, label] of [['floor-grid', 'floor.grid'], ['abbrev-names', 'f.abbrevNames']]) {
            const c = area.querySelector(`[data-change="${sel}"]`);
            if (c) rows.push([t(label), t(c.checked ? 'ptile.yes' : 'ptile.no')]);
        }
        return rows;
    }
    // l'anteprima della sezione: il riassunto (le soglie, regole…) resta la prima riga
    for (const d of sections) {
        const prev = d.querySelector(':scope > summary .props-collapsible-preview');
        const text = prev ? _clean(prev.textContent) : '';
        if (!text) continue;
        const warn = prev.classList.contains('warn');
        rows.unshift([text, '', warn ? 'warn' : '']);
    }
    return rows;
}

/** Il pannello del progetto/planimetria: le sue sezioni diventano riquadri e aree. Fermo dove non c'e' un DOM vero. */
export function applyFloorTiles(panel) {
    if (!panel || typeof HTMLElement !== 'function' || !(panel instanceof HTMLElement)) return;
    const sections = [...panel.children].filter((c) => c.tagName === 'DETAILS');
    if (!sections.length) return;
    const boxes = new Map(FLOOR_AREAS.map((a) => { const d = _el('div', 'ptile-area'); d.dataset.area = a.key; d.hidden = true; return [a.key, d]; }));
    const secs = new Map(FLOOR_AREAS.map((a) => [a.key, []]));
    for (const d of sections) {
        const a = FLOOR_AREAS.find((x) => x.sections.includes(d.dataset.section));
        if (a) { boxes.get(a.key).append(d); secs.get(a.key).push(d); }   // una sezione che non ha un'area resta dov'e': non si perde
    }
    _mount(panel, { nodeId: FLOOR, areas: FLOOR_AREAS, boxes, secs, rows: _floorRows });
}

// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// GLI ALTRI PANNELLI (cavo, associazione wireless, porta, macchina virtuale, presa PDU, stanza e piano): le stesse schede.
// Ogni sezione diventa una scheda col suo titolo e la sua icona; ciò che sta sopra le sezioni forma la prima («Collegamento», «Porta»).
// Avvisi e «Modifica» restano sempre in vista: spiegano perché un campo è fermo.
// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const MAIN = { link: { key: 'link', icon: 'fa-link' }, port: { key: 'port', icon: 'fa-ethernet' }, 'pdu-outlet': { key: 'outlet', icon: 'fa-plug' } };
// Stanze e piani non hanno sezioni: i campi si raggruppano per quello che scrivono. Il nome resta in cima.
const STRUCT = [
    { key: 'look', icon: 'fa-palette', claim: (c) => !!c.querySelector('[data-nfield="fontSize"], [data-nfield="color"], [data-nfield="opacity"]') },
    { key: 'size', icon: 'fa-up-right-and-down-left-from-center', claim: (c) => !!c.querySelector('[data-nfield="w"], [data-nfield="h"], [data-act="room-lock-toggle"]') },
    { key: 'note', icon: 'fa-note-sticky', claim: (c) => !!c.querySelector('[data-nfield="notes"]') },
];
const _staInVista = (c) => c.matches('.link-verify-banner, .vm-hint, .pdu-port-model-note, .props-readonly-note, button.pwg-add') || !!c.querySelector(':scope > [data-act="link-promote"], :scope > * > [data-act="link-promote"]');

/** Le righe di una scheda di pannello: il modo scelto, poi i primi campi SCRITTI con la loro etichetta; se sono tutti vuoti, le etichette col trattino. */
function _panelRows(box, d) {
    const rows = [], vuote = [];
    // Un avviso (modulo e cavo che non coincidono, velocità fuori norma) si legge già sulla scheda, non solo dentro.
    for (const a of box.querySelectorAll('.cable-validate-txt > b, .prop-hint.warn')) rows.push([_clean(a.textContent), '', 'warn']);
    const mode = box.querySelector('[data-mode].soft');
    if (mode) rows.push([t('cable.portMode'), _clean(mode.textContent)]);
    const snmp = box.querySelector('.snmp-bar');
    const letto = snmp ? _clean(snmp.textContent) : '';
    if (/^SNMP/.test(letto)) rows.push(['SNMP', letto.replace(/^SNMP\s*/, '')]);   // la stessa barra la usa anche l'import NetBox
    for (const g of box.querySelectorAll('.prop-group')) {
        if (rows.length >= 4) break;
        const control = g.querySelector('input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=color]):not([type=password]):not([type=range]), select, textarea');
        const lab = g.querySelector('label');
        let label = '', value = '';
        if (control) ({ label, value } = _field(control));
        else if (lab && g.querySelector('.link-state-badges')) { label = _clean(lab.textContent); value = [...g.querySelectorAll('.link-state-badges > *')].map((e) => _clean(e.textContent)).filter(Boolean).join(' · '); }
        if (!label || value === store.selId || rows.some((r) => r[0] === label)) continue;   // l'identificativo interno non è un'informazione
        if (value) rows.push([label, value]); else if (control) vuote.push([label, '—']);
    }
    if (!rows.length) rows.push(...vuote.slice(0, 3));
    // L'anteprima della sezione sta in testa; un «vuoto» detto sopra dei campi compilati invece si tace.
    const sum = d && d.querySelector(':scope > summary .props-collapsible-preview:not(.cable-warn-pill)');
    const text = sum ? _clean(sum.textContent) : '';
    if (text && !(sum.classList.contains('muted') && rows.length)) rows.unshift([text, '']);
    if (!rows.length) {
        const body = d ? d.querySelector(':scope > .props-collapsible-body') : box;
        const detto = _clean(body && body.textContent);
        if (detto) rows.push([detto.length > 70 ? detto.slice(0, 69) + '…' : detto, '']);
    }
    return rows.slice(0, 5);
}

/**
 * Riordina in schede un pannello che non è quello di un apparato. `scope` = 'link' | 'port' | 'pdu-outlet' | 'vm' | 'node' (stanza, piano);
 * `id` = che cosa si sta guardando (cambiando si riparte dal riepilogo). Se il pannello è già a schede, o non c'è niente da raccogliere, non fa nulla.
 */
export function applyPanelTiles(panel, scope, id) {
    if (!panel || typeof HTMLElement !== 'function' || !(panel instanceof HTMLElement)) return;
    if (panel.querySelector(':scope > .ptile-home')) return;
    const nodeId = scope + ':' + id;
    const areas = [], boxes = new Map(), secs = new Map();
    const box = (a) => {
        if (!boxes.has(a.key)) {
            const d = _el('div', 'ptile-area'); d.dataset.area = a.key; d.hidden = true;
            boxes.set(a.key, d); secs.set(a.key, []); areas.push(a);
        }
        return boxes.get(a.key);
    };
    const top = _el('div', 'ptile-shelf');   // ciò che resta sopra le schede, e sparisce dentro un'area
    let last = null;
    for (const c of [...panel.children]) {
        if (c.classList.contains('props-selected-title')) continue;
        if (c.tagName === 'DETAILS') {
            const span = c.querySelector(':scope > summary > span');
            const icon = span && span.querySelector('i');
            const key = c.dataset.section || 'sec-' + areas.length;
            box({ key, icon: ((icon && icon.className.match(/fa-(?!solid)[a-z0-9-]+/)) || ['fa-sliders'])[0], title: _clean(span && span.textContent) || t('ptile.specs') }).append(c);
            secs.get(key).push(c);
            last = c;
        } else if (_staInVista(c)) continue;
        else if (last) (last.querySelector(':scope > .props-collapsible-body') || last).append(c);
        else if (MAIN[scope]) box(MAIN[scope]).append(c);
        else if (scope === 'node') { const g = STRUCT.find((x) => x.claim(c)); if (g) box(g).append(c); else if (!c.classList.contains('prop-notes-header')) top.append(c); else c.remove(); }
    }
    if (!areas.length) return;
    // Scegliendo un altro tratto dallo stesso percorso fisico si resta nel percorso.
    const prev = store._propsSubTiles;
    if (scope === 'link' && prev && prev.area === 'link-physical-path' && String(prev.nodeId).startsWith('link:') && prev.nodeId !== nodeId
        && boxes.get('link-physical-path')?.querySelector('[data-seglink="' + CSS.escape(String(prev.nodeId).slice(5)) + '"]')) store._propsSubTiles = { nodeId, area: prev.area };
    _mount(panel, {
        nodeId, areas, boxes, secs, tops: top.childElementCount ? [top] : [],
        rows: (key, area, sections) => _panelRows(area, sections[0]),
        flag: (key) => !!boxes.get(key).querySelector('.fa-triangle-exclamation'),
    });
}
