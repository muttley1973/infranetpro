'use strict';
// Un Semaphore FINTO per i test: risponde sul 127.0.0.1 come l'API (le forme sono quelle di api-docs.yml, versione 2.16) e ricorda cosa gli e' stato chiesto.
// Come il Semaphore 2.18.29 MISURATO (fase D): il limite sta in `params.limit` (lista) e `dry_run` in `params.dry_run`; il `limit` testuale diventa params.limit, un `dry_run` al
// livello alto si butta; i lavori hanno created/start/end ISO; gli stati visti sono waiting, running, success, error. Modi: `legacy: true` = come le versioni vecchie (conta solo `limit`
// e `dry_run` al livello alto, `params` si ignora); `dropDry: true` = un server che scarta ogni dry_run (la fonte deve accorgersene e fermare il lavoro).
//   const s = await startFakeSemaphore({ token: 'segreto' }); … s.url … s.requests … s.tasks.push({...}) … await s.close();
const http = require('http');

async function startFakeSemaphore(opts = {}) {
  const token = opts.token || 'token-di-prova';
  const state = {
    version: opts.version === undefined ? 'v2.18.29' : opts.version,
    projects: opts.projects || [{ id: 1, name: 'Rete' }, { id: 2, name: 'Altro' }],
    templates: opts.templates || { 1: [{ id: 4, name: 'Backup AOS-CX', app: 'ansible' }, { id: 5, name: 'Terraform', app: 'terraform' }], 2: [{ id: 9, name: 'Altro modello', app: 'ansible' }] },
    tasks: opts.tasks || [],
    requests: [],
    delayMs: opts.delayMs || 0,
    redirectTo: opts.redirectTo || null,
    nextId: 100,
    launched: [],
    legacy: !!opts.legacy,
    dropDry: !!opts.dropDry,
  };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = chunks.length ? Buffer.concat(chunks).toString('utf8') : '';
      state.requests.push({ method: req.method, url: req.url, auth: req.headers.authorization || '', body });
      const send = (code, obj, raw) => { res.writeHead(code, { 'Content-Type': raw ? 'text/plain' : 'application/json' }); res.end(raw ? obj : JSON.stringify(obj)); };
      const go = () => {
        const u = new URL(req.url, 'http://x');
        const p = u.pathname.replace(/\/+$/, '');
        if (state.redirectTo) { res.writeHead(302, { Location: state.redirectTo }); return res.end(); }
        if (p === '/api/ping') return send(200, 'pong', true);
        if (req.headers.authorization !== 'Bearer ' + token) return send(401, { error: 'Unauthorized' });
        if (p === '/api/info') return state.version === null ? send(404, { error: 'x' }) : send(200, { version: state.version });
        if (p === '/api/user') return send(200, { id: 1, name: 'Admin', admin: true });
        if (p === '/api/projects') return send(200, state.projects);
        let m = /^\/api\/project\/(\d+)\/templates$/.exec(p);
        if (m) return state.templates[m[1]] ? send(200, state.templates[m[1]]) : send(404, { error: 'not found' });
        m = /^\/api\/project\/(\d+)\/tasks\/last$/.exec(p);
        if (m && req.method === 'GET') return send(200, state.tasks.slice().sort((a, b) => b.id - a.id).slice(0, 200));
        m = /^\/api\/project\/(\d+)\/tasks\/(\d+)\/stop$/.exec(p);
        if (m && req.method === 'POST') { const t = state.tasks.find((x) => x.id === Number(m[2])); if (!t) return send(404, { error: 'not found' }); t.status = 'stopped'; res.writeHead(204); return res.end(); }
        m = /^\/api\/project\/(\d+)\/tasks\/(\d+)$/.exec(p);
        if (m && req.method === 'GET') { const t = state.tasks.find((x) => x.id === Number(m[2])); return t ? send(200, t) : send(404, { error: 'not found' }); }
        m = /^\/api\/project\/(\d+)\/tasks$/.exec(p);
        if (m && req.method === 'POST') {
          let j; try { j = JSON.parse(body); } catch (_) { return send(400, { error: 'json' }); }
          const lim = state.legacy ? (j.limit ? [j.limit] : []) : ((j.params && Array.isArray(j.params.limit)) ? j.params.limit : (j.limit ? [j.limit] : []));
          const dry = !state.dropDry && (state.legacy ? j.dry_run === true : !!(j.params && j.params.dry_run === true));
          const task = { id: state.nextId++, template_id: j.template_id, status: 'waiting', limit: state.legacy ? (j.limit || '') : '', created: new Date().toISOString(), environment: j.environment };
          if (!state.legacy && (lim.length || dry)) { task.params = {}; if (lim.length) task.params.limit = lim; if (dry) task.params.dry_run = true; }
          if (state.legacy && dry) task.dry_run = true;
          if (state.onLaunch) state.onLaunch(task, j);
          state.tasks.push(task); state.launched.push(j);
          return send(201, task);
        }
        return send(404, { error: 'not found' });
      };
      if (state.delayMs) setTimeout(go, state.delayMs); else go();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  state.url = 'http://127.0.0.1:' + server.address().port;
  state.token = token;
  state.close = () => new Promise((r) => { server.closeAllConnections && server.closeAllConnections(); server.close(() => r()); });
  return state;
}

module.exports = { startFakeSemaphore };
