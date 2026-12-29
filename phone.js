/* La pagina per telefono (/m): cercare, scorrere rack e porte, vedere il percorso di un cavo. SOLA LETTURA: non scrive niente.
   I dati arrivano già composti dal server (lib/phone-view.js). Il testo si scrive sempre come testo, mai come HTML. */
(function () {
  'use strict';

  const tr = (key, vars) => window.t(key, vars);
  const $ = (id) => document.getElementById(id);
  const FULL_KEY = 'infranet.phone.full';
  const PROJECT_KEY = 'infranet.phone.project';
  const GRADES = ['derived', 'measured', 'declared'];

  let projects = [];
  let model = null;        // il progetto aperto
  let cablesAt = new Map();   // porta → cavi che la attraversano
  let query = '';
  let depth = 0;           // quante viste si possono chiudere con «indietro»
  let loadedAt = 0;
  let note = null;         // che cosa dice il QR appena inquadrato: { hash, text, bad }, finché si guarda quella vista
  let power = null;        // la risposta di un QR di alimentazione (vista «w»): non sta nel modello del progetto

  // ── piccoli mattoni ────────────────────────────────────────────────────────
  function el(tag, attrs, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'go') node.addEventListener('click', () => go(v));
      else if (k === 'on') node.addEventListener(v[0], v[1]);
      else node.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false && kid !== '') node.append(kid.nodeType ? kid : String(kid));
    return node;
  }
  const icon = (name) => el('i', { class: 'fas ' + name, 'aria-hidden': 'true' });
  // Le parole sono quelle di InfraNet (cty.*): «Non dichiarato» quando non c'è niente da sostenere.
  const certName = (grade) => (grade ? tr('cty.' + grade) : tr('phone.notDeclared'));
  const sign = (grade, text) => el('span', { class: 'g ' + (grade || 'none'), title: text ? null : certName(grade) },
    el('i', { class: 'm ' + (grade || 'none') }), text);
  const row = (hash, lead, main, sub, tail, dim) => el('button', { type: 'button', class: 'li', go: hash },
    lead != null ? el('span', { class: 'n' }, lead) : null,
    el('span', { class: 't' }, el('b', { class: dim ? 'dim' : null }, main), sub ? el('small', null, sub) : null),
    tail || null,
    el('i', { class: 'fas fa-chevron-right go', 'aria-hidden': 'true' }));
  const join = (...parts) => parts.filter(Boolean).join(' · ');

  // ── nomi ───────────────────────────────────────────────────────────────────
  const portOf = (pid) => model.ports[pid];
  const nodeOf = (pid) => model.nodes[portOf(pid).nid];
  const portName = (pid) => portOf(pid).ifn || tr('phone.portN', { n: portOf(pid).tag });
  /** «SW3 · Gi1/0/24», oppure il solo nome per una presa o un apparato a una porta. */
  function endName(pid) {
    const n = nodeOf(pid);
    return n.outlet || n.ports.length < 2 ? n.name : join(n.name, portName(pid));
  }
  const place = (n) => (n.outlet ? join(n.name, n.room) : n.name);
  const rackName = (id) => (model.racks.find((r) => r.id === id) || {}).name || '';

  /** Il percorso di un cavo, girato perché cominci dallo switch (o dal primo apparato attivo) se c'è. */
  function oriented(cable) {
    const ends = [cable.path[0], cable.path[cable.path.length - 1]];
    const score = (pid) => (nodeOf(pid).type === 'switch' ? 2 : nodeOf(pid).active ? 1 : 0);
    return score(ends[1]) > score(ends[0])
      ? { path: cable.path.slice().reverse(), steps: cable.steps.slice().reverse() }
      : cable;
  }
  /** Il grado di un cavo intero: vale il suo tratto meno sicuro. */
  const weakest = (cable) => GRADES.find((g) => cable.steps.some((s) => s.grade === g)) || '';

  // ── viste ──────────────────────────────────────────────────────────────────
  function freeSwitchPorts(n) {
    return n.type === 'switch' ? n.ports.filter((pid) => portOf(pid).free && !portOf(pid).suspect) : [];
  }

  function portRow(pid) {
    const n = nodeOf(pid), p = portOf(pid);
    const cable = (cablesAt.get(pid) || [])[0];
    const lead = p.tag;
    if (!cable) {
      const sw = n.type === 'switch';
      const main = p.suspect ? tr('phone.activeNoCable') : sw ? tr('phone.free') : tr('phone.noCable');
      const sub = join(p.ifn, p.suspect ? tr('phone.activeNoCableSub') : sw ? (n.read ? '' : tr('phone.notRead')) : tr('phone.notFree'));
      return row('p/' + encodeURIComponent(pid), lead, main, sub, sign(''), true);
    }
    const way = oriented(cable);
    const first = way.path[0], last = way.path[way.path.length - 1];
    const through = way.path.slice(1, -1).filter((x) => x !== pid).map((x) => (nodeOf(x).outlet ? place(nodeOf(x)) : endName(x)));
    let main, sub;
    if (pid === first) { main = place(nodeOf(last)); sub = join(p.ifn, ...through); }
    else if (pid === last) { main = endName(first); sub = join(p.ifn, ...through); }
    else {
      // un passante: in grande lo switch (o l'apparato) che lo serve, sotto dove va
      const outlet = way.path.find((x) => nodeOf(x).outlet && x !== pid && x !== last);
      main = nodeOf(first).active ? endName(first) : tr('phone.noSwitch');
      sub = join(outlet ? place(nodeOf(outlet)) : '', place(nodeOf(last)));
    }
    const lag = p.lag || (nodeOf(first).active ? portOf(first).lag : '');
    return row('p/' + encodeURIComponent(pid), lead, main, join(sub, lag), sign(weakest(cable)));
  }

  function legend() {
    return el('div', { class: 'legend' }, ['declared', 'measured', 'derived', 'none'].map((g) => sign(g === 'none' ? '' : g, certName(g === 'none' ? '' : g))));
  }

  function deviceView(id) {
    const n = model.nodes[id];
    if (!n) return homeView();
    const body = [];
    if (n.ip) body.push(el('div', { class: 'kv' }, el('span', { class: 'k' }, 'IP'), el('b', null, n.ip)));
    if (n.mac) body.push(el('div', { class: 'kv' }, el('span', { class: 'k' }, 'MAC'), el('b', null, n.mac)));
    const ports = n.ports.filter((pid) => model.ports[pid]);
    if (ports.length) body.push(legend(), ...ports.map(portRow));
    return { title: n.name, sub: join(n.typeName, rackName(n.rack), n.room), body };
  }

  function portView(pid) {
    const p = model.ports[pid];
    if (!p) return homeView();
    const n = nodeOf(pid);
    const cables = cablesAt.get(pid) || [];
    const body = [];
    if (!cables.length) {
      const sw = n.type === 'switch';
      body.push(el('div', { class: 'answer' },
        el('small', null, endName(pid)),
        el('b', null, p.suspect ? tr('phone.activeNoCable') : sw ? tr('phone.free') : tr('phone.noCable')),
        el('small', null, p.suspect ? tr('phone.activeNoCableSub') : sw ? (n.read ? tr('phone.freeRead') : tr('phone.notRead')) : tr('phone.notFree'))));
    }
    cables.forEach((cable, i) => {
      const way = oriented(cable);
      const first = way.path[0], last = way.path[way.path.length - 1];
      if (i === 0) {
        const outlet = way.path.find((x) => nodeOf(x).outlet);
        const far = outlet || last;
        body.push(nodeOf(first).active
          ? el('div', { class: 'answer' }, el('small', null, tr('phone.isOn', { what: place(nodeOf(far)) })), el('b', null, endName(first)))
          : el('div', { class: 'answer' }, el('small', null, tr('phone.cableGoes')), el('b', null, endName(first)), el('small', null, tr('phone.cableTo', { to: endName(last) }))));
      }
      const hops = [];
      way.path.forEach((x, k) => {
        const node = nodeOf(x);
        if (k) {
          const s = way.steps[k - 1];
          hops.push(el('div', { class: 'seg' },
            el('div', { class: 'w' }, el('em', { class: s.wireless ? 'radio' : (s.grade || 'none') })),
            sign(s.grade, join(certName(s.grade), s.wireless ? 'Wi-Fi' : ''))));
        }
        const sub = join(node.outlet ? node.room : '', !node.outlet && node.ports.length > 1 && portOf(x).ifn ? tr('phone.portN', { n: portOf(x).tag }) : '', node.ip);
        hops.push(el('button', { type: 'button', class: x === pid ? 'hop here' : 'hop', go: 'd/' + encodeURIComponent(portOf(x).nid) },
          el('div', { class: 'ico' }, icon(node.icon)),
          el('div', null, el('b', null, endName(x)), sub ? el('small', null, sub) : null)));
      });
      body.push(el('div', { class: 'path' }, hops));
    });
    // La VLAN è della porta dello switch: una presa o un pannello non ne hanno una loro.
    const active = cables.length ? oriented(cables[0]).path.find((x) => nodeOf(x).active && portOf(x).vlan) : (p.vlan ? pid : null);
    if (active) {
      const a = portOf(active);
      body.push(el('div', { class: 'kv' }, el('span', { class: 'k' }, 'VLAN'), el('b', null, join(String(a.vlan), a.trunk ? 'Trunk' : '')),
        a.vg ? sign(a.vg, certName(a.vg)) : null));
      if (a.lag) body.push(el('div', { class: 'kv' }, el('span', { class: 'k' }, 'LAG'), el('b', null, a.lag)));
    }
    return { title: n.ports.length < 2 || n.outlet ? n.name : join(n.name, portName(pid)), sub: join(p.ifn && n.ports.length > 1 ? tr('phone.portN', { n: p.tag }) : '', rackName(n.rack), n.room) || n.typeName, body };
  }

  function rackView(id) {
    const inside = Object.entries(model.nodes).filter(([, n]) => n.rack === id).sort((a, b) => b[1].u - a[1].u);
    const body = inside.map(([nid, n]) => {
      const free = freeSwitchPorts(n).length;
      return row('d/' + encodeURIComponent(nid), null, n.name, join(n.typeName, free ? tr('phone.freeCount', { n: free }) : ''), null);
    });
    if (!body.length) body.push(el('div', { class: 'msg' }, tr('phone.emptyRack')));
    return { title: rackName(id) || tr('phone.thisRack'), sub: model.name, body };
  }

  function freeView() {
    const body = Object.entries(model.nodes)
      .map(([nid, n]) => ({ nid, n, free: freeSwitchPorts(n) }))
      .filter((x) => x.free.length)
      .map((x) => row('d/' + encodeURIComponent(x.nid), null, x.n.name,
        join(tr('phone.freeCount', { n: x.free.length }), rackName(x.n.rack), x.n.read ? '' : tr('phone.notRead')), null));
    body.unshift(el('div', { class: 'lbl' }, tr('phone.freeRule')));
    if (body.length === 1) body.push(el('div', { class: 'msg' }, tr('phone.nothing')));
    return { title: tr('phone.freePorts'), sub: model.name, body };
  }

  // ── alimentazione ──────────────────────────────────────────────────────────
  // I due capi come si leggono sul cavo: «PDU-A · presa 3», «SRV-01 · ingresso 1». Un nome che non c'è più si dice.
  const outletWord = (r) => (r.outletLabel && !/^P\d+$/i.test(r.outletLabel) ? r.outletLabel : tr('pcab.outletN', { n: r.outletNo }));
  const inletWord = (r) => r.inletLabel || (r.inletNo ? tr('pcab.inletN', { n: r.inletNo }) : '');
  const outletEnd = (r) => join(r.holderName || tr('phone.pw.gone'), outletWord(r));
  const inletEnd = (r) => join(r.deviceName || tr('phone.pw.gone'), inletWord(r));

  function powerHop(nid, text, sub, here) {
    const n = model.nodes[nid];
    const body = [el('div', { class: 'ico' }, icon(n ? n.icon : 'fa-plug')), el('div', null, el('b', null, text), sub ? el('small', null, sub) : null)];
    const cls = here ? 'hop here' : 'hop';
    return n ? el('button', { type: 'button', class: cls, go: 'd/' + encodeURIComponent(nid) }, body) : el('div', { class: cls }, body);
  }
  // Il collegamento di alimentazione sta scritto nel documento (a mano o importato), mai letto dalla rete: «Dichiarato», come un cavo disegnato.
  const powerPath = (r) => el('div', { class: 'path' },
    powerHop(r.holderId, outletEnd(r), r.rack),
    el('div', { class: 'seg' }, el('div', { class: 'w' }, el('em', { class: 'declared' })), sign('declared', certName('declared'))),
    powerHop(r.deviceId, inletEnd(r), '', true));

  function powerView() {
    if (!power || power.projectId !== model.id) return homeView();
    const p = power.printed, body = [];
    if (power.cable) {
      const c = power.cable;
      body.push(el('div', { class: 'answer' }, el('small', null, tr('phone.pw.feeds', { to: inletEnd(c) })), el('b', null, outletEnd(c))), powerPath(c));
      const facts = [['pcab.type', c.cableType], ['pcab.length', c.lengthM != null ? c.lengthM + ' m' : ''],
        ['pcab.color', c.color ? tr('pcab.color.' + c.color) : ''], ['pcab.note', c.note]];
      for (const [key, value] of facts) if (value) body.push(el('div', { class: 'kv' }, el('span', { class: 'k' }, tr(key)), el('b', null, value)));
    } else {
      body.push(el('div', { class: 'answer' }, el('small', null, tr('phone.pw.printed')), el('b', null, outletEnd(p)), el('small', null, '→ ' + inletEnd(p))));
      body.push(el('div', { class: 'lbl' }, tr('phone.pw.now')));
      body.push(power.atOutlet ? powerPath(power.atOutlet) : el('div', { class: 'msg' }, tr('phone.pw.outletFree', { from: outletEnd(p) })));
      body.push(power.atInlet ? powerPath(power.atInlet) : el('div', { class: 'msg' }, tr('phone.pw.inletFree', { to: inletEnd(p) })));
    }
    // le altre alimentazioni dichiarate dello stesso apparato: ciò che il documento dice, mai un «si può staccare»
    const shown = new Set([power.atInlet && power.atInlet.id, power.atOutlet && power.atOutlet.id].filter(Boolean));
    const others = power.others.filter((r) => r && !shown.has(r.id));
    if (p.deviceName) {
      body.push(el('div', { class: 'lbl' }, tr('phone.pw.other', { name: p.deviceName })));
      body.push(...(others.length ? others.map((r) => row('d/' + encodeURIComponent(r.holderId), null, outletEnd(r), inletWord(r), null)) : [el('div', { class: 'msg' }, tr('phone.pw.noOther'))]));
    }
    return { title: tr('phone.pw.title'), sub: model.name, body };
  }

  // ── ricerca ────────────────────────────────────────────────────────────────
  const hex = (s) => s.toLowerCase().replace(/[^0-9a-f]/g, '');
  function search(q) {
    const low = q.toLowerCase();
    const mac = /^[0-9a-f]{2}([ :.-]?[0-9a-f]{2}){1,}[ :.-]?$/i.test(q) ? hex(q) : '';
    return Object.entries(model.nodes).filter(([, n]) =>
      [n.name, n.ip, n.host, n.room].some((v) => v && v.toLowerCase().includes(low)) || (mac.length >= 4 && n.mac && hex(n.mac).includes(mac)));
  }
  function hitRow([nid, n]) {
    const only = n.ports.length === 1 ? n.ports[0] : null;
    const cable = only ? (cablesAt.get(only) || [])[0] : null;
    let where = '';
    if (cable) { const way = oriented(cable); if (way.path[0] !== only && nodeOf(way.path[0]).active) where = endName(way.path[0]); }
    return row(cable ? 'p/' + encodeURIComponent(only) : 'd/' + encodeURIComponent(nid), null, n.name,
      join(n.typeName, n.room || rackName(n.rack), n.ip, where), null);
  }
  function results(box, lists) {
    box.textContent = '';
    if (!query) { box.append(...lists); return; }
    const hits = search(query);
    box.append(...hits.slice(0, 60).map(hitRow));
    if (!hits.length) box.append(el('div', { class: 'msg' }, tr('phone.nothing')));
    if (hits.length > 60) box.append(el('div', { class: 'msg' }, tr('phone.more', { n: hits.length - 60 })));
  }

  function homeView() {
    const box = el('div');
    const lists = [];
    if (model.racks.length) {
      lists.push(el('div', { class: 'lbl' }, tr('phone.racks')));
      for (const r of model.racks) {
        const count = Object.values(model.nodes).filter((n) => n.rack === r.id).length;
        lists.push(row('r/' + encodeURIComponent(r.id), null, r.name, tr('phone.devices', { n: count }), null));
      }
    }
    const free = Object.values(model.nodes).reduce((sum, n) => sum + freeSwitchPorts(n).length, 0);
    lists.push(el('div', { class: 'lbl' }, tr('phone.where')), row('free', null, tr('phone.freePorts'), tr('phone.freeCount', { n: free }), null));
    lists.push(el('button', { type: 'button', class: 'btn', on: ['click', fullVersion] }, tr('phone.full')));
    const input = el('input', {
      type: 'search', class: 'search', placeholder: tr('phone.search'), 'aria-label': tr('phone.search'), value: query, autocomplete: 'off',
      on: ['input', (e) => { query = e.target.value.trim(); results(box, lists); }],
    });
    results(box, lists);
    const head = el('div', { class: 'proj' }, el('b', null, model.name), el('small', null, savedText()));
    return { body: [head, input, box], home: true };
  }

  // ── navigazione ────────────────────────────────────────────────────────────
  function savedText() {
    const d = new Date(String(model.updated_at || '').replace(' ', 'T') + 'Z');
    if (Number.isNaN(d.getTime())) return '';
    return tr('phone.saved', { when: d.toLocaleString(window.getLang(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) });
  }
  function render() {
    if (!model) return;
    const [kind, raw] = location.hash.slice(1).split('/');
    let id = '';
    try { id = decodeURIComponent(raw || ''); } catch (_) { /* indirizzo storpiato: si torna all'inizio */ }
    const view = kind === 'd' ? deviceView(id) : kind === 'p' ? portView(id) : kind === 'r' ? rackView(id) : kind === 'free' ? freeView() : kind === 'w' ? powerView() : homeView();
    // all'inizio la testata porta il marchio; dentro, il nome di ciò che si guarda
    $('brand').hidden = !view.home;
    $('titles').hidden = !!view.home;
    $('title').textContent = view.title || '';
    $('sub').textContent = view.sub || '';
    $('back').hidden = !!view.home;
    $('project').hidden = !view.home || projects.length < 2;
    $('view').textContent = '';
    if (note && note.hash !== location.hash.slice(1)) note = null;
    if (note) $('view').append(noteBox(note));
    $('view').append(...view.body);
    window.scrollTo(0, 0);
  }
  function go(hash) { depth++; location.hash = hash; }
  function fullVersion() {
    try { localStorage.setItem(FULL_KEY, '1'); } catch (_) {}
    location.href = '/?full=1';
  }

  // ── dati ───────────────────────────────────────────────────────────────────
  function message(text) {
    $('view').textContent = '';
    $('view').append(el('div', { class: 'msg' }, text));
  }
  async function api(url) {
    const res = await fetch(url, { cache: 'no-store' });
    if (res.status === 401) { location.replace('/login?next=' + encodeURIComponent(location.pathname + location.search)); throw new Error('login'); }
    if (!res.ok) throw new Error(String(res.status));
    return res.json();
  }
  async function open(id) {
    const data = await api('/api/phone/projects/' + encodeURIComponent(id));
    model = data;
    cablesAt = new Map();
    for (const c of data.cables) for (const pid of c.path) {
      if (!cablesAt.has(pid)) cablesAt.set(pid, []);
      cablesAt.get(pid).push(c);
    }
    loadedAt = Date.now();
    render();
  }
  // La versione sotto il logo, come nell'app: la dice il server, e il tocco porta alla storia delle modifiche.
  async function showVersion() {
    const link = $('version');
    const label = window.versionLabel((await api('/api/auth/me')).version);
    if (!label) return;
    link.textContent = label;
    link.href = window.CHANGELOG_URL;
    link.setAttribute('aria-label', tr('hdr.versionTip'));
    link.hidden = false;
  }
  // ── dal QR ─────────────────────────────────────────────────────────────────
  // `/q/<codice>` porta qui con ?q=: il server dice a che cosa si riferisce, poi l'indirizzo si ripulisce. Un adesivo che non vale più lo
  // si dice con parole, invece di mostrare la prima pagina come se niente fosse.
  async function fromQr() {
    const code = new URLSearchParams(location.search).get('q');
    if (!code) return null;
    const clean = () => history.replaceState(null, '', location.pathname + location.hash);
    let hit;
    try { hit = await api('/api/phone/q/' + encodeURIComponent(code)); }
    catch (e) {
      if (e.message !== '404') throw e;
      clean();
      return { hash: '', text: tr('phone.qrUnknown'), bad: true };
    }
    clean();
    if (hit.kind === 'test') return { hash: '', text: tr('phone.qrTest') };
    const known = projects.some((p) => String(p.id) === String(hit.projectId));
    if (!known) return { hash: '', text: tr('phone.qrUnknown'), bad: true };
    if (hit.kind === 'rack') {
      if (hit.gone) return { projectId: hit.projectId, hash: '', text: tr('phone.qrRackGone'), bad: true };
      return { projectId: hit.projectId, hash: 'r/' + encodeURIComponent(hit.rackId) };
    }
    if (hit.kind === 'power') {
      return { projectId: hit.projectId, hash: 'w', power: hit, text: tr(hit.same ? 'phone.pw.stillRight' : 'phone.pw.changed'), bad: !hit.same };
    }
    return {
      projectId: hit.projectId, hash: 'p/' + encodeURIComponent(hit.a), ends: [hit.a, hit.b],
      text: tr(hit.same ? 'phone.qrStillRight' : 'phone.qrChanged'), bad: !hit.same,
    };
  }
  /** Porta alla vista del QR, a progetto aperto. Un capo di cavo che non c'è più nel progetto lo si dice sulla prima pagina. */
  function showQr(qr) {
    let hash = qr.hash;
    if (qr.power) power = qr.power;
    if (qr.ends) {
      const here = qr.ends.find((pid) => model.ports[pid]);
      hash = here ? 'p/' + encodeURIComponent(here) : '';
    }
    if (qr.text) note = { hash, text: qr.text, bad: qr.bad };
    // l'indirizzo si scrive senza passare da `go`: «indietro» porta alla prima pagina, non a prima del QR
    history.replaceState(null, '', location.pathname + (hash ? '#' + hash : ''));
    render();
  }

  const noteBox = (n) => el('div', { class: n.bad ? 'note bad' : 'note' }, icon(n.bad ? 'fa-triangle-exclamation' : 'fa-qrcode'), el('span', null, n.text));
  async function boot() {
    document.documentElement.lang = window.getLang();
    $('back').setAttribute('aria-label', tr('phone.back'));
    try { localStorage.removeItem(FULL_KEY); } catch (_) {}   // chi apre questa pagina la vuole
    message(tr('phone.loading'));
    showVersion().catch(() => { /* senza versione resta il nome */ });
    try {
      projects = await api('/api/phone/projects');
      const qr = await fromQr();
      if (!projects.length) {
        message(tr('phone.noProjects'));
        if (qr && qr.text) $('view').prepend(noteBox(qr));   // il QR di prova su un'installazione nuova dice comunque che arriva
        return;
      }
      let wanted = '';
      try { wanted = localStorage.getItem(PROJECT_KEY) || ''; } catch (_) {}
      if (qr && qr.projectId) wanted = String(qr.projectId);
      const current = projects.find((p) => String(p.id) === wanted) || projects[0];
      const select = $('project');
      select.setAttribute('aria-label', tr('phone.project'));
      select.append(...projects.map((p) => el('option', { value: p.id, selected: p.id === current.id }, p.name)));
      select.addEventListener('change', async () => {
        try { localStorage.setItem(PROJECT_KEY, select.value); } catch (_) {}
        query = '';
        try { await open(select.value); } catch (_) { message(tr('phone.error')); }
      });
      await open(current.id);
      if (qr) showQr(qr);
    } catch (e) {
      if (e.message !== 'login') message(tr('phone.error'));
    }
  }

  window.addEventListener('hashchange', render);
  $('back').addEventListener('click', () => {
    if (depth > 0) { depth--; history.back(); } else location.hash = '';
  });
  // Tornando sulla pagina dopo un po' si rilegge: quello che si guarda è l'ultimo salvataggio.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && model && Date.now() - loadedAt > 60000) open(model.id).catch(() => {});
  });
  boot();
})();
