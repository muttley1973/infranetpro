// ============================================================
// NOTIFY-FORMAT — come un messaggio di avvisi diventa il CORPO di una richiesta: Telegram e i webhook nei loro formati. Logica PURA.
//
// L'ingresso è sempre lo stesso: il messaggio già composto (`digest` = { subject, text }, da lib/notify-rules.js `buildDigest`) e gli eventi
// da cui viene. Qui si decide SOLO la forma:
//   · telegram → il testo (Telegram accetta fino a 4096 caratteri: si tronca con un segno chiaro, mai in silenzio a metà frase)
//   · json     → l'oggetto «generico»: sorgente, oggetto, testo, numero e l'elenco degli eventi (per chi vuole elaborarli)
//   · slack    → { text } (vale anche per Mattermost e Rocket.Chat)
//   · discord  → { content } (tetto di 2000 caratteri)
//   · teams    → una MessageCard con oggetto e testo
// Niente segreti qui dentro e niente indirizzi di rete: gli eventi portano numeri e il nome del progetto.
// ============================================================
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const FORMATS = Object.freeze(['json', 'slack', 'discord', 'teams']);
  const TELEGRAM_MAX = 4096;
  const DISCORD_MAX = 2000;

  /** Tronca a `max` caratteri: se taglia, lo dice (… e la lunghezza dell'avviso sta dentro il tetto). */
  function clip(text, max, note) {
    const s = String(text == null ? '' : text);
    if (s.length <= max) return s;
    const tail = '\n…' + (note || '');
    return s.slice(0, Math.max(0, max - tail.length)) + tail;
  }

  function telegramText(digest) {
    return clip(digest.subject + '\n\n' + digest.text, TELEGRAM_MAX, ' (troncato / cut)');
  }

  function webhookBody(format, digest, events) {
    const f = FORMATS.includes(format) ? format : 'json';
    const list = Array.isArray(events) ? events : [];
    const full = digest.subject + '\n\n' + digest.text;
    if (f === 'slack') return { text: full };
    if (f === 'discord') return { content: clip(full, DISCORD_MAX, ' (troncato / cut)') };
    if (f === 'teams') {
      return { '@type': 'MessageCard', '@context': 'http://schema.org/extensions', summary: digest.subject, title: digest.subject, text: digest.text.replace(/\n/g, '\n\n') };
    }
    return {
      source: 'infranet-pro',
      subject: digest.subject,
      text: digest.text,
      count: list.length,
      events: list.map((e) => ({
        type: e.type, at: Number.isFinite(e.at) ? new Date(e.at).toISOString() : null,
        project: e.project || '', severity: e.severity || 'warn', title: e.title || '', detail: e.detail || '',
      })),
    };
  }

  return { FORMATS, TELEGRAM_MAX, DISCORD_MAX, clip, telegramText, webhookBody };
});
