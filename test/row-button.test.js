'use strict';
// Un tasto a tutta riga ha UNA forma (`row-btn`, 17/12): la larghezza non si scrive a mano sul singolo bottone,
// altrimenti ognuno torna a farsi la sua.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = path.join(__dirname, '..', 'src');

test('no button or upload label stretches itself inline: a full-row one carries row-btn', () => {
  const fuori = [];
  for (const f of fs.readdirSync(SRC).filter(x => x.endsWith('.js'))) {
    const text = fs.readFileSync(path.join(SRC, f), 'utf8');
    // il tag d'apertura, fino al primo `>`: classe di base e larghezza scritta a mano nello stesso tag
    for (const [tag] of text.matchAll(/<(?:button|label)\b[^>]*>/g)) {
      if (/class="[^"]*(?:toolbar-btn|panel-skin-btn)/.test(tag) && /style="[^"]*width:\s*100%/.test(tag)) fuori.push(f + ': ' + tag.slice(0, 90));
    }
  }
  assert.deepEqual(fuori, []);
});
