// ============================================================
// IL MIO ACCOUNT — la finestra personale, per OGNI ruolo (voce del menu utente): la password e il codice a due fattori del proprio account.
//
// Le Impostazioni sono dell'amministratore; qui ognuno regola il suo. Chi entra dal provider aziendale (account SSO) non ha una password né un
// codice locale: la finestra lo dice e non offre né l'una né l'altro. Il riquadro del codice è src/app-settings-mfa.js (server: server/mfa.js).
// ============================================================
import { t } from './_bridge.js';
import { registerClickActions } from './app-delegation.js';
import { loadMfa } from './app-settings-mfa.js';

const $ = (id) => document.getElementById(id);
const ROLE_KEY = { admin: 'set.sso.role.admin', technician: 'set.sso.role.technician', viewer: 'set.sso.role.viewer' };

export async function openAccount() {
    const ov = $('account-overlay');
    if (!ov) return;
    ov.classList.add('open');
    const me = await fetch('/api/auth/me').then((r) => r.json()).catch(() => null);
    const u = me && me.user;
    const who = $('account-who');
    if (who) who.textContent = u ? u.username + ' · ' + t(ROLE_KEY[u.role] || 'set.sso.role.viewer') : '';
    const sso = !!(u && u.sso);
    const pw = $('account-pw-card'), note = $('account-sso'), box = $('account-mfa');
    if (pw) pw.style.display = sso ? 'none' : '';
    if (note) note.style.display = sso ? '' : 'none';
    if (box) box.style.display = sso ? 'none' : '';
    if (u && !sso) loadMfa();
}

function closeAccount() {
    const ov = $('account-overlay');
    if (ov) ov.classList.remove('open');
}

registerClickActions({
    'account-open': () => { const d = $('user-dropdown'); if (d) d.style.display = 'none'; openAccount(); },
    'account-close': () => closeAccount(),
    'account-backdrop': (el, ev) => { if (ev.target === el) closeAccount(); },
});
