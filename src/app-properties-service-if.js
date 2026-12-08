// ============================================================
// PROPERTIES — «Interfacce di servizio»: le interfacce che il lettore NON numera come porte, e la scelta della persona.
//
// Un apparato può elencare accanto alle porte anche interfacce che non sono porte del bridge ma ne portano il MAC (la scheda della CPU, il bridge, una
// porta di gestione fuori banda): da fuori sono identiche, e nessuno standard le distingue (drivers/snmp.js, `serviceInterfaces`). Non si cancellano e non si
// numerano: stanno qui, e la persona dice cos'è ognuna — di servizio (come arriva), una PORTA (si aggiunge in coda alla prossima lettura) o da IGNORARE.
// La scelta si salva nel progetto (`node.ifaceRoles`, per nome) e vale per ogni lettura dopo. Manual-first: la regola propone, la persona decide.
// ============================================================
import { t } from './_bridge.js';
import { escapeHTML } from './app-util.js';
import { renderProps } from './app-properties.js';
import { nodeById, markDirty, pushHistory, logAudit, _showToast } from './app.js';
import { pollSNMP } from './app-snmp.js';
import { registerChangeActions } from './app-delegation.js';

registerChangeActions({ 'iface-role': (el) => setIfaceRole(el.dataset.nid, el.dataset.ifname, el.value) });

const _key = (s) => String(s == null ? '' : s).trim().toLowerCase();

/** Il riquadro sotto il «numero di porte» del nodo; vuoto se l'apparato non ha interfacce di servizio. */
export function _serviceIfHtml(n){
    if(!n || !Array.isArray(n.serviceInterfaces) || !n.serviceInterfaces.length) return '';
    const e = escapeHTML;
    // Le righe si costruiscono UNA per volta, ognuna gia' escapata: chi legge (e lo scanner anti-XSS) vede che non passa niente di grezzo.
    const rows = [];
    for(const s of n.serviceInterfaces){
        const role = s.role === 'ignore' ? 'ignore' : 'service';
        const opts = [];
        for(const r of ['service', 'port', 'ignore']) opts.push(`<option value="${e(r)}"${r === role ? ' selected' : ''}>${e(t('svcif.role.' + r))}</option>`);
        const stato = s.up === true ? ` · ${t('svcif.up')}` : (s.up === false ? ` · ${t('svcif.down')}` : '');
        rows.push(`<div class="svcif-row" style="display:flex;gap:8px;align-items:center;justify-content:space-between;margin-top:6px${role === 'ignore' ? ';opacity:.6' : ''}">
    <span><b>${e(s.name)}</b><span style="color:var(--text-muted)"> ${e(s.mac || '')}${e(stato)}</span></span>
    <select data-change="iface-role" data-no-manual="1" data-nid="${e(n.id)}" data-ifname="${e(s.name)}" aria-label="${e(t('svcif.roleLabel', { name: s.name }))}">${opts.join('')}</select>
  </div>`);
    }
    return `<div class="svcif-box" style="margin-top:8px;padding:8px 10px;border:1px solid var(--panel-border);border-radius:var(--radius-md);background:var(--surface-2);font-size:var(--fs-xs)">
  <div style="font-weight:600"><i class="fas fa-microchip"></i> ${e(t('svcif.title', { n: n.serviceInterfaces.length }))}</div>
  <div style="margin-top:4px;color:var(--text-muted)">${e(t('svcif.lead'))}</div>
  ${rows.join('')}
</div>`;
}

/** La persona decide cos'e' un'interfaccia: 'service' (com'e'), 'port' (diventa una porta alla lettura) o 'ignore'. */
export function setIfaceRole(nid, ifName, role){
    const n = nodeById(nid); if(!n) return;
    if(role !== 'service' && role !== 'port' && role !== 'ignore') return;
    const k = _key(ifName); if(!k) return;
    pushHistory();
    const roles = Object.assign({}, n.ifaceRoles);
    if(role === 'service') delete roles[k]; else roles[k] = role;
    if(Object.keys(roles).length) n.ifaceRoles = roles; else delete n.ifaceRoles;
    const riga = (n.serviceInterfaces || []).find(s => _key(s.name) === k);
    if(riga) riga.role = role === 'ignore' ? 'ignore' : 'service';
    logAudit('iface-role', { target: n.name || n.id, summary: `${ifName} → ${role}` });
    markDirty(); renderProps();
    if(role === 'port'){ _showToast(t('svcif.promoted', { name: ifName }), 'info'); pollSNMP(nid); }
}
