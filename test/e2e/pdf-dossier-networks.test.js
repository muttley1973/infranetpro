'use strict';
// Il dossier PDF elenca TUTTE le reti: le altre reti di una VLAN (oltre la prima in testata) e quelle senza VLAN. Collaudo 2.20.0.
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

function pdfText(buf) {
  let raw = '', i = 0;
  for (;;) {
    const s = buf.indexOf('stream', i);
    if (s < 0) break;
    let p = s + 6; if (buf[p] === 13) p++; if (buf[p] === 10) p++;
    const e = buf.indexOf('endstream', p); if (e < 0) break;
    try { raw += zlib.inflateSync(buf.slice(p, e)).toString('latin1'); } catch (_) { /* non compresso */ }
    i = e + 9;
  }
  let out = '';
  for (const m of raw.matchAll(/(?:\[([^\]]*)\]\s*TJ|(<[0-9a-fA-F]+>)\s*Tj)/g)) {
    for (const h of String(m[1] || m[2]).matchAll(/<([0-9a-fA-F]+)>/g)) for (let k = 0; k + 1 < h[1].length; k += 2) out += String.fromCharCode(parseInt(h[1].substr(k, 2), 16));
  }
  return out;
}

test('Dossier PDF: tutte le reti, con e senza VLAN', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1600, height: 950 } })).newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && !!(window._exportInternals && window.currentProjectId > 0));
    await page.waitForLoadState('networkidle');
    const b64 = await page.evaluate(async () => {
      state.vlanColors = { 10: '#22d3ee' }; state.vlanNames = { 10: 'DATA' };
      state.ipam = { vlans: {}, prefixes: [{ cidr: '10.10.1.0/24', vlan: 10 }, { cidr: '10.10.2.0/24', vlan: 10, gateway: '10.10.2.1' }, { cidr: '172.16.0.0/16', vlan: null }] };
      const data = window._exportInternals._buildPdfReportData();
      const resp = await fetch('/api/export-pdf', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>', projectName: 'Prova', projectId: currentProjectId, lang: 'it', reportData: data, reportOptions: { includeVlans: true } }) });
      const bytes = new Uint8Array(await resp.arrayBuffer());
      let s = ''; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
      return btoa(s);
    });
    const text = pdfText(Buffer.from(b64, 'base64'));
    assert.match(text, /10\.10\.1\.0\/24/, 'la prima rete, in testata');
    assert.match(text, /10\.10\.2\.0\/24/, 'la seconda rete della stessa VLAN');
    assert.match(text, /172\.16\.0\.0\/16/, 'la rete senza VLAN');
    assert.match(text, /Reti senza VLAN/);
    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); }
});
