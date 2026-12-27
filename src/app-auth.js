// ============================================================
// AUTH FRONTEND
// Utente corrente, menu account, gestione utenti e cambio password.
// Estratto da app.js come secondo passo di modularizzazione.
// Migrato a modulo ESM (src/).
// ============================================================
import { expose, t } from './_bridge.js';
import { store } from './store.js';   // ritiro ponte fase 3: stato condiviso (ex win.*)
import { escapeHTML } from './app-util.js';
import { versionLabel } from '../lib/app-version.js';   // «v2.13.1» o '': la versione sotto il logo (pura, testata)
import { installViewerLock } from './app-viewer-lock.js';   // l'app in sola lettura per un visualizzatore: pannello, menu, libreria
import { enterPastLock, leavePastLock, isViewer, techActAllowed, canDo } from './app-viewer-lock.js';
import { setEffective } from '../lib/permissions.js';
import { closeFloorMenu, closeRackMenu } from './app-search-zoom-rack.js';   // ritiro ponte: coda funzioni A (batch 2/2) (ex win.*)
import { switchLang } from './app.js';   // ASSE B: menu utente via data-act (ex win.switchLang)
import { registerClickActions, registerChangeActions } from './app-delegation.js';
import { TECHNICIAN_OFF_ACTS } from '../lib/viewer-lock.js';
import './app-account.js';   // «Il mio account»: password e codice a due fattori di ogni ruolo
import { loadPerm } from './app-settings-perm.js';   // la tabella dei permessi vive in «Utenti e accessi»
import { loadSso } from './app-settings-sso.js';       // «Accesso (SSO)» sta in «Utenti e accessi», fra i Permessi e i Token API
import { loadMfaAdmin } from './app-settings-mfa.js';   // e con le regole dei provider il secondo fattore

// Stato condiviso: letto BARE da file ancora-legacy (app-core.js apiFetch,
// app.js _auditActor, export.js) → deve vivere su window, non module-local.
store._currentUser = store._currentUser || null; // { id, username, role }

// Stato transitorio del tab Token API (modale "Utenti e accessi"):
// _lastToken = segreto appena generato (per il bottone Copia, vive solo finché
// il modale è aperto); _tokensLoaded = lazy-load una volta per apertura.
let _lastToken = '';
let _tokensLoaded = false;
const roleLabel = role => t({ admin: 'um.roleAdmin', technician: 'um.roleTechnician', viewer: 'um.roleViewer' }[role]);

function refreshTechnicianUI() {
    if (store._currentUser?.role !== 'technician') return;
    const locked = isViewer();
    document.body.classList.toggle('viewer-mode', locked);
    if (locked) enterPastLock(true); else leavePastLock();
    const save = document.getElementById('btn-save');
    if (save) save.disabled = locked;
    // I comandi da amministratore non si offrono a chi puo' scrivere l'inventario ma non il resto (v. TECHNICIAN_OFF_ACTS).
    // Time Machine e menu Automazioni non sono comandi con un data-act: la loro voce si spegne se il permesso non c'e'.
    [['#time-machine, #tm-div', 'history.view'], ['#automation-menu-wrap', 'automation.view']].forEach(([sel, cap]) =>
        document.querySelectorAll(sel).forEach(el => el.classList.toggle('tech-off', !canDo(cap))));
    TECHNICIAN_OFF_ACTS.forEach(act => document.querySelectorAll('[data-act="' + act + '"]').forEach(el => {
        const off = !locked && !techActAllowed(act);   // un permesso dato dall'amministratore riaccende il comando
        el.classList.toggle('tech-off', off);
        if (off) el.setAttribute('aria-disabled', 'true'); else el.removeAttribute('aria-disabled');
    }));
}
document.addEventListener('inp:project-loaded', refreshTechnicianUI);
document.addEventListener('inp:project-access-changed', refreshTechnicianUI);

async function initAuth(){
    try {
        const r = await fetch('/api/auth/me');
        if(!r.ok){ window.location.href='/login'; return; }
        const d = await r.json();
        if(!d.ok){ window.location.href='/login'; return; }
        store._currentUser = d.user;
        setEffective(d.permissions);   // i permessi che valgono davvero: le scelte dell'amministratore sopra i valori iniziali
        store._assignedAll = Array.isArray(d.user.editProjects) ? d.user.editProjects.slice() : [];
        _applyRoleUI();
        _showVersion(d.version);
        _showPasswordNotice(d.passwordGenerated === true);
        _showStorageNotice(d.unwritable);
    } catch(_){
        window.location.href='/login';
    }
}

// La versione sotto il logo (la dice il server: /api/auth/me). Un valore che non e' x.y.z — o un server piu'
// vecchio della pagina, che non manda il campo — lascia l'etichetta nascosta: meglio niente che «vundefined».
function _showVersion(version){
    const a = document.getElementById('app-version');
    const label = versionLabel(version);
    if(!a || !label) return;
    a.textContent = label;
    a.hidden = false;
}

// L'avviso «password generata» (#pwd-notice): lo accende solo il server, con `passwordGenerated === true` in
// /api/auth/me — qualsiasi altro valore (campo assente, server piu' vecchio, stringa) lo lascia spento. Si
// spegne cambiando la password col dialogo, o con la X fino al prossimo caricamento (nessuna memoria in
// localStorage: un avviso di sicurezza che si puo' zittire per sempre non e' piu' un avviso).
function _showPasswordNotice(on){
    const el = document.getElementById('pwd-notice');
    if(el) el.classList.toggle('show', !!on);
}

// L'avviso «il server non puo' scrivere» (#storage-notice): lo accende solo il server, con l'elenco `unwritable` in /api/auth/me. Le cartelle
// entrano come TESTO. La X lo chiude fino al prossimo caricamento.
function _showStorageNotice(dirs){
    const el = document.getElementById('storage-notice');
    if(!el) return;
    const list = Array.isArray(dirs) ? dirs.filter(d => typeof d === 'string') : [];
    const where = document.getElementById('storage-notice-dirs');
    if(where) where.textContent = list.join(' · ');
    el.classList.toggle('show', list.length > 0);
}

function _applyRoleUI(){
    if(!store._currentUser) return;
    const lbl = document.getElementById('user-label');
    if(lbl) lbl.textContent = store._currentUser.username;
    const info = document.getElementById('user-info-row');
    if(info){
        const badge = `<span class="role-badge ${escapeHTML(store._currentUser.role)}">${escapeHTML(roleLabel(store._currentUser.role))}</span>`;
        info.innerHTML = `<b>${escapeHTML(store._currentUser.username)}</b> ${badge}`;
    }
    if(store._currentUser.role === 'viewer'){
        document.body.classList.add('viewer-mode');
        // Verifica (btn-drift) rileva + scrive nel documento (markDirty): come l'ex Sync,
        // è privilegiata → disabilitata per i viewer. btn-topology resta cliccabile.
        ['btn-save','btn-drift','btn-topology'].forEach(id=>{
            const el=document.getElementById(id);
            if(id==='btn-topology') return;
            if(el){ el.disabled=true; el.title='Richiede privilegi amministratore'; }
        });
        document.querySelectorAll('.admin-only').forEach(el=>{
            if(!el.classList.contains('viewer-ok')) el.style.display='none';
        });
        document.querySelectorAll('[class*="viewer-ok"]').forEach(el=>el.style.display='');
        installViewerLock();   // l'app non si scrive: pannello bloccato con la scritta «Sola lettura», comandi di scrittura spenti, libreria ferma
    }
    if (store._currentUser.role === 'technician') {
        document.body.classList.add('technician-mode');
        document.querySelectorAll('.admin-only').forEach(el => { el.hidden = true; });
        document.querySelectorAll('.viewer-ok').forEach(el => { el.style.display = ''; });
        refreshTechnicianUI();
    }
}

async function doLogout(){
    closeUserMenu();
    await fetch('/api/auth/logout',{method:'POST'});
    window.location.href='/login';
}

function toggleUserMenu(){
    const d=document.getElementById('user-dropdown');
    if(d) d.style.display=d.style.display==='none'?'block':'none';
}

function closeUserMenu(){
    const d=document.getElementById('user-dropdown');
    if(d) d.style.display='none';
}

// Scegliere una voce chiude il menu (la lingua no: si sceglie guardando la pagina cambiare). In fase di CATTURA, prima che la voce apra la sua
// finestra: il fuoco passa al pulsante del menu, cosi' la finestra, chiudendosi, lo restituisce a un pulsante che si vede.
if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('click', (e) => {
        const item = e.target && e.target.closest && e.target.closest('#user-dropdown .user-menu-item');
        if (!item) return;
        closeUserMenu();
        const btn = document.getElementById('btn-user');
        if (btn && btn.focus) btn.focus({ preventScroll: true });
    }, true);
}

function toggleImpExpMenu(){
    const d=document.getElementById('impexp-dropdown');
    if(d) d.style.display=d.style.display==='none'?'block':'none';
}

export function closeImpExpMenu(){   // ASSE B: importata da app-csv-import.js (voce «Importa CSV»); resta in expose() per le voci EXPORT inline + export.js
    const d=document.getElementById('impexp-dropdown');
    if(d) d.style.display='none';
}

// «Report e analisi» assorbito nella Dashboard: niente più dropdown Report — resta la
// sola «Storia modifiche» come bottone header autonomo (data-act="report-audit"). Il
// toggle del menu è stato ritirato. closeReportMenu resta come no-op difensivo: la
// chiama ancora openL3Report (app-l3) dopo l'assorbimento; senza dropdown è innocua.
export function closeReportMenu(){
    const d=document.getElementById('report-dropdown');
    if(d) d.style.display='none';
}

document.addEventListener('click', e=>{
    if(!e.target.closest('#user-menu-wrap')) closeUserMenu();
    if(!e.target.closest('#impexp-menu-wrap')) closeImpExpMenu();
    // Popover "Automazioni rete": chiudi cliccando fuori, ma il badge auto-poll
    // (#autopoll-badge, nell'area di stato) lo APRE → escludilo dalla chiusura.
    if(!e.target.closest('#automation-menu-wrap') && !e.target.closest('#autopoll-badge')){
        const a=document.getElementById('automation-dropdown'); if(a) a.style.display='none';
    }
    if(!e.target.closest('#rack-menu-wrap')) closeRackMenu();
    if(!e.target.closest('#floor-menu-wrap')) closeFloorMenu();
});

// ASSE B: aperta/switch-tab del modale «Utenti e accessi» sono chiamate cross-modulo
// da app-ai.js (empty-state «Configura») → export ESM diretto invece del vecchio
// bareword-su-window (che, non essendo openUserManager mai in expose(), falliva la
// guardia `typeof` e non apriva il modale). Vedi [[frontend-architettura-stato]].
export function openUserManager(){
    document.getElementById('user-manager-overlay').classList.add('open');
    // Reset allo stato iniziale: tab Utenti, reveal token nascosto.
    _tokensLoaded = false;
    umSwitchTab('users');
    const rev = document.getElementById('tk-reveal'); if(rev) rev.classList.remove('show');
    umLoadUsers();
}

// Tab del modale "Utenti e accessi": Utenti ↔ Token API. I token si caricano
// pigramente alla prima apertura del tab (una volta per apertura del modale).
export function umSwitchTab(name){
    const tabs = ['users', 'perm', 'sso', 'tokens'];   // l'Assistente AI è passato a «Impostazioni» (src/app-settings.js); l'Accesso (SSO) e' arrivato da li' e sta prima dei Token API
    if(!tabs.includes(name)) name = 'users';
    for(const tn of tabs){
        const tab = document.getElementById('um-tab-' + tn);
        const pane = document.getElementById('um-pane-' + tn);
        if(tab) tab.classList.toggle('active', tn === name);
        if(pane) pane.classList.toggle('active', tn === name);
    }
    if(name === 'tokens' && !_tokensLoaded){ _tokensLoaded = true; tkLoadTokens(); }
    const ov = document.getElementById('user-manager-overlay'); if(ov) ov.classList.toggle('um-wide', name === 'perm');   // la tabella dei permessi vuole tutta la larghezza
    if(name === 'sso'){ loadSso(); loadMfaAdmin(); }   // le regole dei provider e il secondo fattore (src/app-settings-sso.js, app-settings-mfa.js): si rileggono a ogni apertura
    if(name === 'perm') loadPerm();   // la tabella dei permessi (src/app-settings-perm.js): si rilegge a ogni apertura
}

function closeUserManager(){
    document.getElementById('user-manager-overlay').classList.remove('open');
}

async function umLoadUsers(){
    const list = document.getElementById('um-user-list');
    list.innerHTML='<i class="fas fa-spinner fa-spin" style="color:var(--text-muted)"></i> Caricamento...';
    try {
        const responses = await Promise.all(['/api/auth/users', '/api/projects'].map(path => fetch(path)));
        if (responses.some(r => !r.ok)) throw new Error();
        const [users, projects] = await Promise.all(responses.map(r => r.json()));
        if(!users.length){ list.innerHTML=`<div style="color:var(--text-muted);font-size:var(--fs-sm)">${t('pnl.sys.noUsers')}</div>`; return; }
        list.innerHTML = users.map(u=>`
            <div class="um-user-row">
                <span class="um-user-name">${escapeHTML(u.username)}
                    ${u.id===store._currentUser?.id?`<span style="font-size:var(--fs-2xs);color:var(--text-muted)"> ${t('pnl.sys.youMarker')}</span>`:''}
                </span>
                <span class="role-badge ${escapeHTML(u.role)}">${escapeHTML(roleLabel(u.role))}</span>
                <span class="um-user-date">${u.createdAt?.substring(0,10)||''}</span>
                ${u.id!==store._currentUser?.id?`
                <details class="um-access"><summary>${escapeHTML(t('um.access'))}</summary>
                  <label>${escapeHTML(t('um.role'))} <select data-um-role data-change="um-role-select">
                    ${['viewer','technician','admin'].map(role => `<option value="${role}" ${role === u.role ? 'selected' : ''}>${escapeHTML(roleLabel(role))}</option>`).join('')}
                  </select></label>
                  <fieldset ${u.role === 'technician' ? '' : 'hidden'}><legend>${escapeHTML(t('um.writableProjects'))}</legend>
                    ${projects.map(p => `<label><input type="checkbox" value="${Number(p.id)}" ${u.editProjects?.includes(p.id) ? 'checked' : ''}> ${escapeHTML(p.name)}</label>`).join('')}
                  </fieldset>
                  <button class="um-btn primary" data-act="um-toggle-role" data-id="${u.id}">${escapeHTML(t('save.label'))}</button>
                </details>
                <button class="um-btn danger row-del" style="padding:3px 8px;font-size:var(--fs-xs)"
                    data-act="um-del-user" data-id="${u.id}">
                    <i class="fas fa-trash"></i>
                </button>`:'<span style="width:100px"></span>'}
            </div>`).join('');
    } catch(_){ list.innerHTML=`<span style="color:#f85149">${t('pnl.sys.errLoadUsers')}</span>`; }
}

async function umCreateUser(){
    const user=document.getElementById('um-new-username').value.trim();
    const pwd =document.getElementById('um-new-password').value;
    const role=document.getElementById('um-new-role').value;
    const msg =document.getElementById('um-new-msg');
    msg.className='um-msg';
    if(!user||!pwd){ msg.textContent='Compila tutti i campi'; msg.className='um-msg err'; return; }
    try {
        const r=await fetch('/api/auth/users',{method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({username:user,password:pwd,role})});
        const d=await r.json();
        if(d.ok){
            msg.textContent=`Utente "${user}" creato con successo`; msg.className='um-msg ok';
            document.getElementById('um-new-username').value='';
            document.getElementById('um-new-password').value='';
            umLoadUsers();
        } else { msg.textContent=d.error||'Errore'; msg.className='um-msg err'; }
    } catch(_){ msg.textContent=t('pnl.sys.networkError'); msg.className='um-msg err'; }
}

async function umToggleRole(id, btn){
    const form = btn.closest('.um-access');
    const role = form.querySelector('[data-um-role]').value;
    const body = { role };
    if (role === 'technician') body.editProjects = [...form.querySelectorAll('input:checked')].map(el => Number(el.value));
    btn.disabled=true;
    try {
        const r=await fetch(`/api/auth/users/${id}`,{method:'PUT',headers:{'Content-Type':'application/json'},
            body:JSON.stringify(body)});
        const d=await r.json();
        if(d.ok) umLoadUsers();
        else { alert(d.error); btn.disabled=false; }
    } catch(_){ alert(t('pnl.sys.networkError')); btn.disabled=false; }
}

async function umDeleteUser(id, btn){
    if(!confirm(t('msg.ui.deleteUser'))) return;
    btn.disabled=true;
    try {
        const r=await fetch(`/api/auth/users/${id}`,{method:'DELETE'});
        const d=await r.json();
        if(d.ok) umLoadUsers();
        else { alert(d.error); btn.disabled=false; }
    } catch(_){ btn.disabled=false; }
}

function openChangePassword(){
    const ov=document.getElementById('chpwd-overlay');
    ov.style.display='flex';
    ['chpwd-old','chpwd-new','chpwd-confirm'].forEach(id=>{ const el=document.getElementById(id); if(el) el.value=''; });
    const msg=document.getElementById('chpwd-msg'); if(msg) msg.className='um-msg';
}

function closeChangePassword(){
    document.getElementById('chpwd-overlay').style.display='none';
}

async function umChangePassword(){
    const oldPwd = document.getElementById('chpwd-old').value;
    const newPwd = document.getElementById('chpwd-new').value;
    const confirm= document.getElementById('chpwd-confirm').value;
    const msg    = document.getElementById('chpwd-msg');
    msg.className='um-msg';
    if(!oldPwd||!newPwd||!confirm){ msg.textContent='Compila tutti i campi'; msg.className='um-msg err'; return; }
    if(newPwd!==confirm){ msg.textContent='Le nuove password non coincidono'; msg.className='um-msg err'; return; }
    // La lunghezza minima la dice il SERVER (MIN_PASSWORD_LEN di auth.js, con il suo messaggio, prima di ogni
    // confronto bcrypt): qui c'era un «6» che non era il suo 8, e una password di 7 caratteri passava il
    // controllo della pagina per farsi rifiutare dopo.
    try {
        // La rotta del PROPRIO cambio password, con la password attuale dentro (la verifica il server). Prima il
        // dialogo faceva un login «di controllo» e poi `PUT /api/auth/users/<io>`, che e' una rotta da
        // amministratore: un visualizzatore prendeva 403, e un amministratore vedeva «Password aggiornata» ma
        // alla richiesta dopo la sessione era morta (il PUT azzera quelle dell'utente, anche la sua).
        const r=await fetch('/api/auth/password',{method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({currentPassword:oldPwd,newPassword:newPwd})});
        const d=await r.json();
        if(d.ok){
            msg.textContent='Password aggiornata'; msg.className='um-msg ok';
            _showPasswordNotice(false);   // ora la password l'ha scelta una persona: l'avviso non ha piu' ragione
        }
        else { msg.textContent=d.error||'Errore'; msg.className='um-msg err'; }
    } catch(_){ msg.textContent=t('pnl.sys.networkError'); msg.className='um-msg err'; }
}

// ===== Token API (tab del modale "Utenti e accessi") =====

async function tkLoadTokens(){
    const list = document.getElementById('tk-list');
    if(!list) return;
    list.innerHTML='<i class="fas fa-spinner fa-spin" style="color:var(--text-muted)"></i>';
    try {
        const r = await fetch('/api/auth/tokens');
        const tokens = await r.json();
        if(!Array.isArray(tokens) || !tokens.length){
            list.innerHTML=`<div style="color:var(--text-muted);font-size:var(--fs-sm)">${t('tk.none')}</div>`; return;
        }
        // ⚠️ «non scade», «scade il…» e «è SCADUTO» sono tre cose diverse: un token
        // morto deve vedersi, o l'admin cerca altrove il motivo per cui lo script
        // non entra più. (Il commento sta QUI e non dentro al template: nel template
        // sarebbe un'interpolazione, e il cricchetto dell'escaping la conta.)
        list.innerHTML = tokens.map(tk=>`
            <div class="tk-row">
                <i class="fas fa-key tk-key"></i>
                <div class="tk-main">
                    <div class="tk-label">${escapeHTML(tk.label)}</div>
                    <div class="tk-prefix">${escapeHTML(tk.prefix||'')}…</div>
                </div>
                <div class="tk-meta">
                    <div>${t('tk.created2')} ${tk.createdAt?escapeHTML(tk.createdAt.substring(0,10)):''}</div>
                    ${tk.lastUsedAt
                        ? `<div class="tk-used">${t('tk.lastUse')} ${escapeHTML(tk.lastUsedAt.substring(0,10))}</div>`
                        : `<div style="opacity:.7">${t('tk.never')}</div>`}
                    ${tk.expired
                        ? `<div style="color:#f85149">${t('tk.expired')}</div>`
                        : tk.expiresAt
                            ? `<div>${t('tk.expires')} ${escapeHTML(tk.expiresAt.substring(0,10))}</div>`
                            : ''}
                </div>
                <button class="um-btn danger row-del" style="padding:5px 9px;font-size:var(--fs-xs)"
                    data-act="tk-revoke" data-id="${tk.id}" title="${escapeHTML(t('tk.revoke'))}">
                    <i class="fas fa-trash"></i>
                </button>
            </div>`).join('');
    } catch(_){ list.innerHTML=`<span style="color:#f85149">${t('tk.errLoad')}</span>`; }
}

async function tkCreateToken(){
    const labelEl = document.getElementById('tk-new-label');
    const label = labelEl.value.trim();
    const msg = document.getElementById('tk-new-msg');
    msg.className='um-msg';
    if(!label){ msg.textContent=t('tk.labelRequired'); msg.className='um-msg err'; return; }
    // Scadenza in giorni: vuoto/0 = non scade, che è il comportamento di sempre.
    // Si dichiara alla creazione perché è l'unico momento in cui si sa a cosa serve
    // il token: un token di CI vive quanto la campagna, uno di dashboard per sempre.
    const daysEl = document.getElementById('tk-new-days');
    const days = daysEl ? parseInt(daysEl.value, 10) : NaN;
    // Scritta ma sbagliata («-5», «1e» che il campo numero svuota) non diventa in silenzio «non scade»: si dice e non si crea niente.
    if(daysEl && (daysEl.validity && daysEl.validity.badInput || (daysEl.value.trim() !== '' && !(Number(daysEl.value) >= 0)))){
        msg.textContent = t('tk.badDays'); msg.className = 'um-msg err'; return;
    }
    const body = { label };
    if(Number.isFinite(days) && days > 0) body.expiresInDays = days;
    try {
        const r = await fetch('/api/auth/tokens',{method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify(body)});
        const d = await r.json();
        if(d && d.token){
            _lastToken = d.token;
            document.getElementById('tk-reveal-code').textContent = d.token;
            document.getElementById('tk-reveal').classList.add('show');
            const cb = document.getElementById('tk-copy-btn');
            if(cb) cb.innerHTML=`<i class="fas fa-copy"></i> ${escapeHTML(t('tk.copy'))}`;
            labelEl.value='';
            if(daysEl) daysEl.value='';
            tkLoadTokens();
        } else { msg.textContent=(d&&d.error)||t('tk.errCreate'); msg.className='um-msg err'; }
    } catch(_){ msg.textContent=t('pnl.sys.networkError'); msg.className='um-msg err'; }
}

function tkCopyToken(){
    const btn = document.getElementById('tk-copy-btn');
    const ok = ()=>{ if(btn){ btn.innerHTML=`<i class="fas fa-check"></i> ${escapeHTML(t('tk.copied'))}`;
        setTimeout(()=>{ btn.innerHTML=`<i class="fas fa-copy"></i> ${escapeHTML(t('tk.copy'))}`; },1500); } };
    // La Clipboard API (navigator.clipboard) esiste SOLO in contesto sicuro: HTTPS
    // oppure http://localhost. Servito su un IP in HTTP (es. LAN) è `undefined`:
    // prima si tentava lì e il catch mostrava comunque "Copiato!" -> FALSO successo,
    // e col token show-once l'utente lo perdeva. Ora: Clipboard API se c'è, poi il
    // fallback execCommand (che su HTTP funziona), infine selezione per Ctrl+C manuale
    // -> mai un falso positivo.
    const selectManual = ()=>{
        const code = document.getElementById('tk-reveal-code');
        try { const rng=document.createRange(); rng.selectNodeContents(code);
              const sel=window.getSelection(); sel.removeAllRanges(); sel.addRange(rng); } catch(_){}
        if(btn){ btn.innerHTML=`<i class="fas fa-hand-pointer"></i> ${escapeHTML(t('tk.copyManual'))}`; }
    };
    const legacyCopy = ()=>{
        try {
            const ta=document.createElement('textarea'); ta.value=_lastToken;
            ta.setAttribute('readonly',''); ta.style.position='fixed'; ta.style.top='-1000px'; ta.style.opacity='0';
            document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, _lastToken.length);
            const copied = !!(document.execCommand && document.execCommand('copy'));
            document.body.removeChild(ta);
            if(copied){ ok(); return; }
        } catch(_){}
        selectManual();
    };
    if(navigator.clipboard && typeof navigator.clipboard.writeText==='function'){
        navigator.clipboard.writeText(_lastToken).then(ok, legacyCopy);
    } else {
        legacyCopy();
    }
}

async function tkRevokeToken(id, btn){
    if(!confirm(t('tk.revokeConfirm'))) return;
    btn.disabled=true;
    try {
        const r = await fetch(`/api/auth/tokens/${id}`,{method:'DELETE'});
        const d = await r.json();
        if(d && d.ok) tkLoadTokens();
        else { alert((d&&d.error)||'Error'); btn.disabled=false; }
    } catch(_){ btn.disabled=false; }
}

expose({
    initAuth,
    toggleImpExpMenu, closeImpExpMenu,
});

// ── ASSE B (ritiro onclick inline): superfici MENU UTENTE + MENU REPORT ───────
// I toggle dei due dropdown e le voci del menu utente non sono più su window: i
// bottoni le chiamano via `data-act` (event delegation). doLogout chiude già il
// menu da sé; switchLang è importata da app.js. Le VOCI del menu report sono
// registrate ognuna nel MODULO che possiede la funzione (app-audit/spare/l3/wifi),
// importando `closeReportMenu` da qui — quel modulo è il proprietario del report.
// Il listener document di chiusura-fuori-click qui sopra resta valido (i bottoni
// data-act sono DENTRO il rispettivo #*-menu-wrap → non lo attivano).
//
// MODALE «Utenti e accessi» + «Cambia password»: tutta la superficie è ora
// delegata (statici in netmapper.html + righe utente/token generate qui via
// template). I bottoni «X»/«Chiudi» chiudono sempre; il backdrop chiude SOLO se il
// click è sull'overlay stesso (guardia ev.target===el, ex `if(event.target===this)`).
// Le righe dinamiche passano l'id via data-id e l'elemento-bottone come `btn` (per
// disabilitarlo). openUserManager/openChangePassword restano funzioni-modulo
// (chiamate dalle voci del menu utente); umLoadUsers/tkLoadTokens sono interne.
registerChangeActions({
    'um-role-select': el => { el.closest('.um-access').querySelector('fieldset').hidden = el.value !== 'technician'; },
});
registerClickActions({
    'user-menu-toggle':  () => toggleUserMenu(),
    'user-manager-open': () => { openUserManager(); closeUserMenu(); },
    'change-password':   () => { openChangePassword(); closeUserMenu(); },
    'pwd-notice-dismiss':() => _showPasswordNotice(false),
    'storage-notice-dismiss':() => _showStorageNotice([]),
    'lang-switch':      (el) => switchLang(el.dataset.lang),
    'logout':            () => doLogout(),
    // Menu Import/Export (header): toggle + la voce «Importa JSON» (owned qui). La voce
    // «Importa CSV» è registrata in app-csv-import.js (OWNER di openCsvImport, importa di
    // là closeImpExpMenu → nessun ciclo verso app-types). Le voci di EXPORT (JSON/PDF/
    // etichette) restano onclick inline: chiamano export.js (classic <script>);
    // migrarle richiederebbe una lettura win.* → romperebbe il tetto Asse A.
    'impexp-toggle':      () => toggleImpExpMenu(),
    'impexp-import-json': () => { document.getElementById('json-upload').click(); closeImpExpMenu(); },
    // Modale utenti/accessi
    'um-backdrop':   (el, ev) => { if (ev.target === el) closeUserManager(); },
    'um-close':      () => closeUserManager(),
    'um-switch-tab': (el) => umSwitchTab(el.dataset.tab),
    'um-create-user':() => umCreateUser(),
    'um-toggle-role':(el) => umToggleRole(Number(el.dataset.id), el),
    'um-del-user':   (el) => umDeleteUser(Number(el.dataset.id), el),
    'tk-create':     () => tkCreateToken(),
    'tk-copy':       () => tkCopyToken(),
    'tk-revoke':     (el) => tkRevokeToken(Number(el.dataset.id), el),
    // Modale cambio password
    'chpwd-backdrop':(el, ev) => { if (ev.target === el) closeChangePassword(); },
    'chpwd-close':   () => closeChangePassword(),
    'chpwd-submit':  () => umChangePassword(),
});
