// ============================================================
// DEADLINES — le scadenze dell'azienda (certificati, licenze, garanzie): logica PURA (UMD-lite). Niente file, niente rete,
// niente orologio proprio: il chiamante passa `now`. Sono parole di una persona (manual-first): qui si normalizza e si conta.
// ============================================================
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEADLINE_TYPES = Object.freeze(['cert', 'license', 'warranty', 'other']);
  const DEADLINES_MAX = 500;
  /** I preavvisi FISSI (30 e 7 giorni), più quelli che la persona aggiunge; alla scadenza si avvisa sempre. Ogni soglia una volta sola. */
  const FIXED_NOTICE = Object.freeze([30, 7]);
  const NOTICE_MAX_DAYS = 730, NOTICE_MAX_VALUES = 5;
  const DAY = 24 * 3600 * 1000;

  const _text = (v, max) => (typeof v === 'string' ? v.replace(/\p{Cc}+/gu, ' ').trim().slice(0, max) : '');

  /** 'YYYY-MM-DD' che esiste davvero nel calendario, o ''. */
  function isoDay(v) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof v === 'string' ? v.trim() : '');
    if (!m) return '';
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? m[0] : '';
  }

  /** «90, 60» (o un elenco) → i giorni AGGIUNTI a mano: validi, senza doppioni e senza quelli fissi, dal più lontano. */
  function normalizeNotice(v) {
    const list = Array.isArray(v) ? v : String(v == null ? '' : v).split(/[^0-9]+/);
    const out = [];
    for (const x of list) { const n = Number(x); if (String(x).trim() !== '' && Number.isInteger(n) && n >= 1 && n <= NOTICE_MAX_DAYS && !out.includes(n) && !FIXED_NOTICE.includes(n)) out.push(n); }
    return out.sort((a, b) => b - a).slice(0, NOTICE_MAX_VALUES);
  }

  /** Tutti i preavvisi di una voce: i fissi più gli aggiunti, dal più lontano al più vicino. */
  function allNotice(notice) {
    return normalizeNotice(notice).concat(FIXED_NOTICE).sort((a, b) => b - a);
  }

  /** La voce come deve essere, o null se manca il nome o la data. */
  function normalizeDeadline(raw) {
    const r = (raw && typeof raw === 'object') ? raw : {};
    const name = _text(r.name, 120), expires = isoDay(r.expires);
    if (!name || !expires) return null;
    return {
      id: typeof r.id === 'string' && /^[a-z0-9-]{1,40}$/.test(r.id) ? r.id : '',
      name,
      type: DEADLINE_TYPES.includes(r.type) ? r.type : 'other',
      usedBy: _text(r.usedBy, 160),
      expires,
      owner: _text(r.owner, 80),
      note: _text(r.note, 500),
      notice: normalizeNotice(r.notice),
    };
  }

  /** Giorni di calendario che mancano (negativo = già passata). Oggi = 0. */
  function daysLeft(expires, now) {
    const d = new Date(now);
    const today = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
    const [y, m, g] = String(expires).split('-').map(Number);
    return Math.round((Date.UTC(y, m - 1, g) - today) / DAY);
  }

  /** 'expired' (la data è oggi o è passata) · 'week' (7 giorni) · 'month' (dentro il primo preavviso) · 'ok' */
  function deadlineStatus(expires, now, notice) {
    const n = daysLeft(expires, now);
    return n <= 0 ? 'expired' : n <= 7 ? 'week' : n <= allNotice(notice)[0] ? 'month' : 'ok';
  }

  /** La soglia più stretta già raggiunta (0 = scadenza, o un preavviso) o null. */
  function reachedThreshold(expires, now, notice) {
    const n = daysLeft(expires, now), list = allNotice(notice).concat(0);
    for (let i = list.length - 1; i >= 0; i--) if (n <= list[i]) return list[i];
    return null;
  }

  return { DEADLINE_TYPES, DEADLINES_MAX, FIXED_NOTICE, normalizeNotice, allNotice, isoDay, normalizeDeadline, daysLeft, deadlineStatus, reachedThreshold };
});
