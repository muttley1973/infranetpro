'use strict';
// La finestra «Impostazioni» (menu utente, solo amministratore): le schede, l'Assistente AI spostato qui dagli «Utenti e accessi»,
// la posta con la password che non torna mai, «Prova» contro un SMTP finto, e il registro.
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const http = require('node:http');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

function fakeSmtp() {
  const seen = [];
  const srv = net.createServer((sock) => {
    let inData = false, buf = '';
    const reply = (s) => sock.write(s + '\r\n');
    reply('220 finto');
    sock.on('data', (c) => {
      buf += c.toString('utf8');
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (inData) { if (line === '.') { inData = false; reply('250 ok'); } continue; }
        if (/^EHLO/i.test(line)) reply('250-finto\r\n250 AUTH PLAIN');
        else if (/^AUTH PLAIN (.+)/i.test(line)) { seen.push(Buffer.from(line.slice(11), 'base64').toString('utf8').split('\0')); reply('235 ok'); }
        else if (/^MAIL FROM|^RCPT TO/i.test(line)) reply('250 ok');
        else if (/^DATA/i.test(line)) { inData = true; reply('354 vai'); }
        else if (/^QUIT/i.test(line)) { reply('221 ciao'); sock.end(); }
        else reply('500 ?');
      }
    });
    sock.on('error', () => {});
  });
  return new Promise((res) => srv.listen(0, '127.0.0.1', () => res({ srv, seen, port: srv.address().port })));
}

// Un server HTTP finto: fa da API di Telegram e da webhook; ricorda cosa gli è arrivato.
function fakeHttp() {
  const seen = [];
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { seen.push({ url: req.url, body: b }); res.statusCode = srv.status; res.end('{}'); }); });
  srv.status = 200;
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, seen, port: srv.address().port })));
}

test('Impostazioni: schede, AI spostata, posta con password mascherata, Prova e registro', { skip: SKIP }, async () => {
  const smtp = await fakeSmtp();
  const web = await fakeHttp();
  process.env.INFRANET_TELEGRAM_API_BASE = 'http://127.0.0.1:' + web.port;   // l'e2e parla con un finto Telegram, mai con quello vero
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const p = await (await browser.newContext({ viewport: { width: 1400, height: 950 } })).newPage();
    const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    await p.goto(srv.baseURL, { waitUntil: 'load' });
    await p.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await p.waitForLoadState('networkidle');
    const SEGRETO = 'pw-molto-segreta-123';
    const aperta = () => p.locator('#settings-overlay.open');

    // dal menu utente
    await p.click('[data-act="user-menu-toggle"]');
    await p.click('[data-act="settings-open"]');
    await aperta().waitFor();
    assert.equal(await p.locator('#settings-modal .um-tab').count(), 8, 'otto schede (Notifiche, Scadenze, Cataloghi, Tag, Backup, Telefono, Assistente AI, Prova e registro): i Permessi e l\'Accesso (SSO) stanno in «Utenti e accessi»');
    assert.equal(await p.locator('#set-tab-perm').count(), 0);
    assert.equal(await p.locator('#set-tab-sso').count(), 0, 'l\'Accesso (SSO) non e\' piu\' nelle Impostazioni');
    assert.equal(await p.locator('#um-tab-ai').count(), 0, 'gli «Utenti e accessi» non hanno più la scheda AI');

    // l'Assistente AI vive qui, con le sue rotte di sempre
    await p.click('[data-act="settings-tab"][data-tab="ai"]');
    await p.waitForFunction(() => { const e = document.getElementById('ai-cfg-endpoint'); return !!(e && e.value); });
    assert.equal(await p.locator('#set-pane-ai.active').count(), 1);
    assert.equal(await p.locator('#ai-cfg-key').getAttribute('type'), 'password');

    // i servizi esterni sono RIGHE collassabili: chiuse all'inizio, col riepilogo sotto il titolo, si aprono con un clic
    await p.click('[data-act="settings-tab"][data-tab="notif"]');
    await p.waitForSelector('#set-telegram-chip');
    for (const k of ['mail', 'telegram', 'webhook']) {
      assert.equal(await p.locator('.set-acc[data-acc="' + k + '"].open').count(), 0, k + ' parte chiusa');
      assert.equal(await p.locator('.set-acc[data-acc="' + k + '"] > .set-acc-body').isVisible(), false);
      assert.match(await p.locator('#set-acc-sum-' + k).innerText(), /Non configurato|Not set up/);
    }
    const titleSize = await p.locator('.set-acc[data-acc="mail"] .set-acc-title').evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
    assert.ok(titleSize >= 16.5, 'titolo grande: ' + titleSize);
    const apri = async (k) => { if (!(await p.locator('.set-acc[data-acc="' + k + '"].open').count())) await p.click('.set-acc[data-acc="' + k + '"] > .set-acc-hd'); };
    await apri('mail');
    assert.equal(await p.locator('.set-acc[data-acc="mail"] > .set-acc-hd').getAttribute('aria-expanded'), 'true');

    // posta: si compila, si salva, la password non torna
    assert.equal(await p.locator('#set-mail-chip').innerText(), 'Spento');
    await p.check('#set-mail-enabled');
    await p.fill('#set-mail-host', '127.0.0.1');
    await p.fill('#set-mail-port', String(smtp.port));
    await p.selectOption('#set-mail-security', 'none');
    await p.fill('#set-mail-user', 'robot');
    await p.fill('#set-mail-password', SEGRETO);
    await p.fill('#set-mail-from', 'infranet@example.com');
    await p.fill('#set-mail-to', 'tecnico@example.com');
    assert.equal(await p.locator('#set-mail-chip').innerText(), 'Non salvato');
    await p.click('[data-act="settings-mail-save"]');
    await p.waitForSelector('#set-mail-msg.ok');
    assert.equal(await p.locator('#set-mail-chip').innerText(), 'Pronto');
    assert.match(await p.locator('#set-acc-sum-mail').innerText(), /127\.0\.0\.1 · 1 destinatario/, 'il riepilogo segue');
    assert.equal(await p.locator('#set-mail-pw-set').isVisible(), true, '«già impostata»');
    assert.equal(await p.locator('#set-mail-password').isVisible(), false, 'il campo password non si vede');
    assert.equal(await p.locator('#set-mail-password').inputValue(), '');
    const html = await p.evaluate(() => document.getElementById('settings-modal').outerHTML + JSON.stringify([...document.querySelectorAll('#settings-modal input,#settings-modal textarea')].map((e) => e.value)));
    assert.ok(!html.includes(SEGRETO), 'la password non è nella pagina');

    // ricarico la finestra: la password non c'è, «già impostata» sì
    await p.click('[data-act="settings-close"]');
    await p.click('[data-act="user-menu-toggle"]'); await p.click('[data-act="settings-open"]'); await aperta().waitFor();
    await p.waitForFunction(() => document.getElementById('set-mail-host').value === '127.0.0.1');
    assert.equal(await p.locator('#set-mail-pw-set').isVisible(), true);

    // Prova: con la password salvata (campo vuoto), senza salvare
    await p.click('[data-act="settings-mail-test"]');
    await p.waitForSelector('#set-mail-msg.ok');
    assert.match(await p.locator('#set-mail-msg').innerText(), /partito verso 1 destinatari/);
    assert.deepEqual(smtp.seen[0].slice(1), ['robot', SEGRETO], 'il server ha usato la password salvata');

    // Sostituisci: compare il campo
    await p.click('[data-act="settings-pw-replace"]');
    assert.equal(await p.locator('#set-mail-password').isVisible(), true);

    // una prova che fallisce dice la causa in parole
    await p.fill('#set-mail-port', '9');
    await p.click('[data-act="settings-mail-test"]');
    await p.waitForSelector('#set-mail-msg.err');
    assert.match(await p.locator('#set-mail-msg').innerText(), /non risponde/);

    // regole: quando avvisare
    assert.equal(await p.locator('#set-rule-verify').isChecked(), true, 'di default la Verifica avvisa');
    assert.equal(await p.locator('#set-rule-auto-props').isChecked(), true, 'di default il giro automatico avvisa delle proposte');
    assert.equal(await p.locator('#set-rule-auto-failed').isChecked(), true, 'di default il giro automatico avvisa se va male');
    assert.equal(await p.locator('#set-rule-daily-wrap').isVisible(), false, 'l\'ora del messaggio del giorno si vede solo con «uno al giorno»');
    await p.selectOption('#set-rule-mode', 'daily');
    assert.equal(await p.locator('#set-rule-daily-wrap').isVisible(), true);
    await p.fill('#set-rule-dailyAt', '07:30');
    await p.fill('#set-rule-max', '3');
    await p.uncheck('#set-rule-auto-failed');
    await p.check('#set-rule-quiet');
    assert.equal(await p.locator('#set-rule-quiet-wrap').isVisible(), true);
    await p.click('[data-act="settings-rules-save"]');
    await p.waitForSelector('#set-rules-msg.ok');
    assert.match(await p.locator('#set-rules-state').innerText(), /0 in attesa · ultimo messaggio: mai/);
    // salvate davvero: riaprendo la finestra le regole sono quelle
    await p.click('[data-act="settings-close"]');
    await p.click('[data-act="user-menu-toggle"]'); await p.click('[data-act="settings-open"]'); await aperta().waitFor();
    await p.waitForFunction(() => document.getElementById('set-rule-mode').value === 'daily');
    assert.equal(await p.inputValue('#set-rule-dailyAt'), '07:30');
    assert.equal(await p.inputValue('#set-rule-max'), '3');
    assert.equal(await p.locator('#set-rule-quiet').isChecked(), true);
    assert.equal(await p.locator('#set-rule-auto-failed').isChecked(), false, 'l\'interruttore spento resta spento');
    assert.equal(await p.locator('#set-rule-auto-props').isChecked(), true);

    // Telegram: stessa forma della posta, il token non torna
    // Finto, e composto a pezzi apposta: scritto intero ha la forma di un token vero e il controllo dei segreti di GitHub lo segnala.
    const TOKEN = '123456789:' + 'finto_token_dei_test_'.padEnd(35, 'x');
    await p.waitForSelector('#set-telegram-chatId', { state: 'attached' });
    await apri('telegram');
    assert.equal(await p.locator('#set-telegram-chip').innerText(), 'Spento');
    await p.check('#set-telegram-enabled');
    await p.fill('#set-telegram-chatId', '-100123');
    await p.fill('#set-telegram-secret', 'non-un-token');
    await p.click('[data-act="settings-chan-save"][data-chan="telegram"]');
    await p.waitForSelector('#set-telegram-msg.err');
    assert.match(await p.locator('#set-telegram-msg').innerText(), /non sembra un token/);
    await p.fill('#set-telegram-secret', TOKEN);
    await p.click('[data-act="settings-chan-save"][data-chan="telegram"]');
    await p.waitForSelector('#set-telegram-msg.ok');
    assert.equal(await p.locator('#set-telegram-chip').innerText(), 'Pronto');
    assert.equal(await p.locator('#set-telegram-secret-set').isVisible(), true, '«già impostata»');
    assert.equal(await p.locator('#set-telegram-secret').isVisible(), false);
    assert.ok(!(await p.evaluate(() => document.getElementById('settings-modal').outerHTML + JSON.stringify([...document.querySelectorAll('#settings-modal input')].map((e) => e.value)))).includes(TOKEN), 'il token non è nella pagina');
    await p.click('[data-act="settings-chan-test"][data-chan="telegram"]');
    await p.waitForSelector('#set-telegram-msg.ok');
    assert.equal(web.seen[web.seen.length - 1].url, '/bot' + TOKEN + '/sendMessage', 'la prova ha usato il token salvato');
    web.srv.status = 401;
    await p.click('[data-act="settings-chan-test"][data-chan="telegram"]');
    await p.waitForSelector('#set-telegram-msg.err');
    assert.match(await p.locator('#set-telegram-msg').innerText(), /Telegram non accetta il token/);
    web.srv.status = 200;

    // webhook: l'indirizzo è il segreto, si vede solo il nome del server
    const hook = 'http://127.0.0.1:' + web.port + '/hook/chiave-segreta';
    await apri('webhook');
    await p.check('#set-webhook-enabled');
    await p.selectOption('#set-webhook-format', 'discord');
    await p.fill('#set-webhook-secret', hook);
    await p.click('[data-act="settings-chan-save"][data-chan="webhook"]');
    await p.waitForSelector('#set-webhook-msg.ok');
    assert.match(await p.locator('#set-webhook-secret-set').innerText(), new RegExp('127\\.0\\.0\\.1:' + web.port));
    assert.ok(!(await p.locator('#settings-modal').innerText()).includes('chiave-segreta'), 'la chiave dell\'indirizzo non è nella pagina');
    await p.click('[data-act="settings-chan-test"][data-chan="webhook"]');
    await p.waitForSelector('#set-webhook-msg.ok');
    assert.ok(JSON.parse(web.seen[web.seen.length - 1].body).content.includes('messaggio di prova'), 'formato Discord');
    web.srv.status = 500;
    await p.click('[data-act="settings-chan-test"][data-chan="webhook"]');
    await p.waitForSelector('#set-webhook-msg.err');
    assert.match(await p.locator('#set-webhook-msg').innerText(), /risposto con un errore \(500\)/);

    // registro
    await p.click('[data-act="settings-tab"][data-tab="log"]');
    await p.waitForSelector('.set-log-row');
    const log = await p.locator('#set-log-list').innerText();
    assert.match(log, /Posta salvata/);
    assert.match(log, /Regole salvate: frequenza/);
    assert.match(log, /Canale salvato · Telegram/);
    assert.match(log, /Prova fallita — Telegram non accetta il token\. · webhook|Prova fallita .* · Telegram/);
    assert.ok(!log.includes(TOKEN) && !log.includes('chiave-segreta'));
    assert.match(log, /Prova della posta riuscita/);
    assert.match(log, /Prova della posta fallita/);
    assert.ok(!log.includes(SEGRETO));
    assert.deepEqual(errs, []);
  } finally { delete process.env.INFRANET_TELEGRAM_API_BASE; await browser.close(); await srv.close(); smtp.srv.close(); web.srv.close(); }
});
