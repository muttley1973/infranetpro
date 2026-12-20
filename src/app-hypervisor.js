// ============================================================
// HYPERVISOR / HOMELAB — host di virtualizzazione + editor "Macchine virtuali"
// ============================================================
// Due tipi condividono questo motore (flag TYPES.hostsVms): `hypervisor` (rack,
// datacenter) e `homelab` (floor, prosumer). Le VM vivono in `node.vms[]`
// TOP-LEVEL (come node.radios[] degli AP), NON nello spec: ogni VM dichiara la
// VLAN del suo port-group (vNIC). L'unione delle VLAN delle VM alimenta
// carriedVlans() (lib/vlan-trunk.js) → l'uplink dell'host diventa TRUNK derivato
// che porta tutte le VLAN, native = mgmtVlan. Stesso identico meccanismo dei BSS
// di un AP: nessuna logica di trunk nuova, solo una sorgente di VLAN in più.
//
// MODULO ESM, e da oggi SENZA letture da window: nucleo, VLAN, render e pannelli
// arrivano per import. L'ultima ad andarsene è `parseVlanList`, che aveva il
// ripiego più silenzioso di tutti: se il parser non c'era la lista usciva VUOTA,
// e la VLAN appena dichiarata su una vNIC non entrava nella palette del progetto
// — restava disegnata col colore di ripiego di un numero sconosciuto, senza che
// niente lo dicesse. `t` arriva dal ponte, e si pubblica ancora con expose():
// gli onclick/onchange dell'HTML girano in scope PAGINA, e lì i nomi si
// risolvono bare.

import { expose, t } from './_bridge.js';
import { store } from './store.js';   // ritiro ponte fase 3: selId/selType dopo l'assorbimento
import { escapeHTML, normalizeMacAddress } from './app-util.js';
import { postSnmpRead } from './app-snmp.js';   // POST di UNA lettura SNMP con scadenza lato client (mai `fetch` nudo su /api/poll)
import { isValidIpv6 } from '../lib/ipv6.js';
import { nodeById, markDirty, pushHistory, recordSnapshot, _invalidateIdx, getNodeDisplayName, _showToast, _removeNodeById, _nextNodeId } from './app.js';   // ritiro ponte: funzioni del nucleo (ex win.*)
import { propagateVlans, _ensureVlanColor } from './app-vlan-autopoll.js';   // ritiro ponte fase 2: funzioni (ex win.*)
import { renderProps, _buildDeviceBrandModelPreview, _propsSectionIsOpen, _buildInventoryFieldsHtml } from './app-properties.js';   // ritiro ponte fase 2+: funzioni/builder (ex win.*)
import { renderAll } from './app-render-core.js';   // ritiro ponte fase 2: funzioni (ex win.*)
import { TYPES } from './app-types.js';   // catalogo tipi (hostsVms/isPassive/hasIP) per l'assorbimento VM
import { registerClickActions, registerChangeActions } from './app-delegation.js';   // ASSE B: lista VM + scheda VM senza handler inline
import { _openMgmt } from './app-management.js';   // apertura console di management (stessa strategia dei device)
import { openAllVmSections } from './app-properties-vm.js';   // una VM nuova si apre con tutte le sezioni (ciclo benigno: solo a runtime)
import { vmNics, vmPrimaryIp, migrateVmNics, nextVmNicId, VM_FLAT_NET_FIELDS, VM_NIC_FIELDS, buildVmIdentityIndex, findVmForRow } from '../lib/vm-nics.js';   // vNIC: lib pura importata ESM (come lib/ipv6.js)
import { osIconHtmlFor } from '../lib/os-icon.js';   // icona OS dal guest-OS della VM (lib pura)
import { parseVlanList } from '../lib/vlan-trunk.js';   // il parser VLAN canonico, lo stesso di carriedVlans: una vNIC su un trunk puo' dichiararne piu' d'una
import { VM_LIFECYCLES } from '../lib/device-status.js';   // il ciclo di vita dichiarabile di una VM (planned, staged, failed, decommissioning)
import { vmStateConflict, presenceView } from '../lib/vm-presence.js';   // dichiarata una cosa, la rete ne dice un'altra? (lib pura, la prova la scrive la Verifica)

// Piattaforme datacenter (hypervisor) e homelab: liste diverse, stesso campo
// `hvPlatform`. Tutte on-prem (il cloud pubblico è un modello a sé, fuori scope).
const _HV_PLATFORMS = [
    ['esxi',       'VMware ESXi / vSphere'],
    ['hyperv',     'Microsoft Hyper-V'],
    ['azurelocal', 'Azure Local / Stack HCI'],
    ['proxmox',    'Proxmox VE'],
    ['xcpng',      'XenServer / XCP-ng'],
    ['nutanix',    'Nutanix AHV'],
    ['kvm',        'KVM / oVirt / RHV'],
    ['altro',      '—'],
];
const _LAB_PLATFORMS = [
    ['proxmox', 'Proxmox VE'],
    ['esxi',    'VMware ESXi'],
    ['truenas', 'TrueNAS Scale'],
    ['unraid',  'Unraid'],
    ['docker',  'Docker / Portainer'],
    ['hyperv',  'Hyper-V'],
    ['kvm',     'KVM / libvirt'],
    ['altro',   '—'],
];
// (I sistemi guest vivono ora in app-properties-vm.js, dove si editano: la lista
// compatta dell'host non mostra piu' la select del sistema operativo.)

// Risorse allocate alla VM: campi NUMERICI dichiarati a mano (manual-first).
// Stessa triade dei modelli di riferimento del settore (NetBox: vcpus/memory/disk):
// servono al capitolo «Macchine virtuali» del dossier di consegna, dove il cliente
// vuole sapere quanto pesa ogni VM sull'host. ② no-invenzioni: nessun default —
// campo vuoto o non positivo = risorsa NON dichiarata, quindi cancellata dal record
// (il report stampa «—», non uno zero che sembrerebbe una misura).
const _VM_NUM_FIELDS = { vcpu: 'int', ramGb: 'float', diskGb: 'float' };

// ── Modello: helper VM ───────────────────────────────────────────────
function _newVmId(seed){ return 'vm' + Date.now().toString(36) + (seed || 0); }
export function _nodeVms(n){ return (n && Array.isArray(n.vms)) ? n.vms : []; }

// I bottoni/campi della sezione VM vivono NEL pannello dell'host: un click lì È
// intent esplicito su quell'host. Senza questo allineamento, dopo un single-click
// sul floor (che mette _propsExplicit=false) la guardia di _renderNodeProps
// bloccava il re-render → la VM eliminata restava a schermo fino al refresh.
// Stesso pattern di absorbNodeAsVm (guardia uniforme floor/rack).
function _propsIntentOnHost(nodeId){
    store.selId = nodeId; store.selType = 'node'; store._propsExplicit = true;
}

// Aggiunge una VM vuota (running) all'host e ri-renderizza.
function addVm(nodeId){
    const n = nodeById(nodeId); if(!n) return;
    if(typeof pushHistory === 'function') pushHistory();
    if(!Array.isArray(n.vms)) n.vms = [];
    const id = _newVmId(n.vms.length);
    n.vms.push({ id });   // stato NON dichiarato alla creazione: "non specificato" finché l'utente o SNMP lo determina
    markDirty(); if(typeof renderAll === 'function') renderAll();
    // Una VM appena creata e' vuota: si apre subito la sua scheda, dove c'e' il
    // nome (nella lista comparirebbe come "(senza nome)"). openVmProps allinea
    // gia' selezione+intent e ri-renderizza il pannello. Le sezioni si riaprono TUTTE: lo stato e' condiviso
    // fra le VM, e con «Identita'» chiusa su un'altra il campo Nome della nuova non si vedeva.
    openAllVmSections();
    openVmProps(nodeId, id);
    return id;
}

// Aggiorna un campo di una VM (identità, risorse, consegna: NON la rete, che
// vive nelle vNIC — vedi updateVmNic).
function updateVm(nodeId, vmId, field, value){
    const n = nodeById(nodeId); if(!n || !Array.isArray(n.vms)) return;
    const vm = n.vms.find(v => v && v.id === vmId); if(!vm) return;
    const v = String(value == null ? '' : value).trim();
    if(field === 'status' && v && VM_LIFECYCLES.indexOf(v) < 0) return;   // scala chiusa: un ciclo di vita fuori elenco non entra
    if(_VM_NUM_FIELDS[field]){
        const num = _VM_NUM_FIELDS[field] === 'int' ? parseInt(v, 10) : parseFloat(v);
        if(Number.isFinite(num) && num > 0) vm[field] = num; else delete vm[field];
    }
    else if(field === 'state' && v === 'auto'){
        // Ridata alla rete: se l'ultima Verifica l'ha vista (o provata assente) da poco, lo stato e' gia' quello.
        const k = (presenceView(vm.proof) || {}).kind;
        if(k === 'seen' || k === 'gone'){ vm.state = k === 'seen' ? 'running' : 'stopped'; vm.stateAuto = true; }
        else { delete vm.state; delete vm.stateAuto; }
    }
    else if(v) vm[field] = v; else delete vm[field];
    // Ogni scrittura di una persona sullo stato lo rende SUO: da qui la Verifica non lo tocca piu'
    // (`stateAuto` e' il segno che l'aveva scritto la Verifica — lib/vm-presence.js `followedState`).
    if(field === 'state' && v !== 'auto') delete vm.stateAuto;
    // Da DOVE stai editando cambia dove deve restare il pannello:
    //  · dalla SCHEDA della VM → si resta sulla scheda (realinearla all'host la
    //    chiuderebbe a ogni campo committato: si compilava un campo e si veniva
    //    sbattuti fuori);
    //  · dalla LISTA dell'host (bottone stato della riga) → vale l'intento
    //    sull'host, come per add/remove (guardia _propsExplicit, vedi 76ª).
    if(store.selType === 'vm' && store.selVmId === vmId && store.selId === nodeId) store._propsExplicit = true;
    else _propsIntentOnHost(nodeId);
    markDirty(); renderProps(); if(typeof renderAll === 'function') renderAll();
}

// ── vNIC: le interfacce di rete virtuali della VM ────────────────────
// Una VM può averne più d'una (firewall virtuale WAN/LAN/DMZ, server con NIC di
// produzione + backup). Il modello sta in vm.nics[] (lib/vm-nics.js).
//
// ⚠️ Una vNIC NON è una porta fisica: non ha un cavo e non compare in
// state.ports. Non si dichiara nemmeno da quale NIC fisica dell'host esca il
// traffico — con un vSwitch in teaming lo decide la policy di bilanciamento, e
// scriverlo sarebbe un'invenzione. Il legame col resto della rete passa dai tre
// agganci che il progetto già ha: VLAN → trunk derivato dell'uplink dell'host ·
// MAC → device documentato nel Drift · IP → audit IPAM.
//
// Garantisce la forma nuova PRIMA di scrivere: una VM ancora coi campi piatti
// (progetto aperto e non ancora ri-salvato) viene migrata qui, non a metà.
function _ensureVmNics(vm){
    if(!Array.isArray(vm.nics)){
        vm.nics = migrateVmNics(vm) || [];
        VM_FLAT_NET_FIELDS.forEach(f => { delete vm[f]; });
    }
    return vm.nics;
}

function _findVm(nodeId, vmId){
    const n = nodeById(nodeId); if(!n || !Array.isArray(n.vms)) return null;
    const vm = n.vms.find(v => v && v.id === vmId);
    return vm ? { n, vm } : null;
}

// Ri-render + intent: identico a updateVm (si resta sulla scheda se e' da lì
// che stai editando, altrimenti vale l'intento sull'host).
function _afterVmWrite(nodeId, vmId, alsoRenderAll){
    if(store.selType === 'vm' && store.selVmId === vmId && store.selId === nodeId) store._propsExplicit = true;
    else _propsIntentOnHost(nodeId);
    markDirty(); renderProps();
    if(alsoRenderAll && typeof renderAll === 'function') renderAll();
}

// Scrive un campo di UNA vNIC. Se l'id non esiste ancora la scheda viene creata:
// la scheda VM mostra sempre una prima riga vuota, e digitarci dentro È il gesto
// che la crea (senza costringere a premere "aggiungi" per la prima).
export function updateVmNic(nodeId, vmId, nicId, field, value){
    const found = _findVm(nodeId, vmId); if(!found) return;
    if(VM_NIC_FIELDS.indexOf(field) < 0) return;      // catalogo chiuso: nessun campo fantasma
    const { vm } = found;
    const nics = _ensureVmNics(vm);
    let v = String(value == null ? '' : value).trim();
    if(field === 'mac' && v) v = normalizeMacAddress(v);
    let nic = nics.find(x => x && x.id === nicId);
    if(!nic){
        if(!v) return;                                // niente da salvare: non creare una scheda vuota
        nic = { id: nicId || nextVmNicId(vm) };
        nics.push(nic);
    }
    if(v) nic[field] = v; else delete nic[field];
    if(v && field === 'mac' && !/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(v)) _showToast(t('msg.ui.macOdd', { v: v.slice(0, 40) }), 'warn');
    if(v && ((field === 'ip' && !/^((25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(25[0-5]|2[0-4]\d|1?\d?\d)(\/\d{1,2})?$/.test(v)) || (field === 'ip6' && !isValidIpv6(v.split('/')[0])))) _showToast(t('msg.ui.addrOdd', { v: v.slice(0, 40) }), 'warn');
    if(field === 'vlan'){
        const list = parseVlanList(nic.vlan);
        if(typeof _ensureVlanColor === 'function') list.forEach(x => { if(x > 1) _ensureVlanColor(x); });
        if(typeof _invalidateIdx === 'function') _invalidateIdx();
        if(typeof propagateVlans === 'function') propagateVlans();
    }
    _afterVmWrite(nodeId, vmId, field === 'vlan' || field === 'ip' || field === 'mac');
}

export function addVmNic(nodeId, vmId){
    const found = _findVm(nodeId, vmId); if(!found) return;
    if(typeof pushHistory === 'function') pushHistory();
    const nics = _ensureVmNics(found.vm);
    nics.push({ id: nextVmNicId(found.vm) });
    _afterVmWrite(nodeId, vmId, false);
}

export function removeVmNic(nodeId, vmId, nicId){
    const found = _findVm(nodeId, vmId); if(!found) return;
    const nics = _ensureVmNics(found.vm);
    const i = nics.findIndex(x => x && x.id === nicId); if(i < 0) return;
    if(typeof pushHistory === 'function') pushHistory();
    nics.splice(i, 1);
    // Via una scheda spariscono il suo IP dall'IPAM, il suo MAC dai documentati
    // e la sua VLAN dal trunk derivato: si ripropaga.
    if(typeof _invalidateIdx === 'function') _invalidateIdx();
    if(typeof propagateVlans === 'function') propagateVlans();
    _afterVmWrite(nodeId, vmId, true);
}

// Integrazione della VM: STESSO contenitore e STESSI nomi campo dei device
// (`node.integration` → `vm.integration`: driver/host/port/timeout/community e
// l'intero blocco v3 user/authProto/authPass/privProto/privPass/secLevel/context).
// Una forma sola per lo stesso concetto: il payload di poll si costruisce allo
// stesso modo, le etichette sono le stesse dell'accordion «Integrazione» del
// device, e chiunque consumi il progetto (API, contesto AI, export) trova un
// campo che conosce gia' invece di un secondo vocabolario.
// `host` VUOTO = usa l'IP della VM, come "(usa IP nodo)" sui device.
const _VM_INTG_NUM = { port: 161, timeout: 3 };
export function updateVmIntegration(nodeId, vmId, field, value){
    const n = nodeById(nodeId); if(!n) return;
    const vm = _nodeVms(n).find(v => v && v.id === vmId); if(!vm) return;
    const v = String(value == null ? '' : value).trim();
    if(!vm.integration) vm.integration = {};
    if(_VM_INTG_NUM[field] !== undefined){
        const num = parseInt(v, 10);
        if(Number.isFinite(num) && num > 0) vm.integration[field] = num; else delete vm.integration[field];
    }
    else if(v) vm.integration[field] = v;
    else delete vm.integration[field];
    if(!Object.keys(vm.integration).length) delete vm.integration;
    if(store.selType === 'vm' && store.selVmId === vmId && store.selId === nodeId) store._propsExplicit = true;
    markDirty(); renderProps();
}

// Config effettiva della VM. Il ripiego su `vm.snmp` copre i progetti toccati
// mentre la sezione portava ancora quel nome: una community gia' digitata non si
// perde. Nuove scritture vanno solo su `integration`.
export function _vmIntg(vm){ return (vm && (vm.integration || vm.snmp)) || {}; }

// Rimuove una VM dall'host.
function removeVm(nodeId, vmId){
    const n = nodeById(nodeId); if(!n || !Array.isArray(n.vms)) return;
    const i = n.vms.findIndex(v => v && v.id === vmId); if(i < 0) return;
    if(typeof pushHistory === 'function') pushHistory();
    n.vms.splice(i, 1);
    if(typeof _invalidateIdx === 'function') _invalidateIdx();
    if(typeof propagateVlans === 'function') propagateVlans();
    // Se era aperta la scheda della VM eliminata, si torna all'host: lasciare lo
    // scope 'vm' su un id inesistente mostrerebbe un pannello vuoto.
    if(store.selType === 'vm' && store.selVmId === vmId){ store.selVmId = null; store.selType = 'node'; }
    _propsIntentOnHost(nodeId);
    markDirty(); renderProps(); if(typeof renderAll === 'function') renderAll();
}


// Il contrario dell'assorbimento: la VM torna in planimetria come tile sciolto (un PC, che l'utente puo' ricambiare di tipo).
// Porta con se' l'identita' che il tile sapeva portare — nome, hostname, indirizzi e MAC della PRIMA scheda, le note —; le altre
// schede e le risorse dichiarate (vCPU, RAM, disco) non hanno un posto nel tile e si dicono nel toast. Il cavo non c'e' piu':
// all'assorbimento era stato tolto. Non elimina niente per sbaglio: e' un gesto, con annulla.
export function releaseVmToFloor(hostId, vmId){
    const host = nodeById(hostId); if(!host || !Array.isArray(host.vms)) return false;
    const i = host.vms.findIndex(v => v && v.id === vmId); if(i < 0) return false;
    const vm = host.vms[i];
    const nics = vmNics(vm);
    const first = nics[0] || {};
    const name = String(vm.name || vm.hostname || '').trim();
    pushHistory();
    // Accanto all'host (o al suo armadio, se sta nel rack), sul primo posto libero verso il basso.
    const rack = (host.x === undefined) ? (store.state.racks || []).find(r => r.id === host.rackId) : null;
    const bx = Number.isFinite(host.x) ? host.x : (rack && Number.isFinite(rack.x) ? rack.x : 200);
    const by = Number.isFinite(host.y) ? host.y : (rack && Number.isFinite(rack.y) ? rack.y : 200);
    let x = bx + 120, y = by;
    const taken = (px, py) => store.state.nodes.some(o => Number.isFinite(o.x) && Math.abs(o.x - px) < 80 && Math.abs(o.y - py) < 60);
    for(let k = 0; k < 40 && taken(x, y); k++) y += 70;
    const n = { id: _nextNodeId('pc'), type: 'pc', name: name || 'VM', x, y, ports: (TYPES.pc && TYPES.pc.ports) || 1 };
    if(vm.hostname) n.hostname = String(vm.hostname);
    if(first.ip)  n.ip  = String(first.ip);
    if(first.ip6) n.ip6 = String(first.ip6);
    if(first.mac) n.mac = String(first.mac);
    if(vm.notes)  n.notes = String(vm.notes);
    store.state.nodes.push(n);
    host.vms.splice(i, 1);
    _invalidateIdx();
    propagateVlans();
    if(store.selType === 'vm' && store.selVmId === vmId){ store.selVmId = null; store.selType = 'node'; }
    _propsIntentOnHost(hostId);
    markDirty(); renderAll(); renderProps();
    const lost = (nics.length > 1 ? 1 : 0) + ((vm.vcpu || vm.ramGb || vm.diskGb) ? 1 : 0);
    _showToast(t(lost ? 'hv.vmReleasedLost' : 'hv.vmReleased', { name: n.name }), lost ? 'warn' : 'ok');
    return true;
}

// Riepilogo di UNA riga (HTML gia' scappato): riempie lo spazio accanto al nome
// coi fatti che distinguono una VM dall'altra — ruolo, RISORSE, indirizzo.
//
// Le risorse preferiscono il valore MISURATO via SNMP a quello dichiarato, e in
// quel caso la riga porta l'icona della parabola: chi legge deve sapere se sta
// guardando una misura o una dichiarazione (② no-invenzioni). Nessun placeholder:
// cio' che non c'e' non occupa spazio.
//
// L'IP compare solo se DIVERSO dal nome mostrato: una VM assorbita da un tile
// scoperto si chiama spesso come il suo indirizzo, e ripeterlo sprecava tutta la
// larghezza utile della riga.
function _vmSummaryHtml(vm, displayName){
    const esc = s => escapeHTML(String(s == null ? '' : s));
    const seen = vm.snmpSeen || {};
    const pick = (measured, declared) => (measured != null ? { v: measured, m: true }
                                        : (declared != null ? { v: declared, m: false } : null));
    const cpu  = pick(seen.cpuCores, vm.vcpu);
    const ram  = pick(seen.ramGb,   vm.ramGb);
    const disk = pick(seen.diskGb,  vm.diskGb);
    const res  = [cpu && `${cpu.v} vCPU`, ram && `${ram.v} GB`, disk && `${disk.v} GB`]
        .filter(Boolean).join(' / ');
    const fromSnmp = [cpu, ram, disk].some(x => x && x.m);

    const bits = [];
    if(vm.role) bits.push(esc(vm.role));
    // Il ciclo di vita fuori servizio (pianificata, guasta, in dismissione…) si legge nella riga: il pallino dice solo se e' accesa.
    if(vm.status && VM_LIFECYCLES.indexOf(vm.status) >= 0) bits.push(esc(t('hv.life.' + vm.status)));
    if(res) bits.push((fromSnmp
        ? `<i class="fas fa-satellite-dish vm-row-measured" title="${esc(t('hv.vmSnmpMeasured'))}"></i> `
        : '') + esc(res));
    // Indirizzo: quello della prima vNIC. Con più schede si dice QUANTE sono
    // invece di elencarle — in una riga sola non ci starebbero, e il conteggio
    // e' l'informazione che fa aprire la scheda.
    const nics = vmNics(vm);
    const ip = vmPrimaryIp(vm);
    if(ip && ip !== String(displayName || '').trim()) bits.push(esc(ip));
    if(nics.length > 1) bits.push(esc(t('hv.vmNicCount', { n: nics.length })));
    return bits.join(' · ');
}

// ── UI: una riga VM (COMPATTA) ───────────────────────────────────────
// La riga elenca, non edita: pallino stato + nome + riepilogo + modifica/elimina
// (stessa grammatica delle righe VLAN). L'editing completo vive nella scheda
// dedicata (scope 'vm' del pannello Proprieta', app-properties-vm.js): una riga
// per VM resta leggibile anche con 20 VM su un host, dove il vecchio blocco
// espanso rendeva la lista impraticabile.
function _vmRowHtml(vm, nodeId){
    const esc = s => escapeHTML(String(s == null ? '' : s));
    // Tri-stato onesto: acceso / spento / non specificato (assente). Uno stato
    // "acceso" NON si assume da un campo vuoto (schema ① dell'audit) — verde =
    // running dichiarato/misurato · rosso = stopped dichiarato · grigio = non so.
    // NB: niente --ok-color, il token non esiste; si usano i token semantici
    // definiti in ENTRAMBI i temi.
    const running = vm.state === 'running';
    const stopped = vm.state === 'stopped';
    const dotColor = running ? 'var(--active-color)' : stopped ? 'var(--fault-color)' : 'var(--text-muted)';
    const stateTitle = running ? t('hv.running') : stopped ? t('hv.stopped') : t('hv.vmUnknown');
    // La rete dice altro da ciò che hai dichiarato (solo con una prova che regge): un segno ambra accanto al pallino.
    const conflict = vmStateConflict(vm);
    const ref = `data-vm-host="${esc(nodeId)}" data-vm-id="${esc(vm.id)}"`;
    const displayName = vm.name || t('hv.vmUnnamed');
    // Icona OS dal guest-OS dichiarato (mono nella lista: eredita currentColor).
    // Vuoto/appliance/altro → nessuna icona (schema ①: niente logo inventato).
    const osIco = osIconHtmlFor({ vmGuest: vm.guestOs }, { cls: 'vm-row-os' });
    return `<div class="vm-row" ${ref} data-act="vm-open" role="button" tabindex="0" data-tip="${esc(t('hv.vmEdit'))}">
        <i class="fas fa-circle vm-row-dot" style="color:${dotColor}" title="${esc(stateTitle)}"></i>${conflict ? `<i class="fas fa-triangle-exclamation vm-row-conflict" style="color:var(--idle-color)" title="${esc(t('hv.pres.' + conflict))}"></i>` : ''}
        ${osIco}<span class="vm-row-name">${esc(displayName)}</span>
        <span class="vm-row-sum">${_vmSummaryHtml(vm, displayName)}</span>
        <button type="button" class="toolbar-btn vm-row-btn" ${ref} data-act="vm-open" data-tip="${esc(t('hv.vmEdit'))}" aria-label="${esc(t('hv.vmEdit'))}"><i class="fas fa-pen"></i></button>
        <button type="button" class="toolbar-btn vm-row-btn" ${ref} data-act="vm-release" data-tip="${esc(t('hv.vmRelease'))}" aria-label="${esc(t('hv.vmRelease'))}"><i class="fas fa-arrow-right-from-bracket"></i></button>
        <button type="button" class="toolbar-btn vm-row-btn" ${ref} data-act="vm-remove" data-tip="${esc(t('common.delete'))}" aria-label="${esc(t('common.delete'))}" style="color:var(--fault-color)"><i class="fas fa-trash-alt"></i></button>
    </div>`;
}

// ── Selezione: apri/chiudi la scheda completa di una VM ───────────────
// selId resta l'HOST (evidenziazione a schermo + nodeById invariati), la VM e' il
// 2o livello in selVmId. _propsExplicit: la scheda e' un intent esplicito, come
// il doppio click su un device floor (guardia uniforme di _renderNodeProps).
export function openVmProps(hostId, vmId){
    const n = nodeById(hostId); if(!n) return;
    if(!_nodeVms(n).some(v => v && v.id === vmId)) return;
    store.selId = hostId; store.selType = 'vm'; store.selVmId = vmId; store._propsExplicit = true;
    renderProps();
}
// Torna all'host che ospita la VM (breadcrumb della scheda).
export function closeVmProps(){
    const hostId = store.selId;
    store.selType = 'node'; store.selVmId = null; store._propsExplicit = true;
    if(hostId) store.selId = hostId;
    renderProps();
}

// ── UI: la sezione «Macchine virtuali» ─────────────────────────────────────
// Blocco autonomo: lista delle VM + zona di importazione + «Aggiungi VM». Lo
// usano TUTTI i tipi che sanno ospitare VM (TYPES.hostsVms): hypervisor e
// homelab attraverso _hvPanelHtml, storage e server cuciti dal pannello device.
// L'HTML è lo stesso per tutti — una VM su un NAS è la stessa cosa di una VM su
// un hypervisor: cambia l'apparato che la ospita, non la macchina virtuale.
//
// Drop-zone VM: il bersaglio (data-vm-dropzone) è TUTTA la sezione — con tante
// VM la vecchia zona in fondo alla lista usciva dallo scrollport del pannello
// dopo ogni re-render (scroll azzerato) e i drop morivano. La zona tratteggiata
// resta come invito visivo ma SOPRA la lista: posizione stabile (non scende di
// una riga a ogni import), visibile a pannello appena aperto.
export function _vmSectionHtml(n){
    const esc = s => escapeHTML(String(s == null ? '' : s));
    const vms = _nodeVms(n);
    const running = vms.filter(v => v.state === 'running').length;   // solo le accese DICHIARATE (assente = non specificato, non "accesa")
    const vmRows = vms.length
        ? vms.map(vm => _vmRowHtml(vm, n.id)).join('')
        : `<div class="drift-empty" style="padding:8px 4px">${esc(t('hv.noVms'))}</div>`;

    return `<details class="props-collapsible props-secondary" data-vm-dropzone data-host-id="${esc(n.id)}" ${(typeof _propsSectionIsOpen==='function' && _propsSectionIsOpen('hv-vms')) ? 'open' : ''} data-toggle="props-section" data-section="hv-vms">
            <summary class="props-collapsible-head"><span><i class="fas fa-display"></i> ${t('hv.section')}</span><span class="props-count-badge">${running}/${vms.length}</span><i class="fas fa-chevron-down props-collapsible-chevron"></i></summary>
            <div class="props-collapsible-body">
                <div class="vm-import-dz"><i class="fas fa-arrow-down-to-bracket"></i> ${esc(t('hv.vmImportHint'))}</div>
                ${vmRows}
                <button type="button" class="toolbar-btn row-btn" style="margin-top:4px" data-act="hv-add-vm" data-nid="${n.id}"><i class="fas fa-plus"></i> ${t('hv.addVm')}</button>
            </div>
        </details>`;
}

// ── UI: pannello completo dell'host (inventario + host fields + lista VM) ──
// Chiamato dallo switch del pannello device per i tipi con TYPES.hostsVms.
export function _hvPanelHtml(n, d){
    const esc = s => escapeHTML(String(s == null ? '' : s));
    const isLab = n.type === 'homelab';
    const icon = isLab ? 'fa-cubes' : 'fa-layer-group';
    const secId = 'device-' + n.type;
    const open = (typeof _propsSectionIsOpen === 'function' && _propsSectionIsOpen(secId)) ? 'open' : '';
    const title = esc(isLab ? t('dev.homelab') : t('dev.hypervisor'));
    const plats = isLab ? _LAB_PLATFORMS : _HV_PLATFORMS;
    // Paletto (2): niente piattaforma indovinata. Un host senza hvPlatform dichiarato
    // resta su «non dichiarato» — «e' un homelab, quindi Proxmox» era una deduzione dal
    // tipo, non una lettura.
    const platOpts = `<option value=""${n.hvPlatform ? '' : ' selected'}>${esc(t('o.notDeclared'))}</option>`
        + plats.map(p => `<option value="${esc(p[0])}"${String(n.hvPlatform || '') === p[0] ? ' selected' : ''}>${esc(p[1])}</option>`).join('');
    const inv = (typeof _buildInventoryFieldsHtml === 'function') ? _buildInventoryFieldsHtml(n, d) : '';
    const preview = (typeof _buildDeviceBrandModelPreview === 'function') ? _buildDeviceBrandModelPreview(n) : '';

    return `<details class="props-collapsible props-primary" ${open} data-toggle="props-section" data-section="${secId}"><summary class="props-collapsible-head"><span><i class="fas ${icon}"></i> ${title}</span>${preview}<i class="fas fa-chevron-down props-collapsible-chevron"></i></summary><div class="props-collapsible-body">
        ${inv}
        <div class="prop-group"><label>${t('hv.platform')}</label><select data-change="update-n" data-nfield="hvPlatform">${platOpts}</select></div>
        <div class="prop-grid2">
            <div class="prop-group"><label>${t('hv.cluster')}</label><input value="${esc(n.hvCluster || '')}" placeholder="${esc(t('pnl.feat.optional'))}" data-change="update-n" data-nfield="hvCluster"></div>
            <div class="prop-group"><label>${t('hv.manager')}</label><input value="${esc(n.hvManager || '')}" placeholder="vCenter / Prism…" data-change="update-n" data-nfield="hvManager"></div>
        </div>
        <div class="prop-grid2">
            <div class="prop-group"><label>RAM (GB)</label><input type="number" min="1" max="65536" value="${n.hvRamGb ?? ''}" placeholder="64" data-change="update-n" data-nfield="hvRamGb" data-ncoerce="intopt"></div>
            <div class="prop-group"><label>Storage (TB)</label><input type="number" min="0" max="10000" step="0.5" value="${n.hvStorageTb ?? ''}" placeholder="1" data-change="update-n" data-nfield="hvStorageTb" data-ncoerce="floatopt"></div>
        </div>
        <div class="prop-group"><label>${t('hv.mgmtVlan')}</label><input type="number" min="1" max="4094" value="${n.mgmtVlan ?? ''}" placeholder="1" data-tip="${esc(t('hv.mgmtVlanTip'))}" data-change="update-n" data-nfield="mgmtVlan" data-ncoerce="intopt"></div>
        ${''/* Questa riga vale 8 spazi nell'output e il golden li conta: non si
             toglie. La sezione VM vive in _vmSectionHtml — condivisa con gli
             altri tipi che ospitano macchine virtuali. */}
        ${_vmSectionHtml(n)}
    </div></details>`;
}

// ── Gestione SNMP della VM: dati MISURATI, distinti dal dichiarato ────
// Molte VM (Windows Server, Linux, appliance) espongono un agente SNMP sul
// PROPRIO indirizzo: si interrogano come qualsiasi altro host, riusando la rotta
// /api/poll dei device (nessuna API nuova). Cio' che torna e' una MISURA e resta
// separato da cio' che hai dichiarato: non sovrascrive mai i tuoi campi: il
// travaso e' un gesto esplicito (bottone «Usa questi valori»).
//
// ⚠️ Onestà del segnale (stessa regola dei colori di presenza): una risposta SNMP
// DIMOSTRA che la VM è accesa in quel momento → lo stato diventa 'running'.
// Il silenzio NON dimostra il contrario (agente non installato, community
// sbagliata, UDP filtrato): non si scrive mai 'stopped' da un timeout.
function _bytesToGb(b){ return (Number.isFinite(b) && b > 0) ? Math.round(b / 1073741824 * 10) / 10 : null; }

export async function pollVmSnmp(hostId, vmId){
    const n = nodeById(hostId); if(!n) return false;
    const vm = _nodeVms(n).find(v => v && v.id === vmId); if(!vm) return false;
    const cfg = _vmIntg(vm);
    // Stessa regola dei device: l'host override vince, altrimenti l'indirizzo
    // della prima vNIC che ne ha uno. Con più schede l'agente SNMP risponde su
    // una sola di esse: se non è la prima, si usa l'host override — non si
    // tentano tutte a raffica (sarebbe rumore verso la rete del cliente).
    const host = String(cfg.host || vmPrimaryIp(vm) || '').trim();
    if(!host){ _showToast(t('hv.vmSnmpNoIp'), 'warn'); return false; }
    const body = JSON.stringify({
        driver: cfg.driver || 'snmp-v2c',
        host, port: cfg.port || 161, timeout: cfg.timeout || 3,
        community: cfg.community || 'public',
        v3user: cfg.v3user || '', v3authProto: cfg.v3authProto || 'SHA', v3authPass: cfg.v3authPass || '',
        v3privProto: cfg.v3privProto || 'AES', v3privPass: cfg.v3privPass || '', v3secLevel: cfg.v3secLevel || 'authPriv',
        v3context: cfg.v3context || '',
        hostResources: true,          // CPU/RAM/dischi: e' il senso di interrogare una VM
    });
    let data;
    try {
        // Con scadenza lato client (postSnmpRead): una VM che non risponde non lascia la scheda in attesa per sempre.
        data = await postSnmpRead('/api/poll', body);
    } catch(e){ data = { ok: false, error: String(e && e.message || e) }; }
    if(!data || !data.ok){
        // Niente conclusioni sullo stato: si annota solo il tentativo fallito.
        vm.snmpError = String((data && data.error) || 'timeout');
        markDirty(); renderProps();
        _showToast(t('hv.vmSnmpFail', { err: vm.snmpError }), 'warn');
        return false;
    }
    const sys = data.system || {};
    const hr  = data.hostResources || {};
    const seen = { at: new Date().toISOString() };
    if(data.hostname)        seen.sysName   = String(data.hostname);
    if(sys.sysDescr)         seen.sysDescr  = String(sys.sysDescr);
    if(sys.sysUpTimeText)    seen.uptime    = String(sys.sysUpTimeText);
    if(Number.isFinite(hr.cpuCores)) seen.cpuCores = hr.cpuCores;
    if(hr.ram && Number.isFinite(hr.ram.totalBytes)) seen.ramGb = _bytesToGb(hr.ram.totalBytes);
    if(Array.isArray(hr.volumes) && hr.volumes.length){
        const tot = hr.volumes.reduce((a, v) => a + (Number.isFinite(v.totalBytes) ? v.totalBytes : 0), 0);
        const gb = _bytesToGb(tot); if(gb) seen.diskGb = gb;
    }
    // MAC delle vNIC (ifPhysAddress). E' il dato che CHIUDE IL CERCHIO col Drift:
    // il MAC di una VM entra in deviceSigs, quindi la macchina non riappare come
    // "non documentata" nella Verifica. Conta soprattutto per le VM assorbite
    // CROSS-SUBNET, che un MAC non ce l'hanno mai (l'ARP si ferma al router).
    //
    // Si tengono TUTTI i MAC misurati, in ordine di interfaccia: sono la misura,
    // e nasconderli quando sono più d'uno (com'era fino alla 77ª) buttava via
    // l'unico dato che permette di compilare una VM multi-scheda.
    // ⚠️ Le interfacce del poll NON trasportano gli indirizzi IP, quindi NON si
    // può sapere quale MAC appartenga a quale vNIC dichiarata: l'appaiamento
    // resta un gesto dell'utente (② no-invenzioni). L'unico caso automatico è
    // quello senza ambiguità — una misura, una scheda — gestito in
    // applyVmSnmpValues.
    seen.macs = [...new Set((data.interfaces || [])
        .map(i => String((i && i.mac) || '').trim().toUpperCase())
        .filter(m => m && !/^(?:00[:-]){5}00$/.test(m)))];
    if(!seen.macs.length) delete seen.macs;
    // Ha risposto, quindi e' accesa: e' una MISURA, e come tutte le altre misure di
    // questa funzione resta in `snmpSeen`. Prima riscriveva `vm.state` — il campo
    // DICHIARATO che l'utente commuta a mano — fuori dal travaso esplicito e senza
    // pushHistory(): niente undo, e uno stato spento «corretto» in silenzio dalla
    // sonda. Il fatto non si perde (lo racconta il pannello e lo applica
    // applyVmSnmpValues, che e' il gesto); quello che si perde e' la riscrittura.
    seen.powerState = 'running';
    vm.snmpSeen = seen;
    delete vm.snmpError;
    markDirty(); renderProps(); if(typeof renderAll === 'function') renderAll();
    _showToast(t('hv.vmSnmpOk', { name: seen.sysName || vm.name || 'VM' }), 'ok');
    return true;
}

// Travaso MISURATO → DICHIARATO, solo su gesto esplicito: e' l'utente a decidere
// che la misura diventa documentazione (manual-first). Undo con Ctrl+Z.
export function applyVmSnmpValues(hostId, vmId){
    const n = nodeById(hostId); if(!n) return;
    const vm = _nodeVms(n).find(v => v && v.id === vmId); if(!vm || !vm.snmpSeen) return;
    const s = vm.snmpSeen;
    if(typeof pushHistory === 'function') pushHistory();
    if(s.sysName && !vm.hostname) vm.hostname = s.sysName;
    // Il MAC entra SOLO nel caso SENZA ambiguità: una sola scheda misurata, una
    // sola vNIC dichiarata, e quella vNIC ancora senza MAC (un MAC già scritto è
    // una scelta tua, o l'eredità dell'assorbimento, e non si sovrascrive).
    // Con più misure o più schede l'appaiamento non è deducibile — le interfacce
    // del poll non portano gli IP — e i MAC misurati restano elencati nella
    // sezione, da copiare sulla scheda giusta.
    const _seenMacs = Array.isArray(s.macs) ? s.macs : (s.mac ? [s.mac] : []);
    const _nics = _ensureVmNics(vm);
    if(_seenMacs.length === 1){
        if(!_nics.length) _nics.push({ id: nextVmNicId(vm), mac: normalizeMacAddress(_seenMacs[0]) });
        else if(_nics.length === 1 && !_nics[0].mac) _nics[0].mac = normalizeMacAddress(_seenMacs[0]);
    }
    if(Number.isFinite(s.cpuCores)) vm.vcpu   = s.cpuCores;
    if(Number.isFinite(s.ramGb))    vm.ramGb  = s.ramGb;
    if(Number.isFinite(s.diskGb))   vm.diskGb = s.diskGb;
    // Lo stato misurato entra QUI, col gesto e con l'undo — non piu' da solo al
    // termine della sonda: se hai scritto «spenta» e la macchina risponde, e' una
    // discrepanza da mostrarti, non un campo da correggerti alle spalle.
    if(s.powerState){ vm.state = s.powerState; delete vm.stateAuto; }   // il travaso e' un gesto tuo: lo stato diventa dichiarato
    markDirty(); renderProps();
    _showToast(t('hv.vmSnmpApplied'), 'ok');
}

// ── Assorbi un tile (device scoperto) come VM dell'host ──────────────
// Gesto: drag&drop di un tile NON-host (con MAC) sopra un host nel floor (vedi
// app-pointer). Il tile È quella VM — tipicamente bridged, quindi vista in rete
// come device a sé: la fondiamo in host.vms[] ereditandone l'identità
// (nome/IP/MAC) e rimuovendo il tile sciolto (col suo cavo di discovery). Il MAC
// rende la VM "documentata" nel Drift → non riappare come non-documentata.
// Manual-first: parte SOLO da un gesto dell'utente; undo via pushHistory.
// `before`: la foto del progetto presa all'INIZIO del gesto (takeSnapshot, v. app-pointer). Se c'e', e' lei il punto di
// annulla — registrato solo ora che l'assorbimento e' riuscito, senza fotografare di nuovo il progetto. Senza (chiamata
// da codice) si fotografa qui, subito prima di modificare.
export function absorbNodeAsVm(srcId, hostId, before){
    const host = nodeById(hostId), src = nodeById(srcId);
    if(!host || !src || host.id === src.id) return false;
    const hostDef = TYPES[host.type], srcDef = TYPES[src.type];
    if(!hostDef || !hostDef.hostsVms) return false;                                      // il bersaglio deve ospitare VM
    // ⚠️ Qui `hostsVms` risponde a «è un tipo che ospita VM?», non a «ne ospita
    // adesso?»: un host non si assorbe dentro un altro host. Dal 2026-08-20 sono
    // tipi-host anche storage, server e NAS da tavolo, quindi un tile «NAS
    // (desktop)» non si trascina più dentro un host — ed è voluto: quel tipo ora
    // dichiara di saperle ospitare. I due tipi da RACK (nas, server) non
    // passavano comunque di qui: il percorso del drag pretende isFloor.
    if(srcDef && (srcDef.hostsVms || (srcDef.isPassive && !srcDef.hasIP))) return false; // no host-in-host / passivi senza IP
    // UNA MACCHINA, UN POSTO. Se questo MAC, questo nome o questo IP (senza un MAC che lo smentisca) e' gia' una VM
    // di un host — questo o un altro — assorbire il tile ne farebbe due: l'IPAM le accuserebbe subito come lo stesso
    // indirizzo su due apparati, e il tile (col suo cavo) sarebbe sparito per niente. Si rifiuta SENZA toccare niente,
    // e si dice dove sta l'altra: se la macchina e' stata spostata, l'altra copia si elimina prima. Il chiamante a
    // gesto (app-pointer) riporta il tile dov'era. Ritorna false come ogni altro rifiuto.
    // Il tile passa INTERO a findVmForRow (la stessa funzione di Scopri, crawl e adozione): prima la sonda non portava il
    // nome, e una VM omonima passava.
    const twin = findVmForRow(buildVmIdentityIndex(store.state.nodes), src);
    if(twin){
        _showToast(t('hv.vmTwin', {
            name: getNodeDisplayName(src),   // mai vuoto: ripiega da solo su nome-primo, poi id (v. app.js)
            vm: twin.vm.name || twin.vm.hostname || twin.vm.id || '',
            host: getNodeDisplayName(twin.host),
        }), 'warn');
        return false;
    }
    if(typeof before === 'string') recordSnapshot(before); else pushHistory();
    if(!Array.isArray(host.vms)) host.vms = [];
    const name = getNodeDisplayName(src);
    const ip = ((src.integration && src.integration.host) || src.ip || '').trim();
    const mac = normalizeMacAddress(String(src.mac || ''));
    const vm = { id: _newVmId(host.vms.length) };   // stato non dichiarato: "non specificato" (assente) finché non determinato
    if(name) vm.name = name;
    // L'identità di rete ereditata dal tile diventa la PRIMA vNIC (il MAC chiude
    // il cerchio col Drift). Se ne aveva altre, si aggiungono a mano: qui si
    // sa solo quello che il tile portava.
    const ip6 = String(src.ip6 || '').trim();
    if(ip || mac || ip6){
        const nic = { id: 'nic1' };
        if(ip)  nic.ip  = ip;
        if(ip6) nic.ip6 = ip6;
        if(mac) nic.mac = mac;
        vm.nics = [nic];
    }
    host.vms.push(vm);
    _removeNodeById(src.id);                      // via il tile sciolto + il suo cavo di discovery
    propagateVlans();                            // l'uplink trunk dell'host assorbe la VLAN della VM
    _invalidateIdx();
    store.selId = host.id; store.selType = 'node';   // mostra l'host: la VM appena aggiunta è lì
    store._propsExplicit = true;                        // intent esplicito → il pannello host si ri-renderizza (guardia uniforme floor/rack)
    markDirty();
    renderAll();
    renderProps();
    _showToast(t('hv.vmAbsorbed', { name: name || mac || 'VM', host: getNodeDisplayName(host) }), 'ok');
    return true;
}

// ── ASSE B: superficie della lista VM + scheda VM via event delegation ──
// Nata SENZA onclick inline (la riga compatta e la scheda sostituiscono il
// vecchio blocco espanso, che ne aveva 8): i riferimenti host/VM viaggiano nei
// data-* dell'elemento, non concatenati in una stringa di handler.
registerClickActions({
    // Il selettore Auto · On · Off nella testata della scheda. On/Off scrivono il dichiarato; Auto lo ridà alla Verifica.
    'vm-state-mode': (el) => updateVm(el.dataset.vmHost, el.dataset.vmId, 'state', el.dataset.mode === 'on' ? 'running' : el.dataset.mode === 'off' ? 'stopped' : 'auto'),
    'vm-open':   (el) => openVmProps(el.dataset.vmHost, el.dataset.vmId),
    'vm-remove': (el) => removeVm(el.dataset.vmHost, el.dataset.vmId),
    'vm-release': (el) => releaseVmToFloor(el.dataset.vmHost, el.dataset.vmId),
    'vm-back':   () => closeVmProps(),
    'vm-snmp-read':  (el) => pollVmSnmp(el.dataset.vmHost, el.dataset.vmId),
    'vm-snmp-apply': (el) => applyVmSnmpValues(el.dataset.vmHost, el.dataset.vmId),
    'vm-nic-add':    (el) => addVmNic(el.dataset.vmHost, el.dataset.vmId),
    'vm-nic-del':    (el) => removeVmNic(el.dataset.vmHost, el.dataset.vmId, el.dataset.vmNic),
    // Apertura console di management: stessa strategia per-protocollo dei device
    // (http/https in tab, ssh/rdp/vnc all'handler del sistema operativo).
    'vm-mgmt-open':  (el, ev) => { if(ev) ev.preventDefault(); _openMgmt(el.getAttribute('href')); },
    // Coda ASSE B: bottone «Aggiungi VM» dell'host nel pannello NODE golden
    // (ex onclick addVm('<id>') → id in data-nid).
    'hv-add-vm':     (el) => addVm(el.dataset.nid),
});
// Sentinella dell'harness «Personalizzato…» (app.js `_enableManualValueInProps`):
// NON e' un valore, e' la voce che apre il prompt. Va ignorata su DUE fronti:
// scriverla nel modello salverebbe la stringa-token, e — peggio — il re-render
// che ne segue distruggerebbe la select MENTRE il prompt e' ancora aperto, cosi'
// alla conferma l'harness scriverebbe su un elemento ormai staccato dal DOM e il
// valore digitato andrebbe perso in silenzio.
// Il pannello device non ha il problema perche' `updateN` chiama renderAll() ma
// NON renderProps(): li' la select sopravvive al prompt.
const _CUSTOM_TOKEN = '__custom_manual__';

registerChangeActions({
    // Un solo punto di scrittura per OGNI campo della scheda: il nome del campo
    // sta in data-vm-field, il valore lo si legge dall'elemento.
    'vm-field': (el) => { if(el.value === _CUSTOM_TOKEN) return;
        updateVm(el.dataset.vmHost, el.dataset.vmId, el.dataset.vmField, el.value); },
    // Integrazione della VM: vive in vm.integration{}, non fra i campi piatti.
    'vm-intg': (el) => { if(el.value === _CUSTOM_TOKEN) return;
        updateVmIntegration(el.dataset.vmHost, el.dataset.vmId, el.dataset.vmField, el.value); },
    // Campo di UNA vNIC: il riferimento alla scheda viaggia in data-vm-nic.
    'vm-nic': (el) => { if(el.value === _CUSTOM_TOKEN) return;
        updateVmNic(el.dataset.vmHost, el.dataset.vmId, el.dataset.vmNic, el.dataset.vmField, el.value); },
});

// ── Pubblicazione sul ponte ──────────────────────────────────────────
expose({ addVm, updateVm, removeVm, _hvPanelHtml, _vmRowHtml, _nodeVms, absorbNodeAsVm, releaseVmToFloor,
         openVmProps, closeVmProps, updateVmIntegration, pollVmSnmp, applyVmSnmpValues,
         updateVmNic, addVmNic, removeVmNic });
