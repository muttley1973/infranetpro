// ============================================================
// ESLint flat config — InfraNet Pro
//
// Obiettivo PRIMARIO: `no-undef` come rete di sicurezza contro riferimenti a
// funzioni/variabili inesistenti (typo, rinomini, dead-ref). Il valore è massimo
// dove il sistema di moduli è ESPLICITO:
//   • Node CommonJS  → server/ tools/ scripts/ drivers/ engine/ plugins/ test/…
//   • lib/ (UMD puri) → factory che ritorna un oggetto, niente soup di globali
// Su src/ (bundle ESM) il pattern "ponte window + sloppy mode" fa risolvere i
// nomi bare a `window` tra moduli: lì `no-undef` non è ancora praticabile senza
// l'allowlist completa dei globali esposti, quindi è SPENTO per ora (si riaccende
// quando l'epic "ritiro ponte window → import/export" sarà fatto).
// Tutte le altre regole restano attive ovunque.
//
// Repo CommonJS di default (package.json senza "type") → questo file è CJS.
// ============================================================
const js = require('@eslint/js');
const globals = require('globals');

// 'globals' espone chiavi con spazi di troppo in alcune versioni: normalizzo.
const trim = (obj) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k.trim(), v]));
const browser = trim(globals.browser);
const node = trim(globals.node);

module.exports = [
  // ----- 1) Cosa NON guardare ----------------------------------------------
  {
    ignores: [
      'node_modules/**', 'dist/**', 'projects/**', 'data/**',
      'backup_reset/**', 'vendor/**', 'docs/**', 'skins/**', 'coverage/**',
      'tools/snmp-sim/**', // regola di progetto: mai toccare
      'modules/**',        // moduli a pagamento (privati, gitignored) — fuori dal gate pubblico
      '.worktrees/**',     // git worktree locali (checkout + dist propri) — non fanno parte della sorgente
      '_local/**',         // workspace privato (repo git A PARTE, gitignorato qui): banco render, note,
                           // marketing. Non è sorgente del prodotto — il gate pubblico non deve dipenderne.
                           // (Scoperto quando bench-render/bench.js, che ha codice page-side dentro
                           // page.evaluate(), ha regalato 44 no-undef al gate del repo sbagliato.)
      '.claude/worktrees/**',   // stessa cosa, dove li mette Claude Code: un worktree dimenticato qui dentro
                                // faceva contare al gate 4.365 errori che sono una COPIA di sorgenti già viste
      '**/*.min.js',
    ],
  },

  // ----- 2) Regole raccomandate ovunque ------------------------------------
  js.configs.recommended,

  // ----- 3) Default di parsing: Node CommonJS ------------------------------
  // Rete di sicurezza: ogni .js non coperto da un blocco più specifico viene
  // letto come CommonJS (il default del repo), così niente flood da sourceType
  // sbagliato. I blocchi successivi sovrascrivono per le aree speciali.
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'commonjs',
      globals: { ...node },
    },
  },

  // ----- 4) lib/ — UMD puri (browser + module/self) ------------------------
  {
    files: ['lib/**/*.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'script',
      globals: {
        ...browser,
        module: 'writable',
        exports: 'writable',
        define: 'readonly',
        globalThis: 'readonly',
        t: 'readonly', // i18n: alcuni lib risolvono t() globale a call-time (guardato da typeof), fallback in Node
      },
    },
  },

  // ----- 5) export.js — client classic che legge i globali del bundle ------
  // Usa decine di funzioni di app.js via window: no-undef qui sarebbe rumore.
  {
    files: ['export.js'],
    languageOptions: { ecmaVersion: 2023, sourceType: 'script', globals: { ...browser } },
    rules: { 'no-undef': 'off' },
  },

  // ----- 5b) phone.js — la pagina per telefono, script classico a sé --------
  // Di fuori usa solo `window.t` / `window.getLang` (lib/i18n.js).
  {
    files: ['phone.js'],
    languageOptions: { ecmaVersion: 2023, sourceType: 'script', globals: { ...browser } },
  },

  // ----- 6) src/ — bundle ESM (ponte window/sloppy) ------------------------
  {
    files: ['src/**/*.js'],
    languageOptions: { ecmaVersion: 2023, sourceType: 'module', globals: { ...browser } },
    rules: { 'no-undef': 'off' }, // riaccendere dopo il ritiro del ponte window
  },

  // ----- 6a) Il codice che gira nel BROWSER non compila stringhe ------------
  // La CSP (server.js) non concede `'unsafe-eval'`, e questo blocco e' l'altra meta'
  // della stessa guardia (l'altra e' test/security-headers.test.js, che guarda la
  // politica mandata davvero). `no-eval`/`no-new-func`/`no-implied-eval` leggono
  // l'AST, quindi non si fanno ingannare da un commento o da una stringa che
  // contiene «Function(». Senza, qualcuno riaggiunge un `new Function` e il primo
  // segno e' la CSP che lo blocca nel browser — a chi lo scopre in produzione.
  // Il permesso c'era `per librerie che compilano a runtime`; il frontend non ha
  // dipendenze, e l'unico che lo usava (src/app-props-tabs.js) rieseguiva un
  // `onchange="…"` che nessuna select ha piu'. Restano fuori test/ e tools/: non
  // vengono serviti al browser.
  {
    files: ['src/**/*.js', 'lib/**/*.js', 'export.js'],
    rules: {
      'no-eval': 'error',
      'no-new-func': 'error',
      'no-implied-eval': 'error',
    },
  },

  // ----- 6b) test/e2e — mix Node (Playwright) + browser (page.evaluate) ----
  // I corpi passati a page.evaluate() girano NEL BROWSER e leggono i globali
  // vivi della pagina (state, nodeById, …) che ESLint-lato-Node non può
  // conoscere: no-undef qui è solo rumore. Le altre regole restano attive.
  {
    files: ['test/e2e/**/*.test.js'],
    languageOptions: { globals: { ...node, ...browser } },
    rules: { 'no-undef': 'off' },
  },

  // ----- 7) Affinamenti di rumore (tutti i file) ---------------------------
  {
    rules: {
      // Il codebase usa intenzionalmente try{}catch(_){} e variabili _-prefissate.
      'no-empty': ['warn', { allowEmptyCatch: true }],
      'no-unused-vars': ['warn', {
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
        caughtErrors: 'none',
      }],
      // Regole cosmetiche/opinionate di "recommended": utili ma non bloccanti al
      // primo giro. Tenute a WARN per burn-down incrementale, non come gate rosso.
      // (no-useless-escape: escape ridondanti ma corretti — ESLint lo dà come
      //  suggestion, non autofix, perché togliere \- in [..] può creare un range.)
      'no-useless-assignment': 'warn',
      'preserve-caught-error': 'warn',
      'no-useless-escape': 'warn',
    },
  },
];
