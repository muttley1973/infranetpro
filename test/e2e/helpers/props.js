'use strict';
// Il pannello Proprietà di un apparato è a RIQUADRI: una sezione si vede solo dentro la sua area. Aprirla (`details.open = true`) porta lì: questi
// due aiuti lo fanno e aspettano che si veda, così un test tocca i campi come prima.
/* global document */   // dentro page.evaluate: gira nel browser

/** Apre la sezione `key` (`data-section`) del pannello e aspetta che sia visibile. */
async function apriSezione(page, key) {
  const sel = '#props-panel details[data-section="' + key + '"]';
  await page.waitForSelector(sel, { state: 'attached', timeout: 8000 });
  await page.evaluate((s) => { document.querySelector(s).open = true; }, sel);
  await page.waitForSelector(sel, { state: 'visible', timeout: 8000 });
}

/** Come sopra per «Ingressi e connessioni», e in più mostra i gruppi del retro ancora vuoti (raccolti in un pulsante). */
async function apriRetro(page) {
  await apriSezione(page, 'power-inlets');
  const more = page.locator('#props-panel .ptile-more');
  if (await more.count()) await more.click();
}

module.exports = { apriSezione, apriRetro };
