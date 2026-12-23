'use strict';
// ============================================================
//  server/device-backup-providers.js — le FONTI del backup degli apparati: un contratto solo, tante implementazioni.
//
//  Una fonte e' uno strumento che sa qualcosa dei backup (Semaphore, una cartella, Oxidized, RANCID, Git…). Il nucleo non le conosce per nome: si REGISTRANO.
//  Le gratuite le registra il nucleo; quelle a pagamento un modulo (modules/<nome>/server/index.js) con `ctx.registerProvider('device-backup', fonte)`.
//
//    { id: 'semaphore',                        // minuscole, cifre, trattino
//      label: 'Ansible (Semaphore)',           // o { it, en }
//      tier: 'free' | 'module',
//      methods: ['ansible'],                   // i valori di node.backup.method che questa fonte serve
//      allDevices: true,                       // (facoltativo) guarda un POSTO, non uno strumento: riceve ogni apparato di rete e ogni apparato con un backup, qualunque metodo
//      capabilities: { observe, run, list, restore },   // cio' che sa fare: ognuna dichiarata DEVE avere la sua funzione
//      observe(ctx, devices) → [{ key, status, at, size? }]      // l'ultimo esito per apparato (status: success | failed | running | unknown)
//      run(ctx, device)      → { taskId }                         // lancia il backup di UN apparato
//      list(ctx, device)     → [{ name, at, size? }]              // le versioni disponibili (mai il contenuto)
//      restore(ctx, device, version, opts) → { taskId }           // lancia il ripristino di UN apparato da UNA versione ({ name }); opts.dryRun = solo controllo, non scrive
//      templates(config)     → [{ id, name }]                     // (facoltativo) i modelli che lo strumento offre (per il menu dell'apparato e per controllare che esistano ancora)
//      status(ctx, taskId)   → { status, at? }                    // (facoltativo) come sta andando UN lavoro lanciato da run/restore: success | failed | running | unknown
//      test(ctx)             → { ok, info? }                      // l'accesso funziona?
//    }
//  `ctx` = { config, now }: la configurazione della fonte (con i suoi segreti) la tiene il nucleo e la passa solo a lei.
//  `device` = { key, projectId, nodeId, name }: `key` e' il nome nello strumento (lib/device-backup.js hostKey), gia' ripulito.
// ============================================================
const ID_RE = /^[a-z][a-z0-9-]{0,30}$/;
const CAPS = Object.freeze(['observe', 'run', 'list', 'restore']);
const METHOD_RE = /^[a-z][a-z0-9-]{0,30}$/;

const _providers = new Map();
let _configReader = () => null;

/** Registra una fonte. Ritorna true; lancia con il motivo se il contratto non e' rispettato (il chiamante — un modulo — lo vede subito). */
function register(p) {
  if (!p || typeof p !== 'object') throw new Error('provider: oggetto richiesto');
  if (typeof p.id !== 'string' || !ID_RE.test(p.id)) throw new Error('provider: id non valido');
  if (_providers.has(p.id)) throw new Error('provider: id gia\' registrato: ' + p.id);
  if (p.tier !== 'free' && p.tier !== 'module') throw new Error('provider ' + p.id + ': tier free o module');
  const label = typeof p.label === 'string' ? p.label : (p.label && typeof p.label === 'object' ? p.label.en || p.label.it : '');
  if (!label || typeof label !== 'string') throw new Error('provider ' + p.id + ': label richiesta');
  if (!Array.isArray(p.methods) || !p.methods.length || !p.methods.every((m) => typeof m === 'string' && METHOD_RE.test(m))) throw new Error('provider ' + p.id + ': methods non valido');
  const caps = p.capabilities && typeof p.capabilities === 'object' ? p.capabilities : {};
  for (const k of Object.keys(caps)) if (CAPS.indexOf(k) < 0) throw new Error('provider ' + p.id + ': capacita\' sconosciuta ' + k);
  if (!CAPS.some((k) => caps[k])) throw new Error('provider ' + p.id + ': dichiara almeno una capacita\'');
  for (const k of CAPS) {
    if (caps[k] && typeof p[k] !== 'function') throw new Error('provider ' + p.id + ': dichiara ' + k + ' ma non ha la funzione');
    if (!caps[k] && p[k] != null) throw new Error('provider ' + p.id + ': ha ' + k + ' ma non lo dichiara');
  }
  if (p.allDevices != null && typeof p.allDevices !== 'boolean') throw new Error('provider ' + p.id + ': allDevices e\' un booleano');
  if (p.templates != null && typeof p.templates !== 'function') throw new Error('provider ' + p.id + ': templates non e\' una funzione');
  if (p.status != null && typeof p.status !== 'function') throw new Error('provider ' + p.id + ': status non e\' una funzione');
  if (p.test != null && typeof p.test !== 'function') throw new Error('provider ' + p.id + ': test non e\' una funzione');
  _providers.set(p.id, Object.freeze(Object.assign({}, p, { capabilities: Object.freeze(Object.assign({}, caps)) })));
  return true;
}

const get = (id) => _providers.get(id) || null;
const all = () => [..._providers.values()];

/** Cio' che si puo' mostrare alla pagina: mai le funzioni, mai la configurazione. */
function describe() {
  return all().map((p) => ({ id: p.id, label: p.label, tier: p.tier, methods: p.methods.slice(), capabilities: Object.assign({}, p.capabilities) }));
}

/** Chi tiene le configurazioni delle fonti (e i loro segreti): `fn(id) → oggetto | null`. Un solo posto, nel nucleo. */
function setConfigReader(fn) { _configReader = typeof fn === 'function' ? fn : () => null; }
const configOf = (id) => _configReader(id);

/** Solo per i test. */
function _reset() { _providers.clear(); _configReader = () => null; }

module.exports = { register, get, all, describe, setConfigReader, configOf, _reset, CAPS };
