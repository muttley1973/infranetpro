'use strict';
// ============================================================
//  server/oidc-providers.js — il CATALOGO dei provider di accesso (OpenID Connect). Puro, solo Node.
//
//  Quasi tutti parlano lo stesso protocollo (server/oidc.js): cambiano l'indirizzo dell'emittente, qualche campo da chiedere e il nome
//  del claim che porta i gruppi. Qui sta ciò che li distingue:
//    microsoft  Entra ID: emittente per directory (il «tenant», un GUID: «common» non va, ogni directory firma con un emittente suo);
//    google     emittente fisso; i gruppi non ci sono, c'è `hd` (il dominio di Workspace) e l'e-mail;
//    aws        Amazon Cognito: l'emittente dipende da regione e pool; gruppi in `cognito:groups`;
//    oidc · okta · keycloak · authentik   un emittente scritto a mano.
//  (Apple fu costruito e poi tolto: su una rete privata non è utilizzabile; la nota è in _local/notes.)
//  Ogni voce dice: quali campi servono (`fields`), i valori iniziali, e `build(cfg)` → l'emittente (e gli alias con cui il provider lo firma).
// ============================================================
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REGION = /^[a-z]{2}(-[a-z]+)+-\d$/;
const POOL = /^[\w-]+_[A-Za-z0-9]+$/;

const _std = (roleClaim) => ({ scopes: 'openid profile email', roleClaim });

const CATALOG = Object.freeze({
  microsoft: { group: 'account', fields: ['tenant'], defaults: _std('groups'),
    build: (c) => ({ issuer: 'https://login.microsoftonline.com/' + c.tenant + '/v2.0' }),
    check: (c) => (GUID.test(c.tenant || '') ? null : 'tenant') },
  google: { group: 'account', fields: [], defaults: _std('hd'),
    build: () => ({ issuer: 'https://accounts.google.com', aliases: ['accounts.google.com'] }),
    check: () => null },
  aws: { group: 'account', fields: ['region', 'poolId'], defaults: _std('cognito:groups'),
    build: (c) => ({ issuer: 'https://cognito-idp.' + c.region + '.amazonaws.com/' + c.poolId }),
    check: (c) => (REGION.test(c.region || '') ? (POOL.test(c.poolId || '') ? null : 'poolId') : 'region') },
  oidc: { group: 'openid', fields: ['issuer'], defaults: _std('groups'), build: (c) => ({ issuer: c.issuer }), check: (c) => (c.issuer ? null : 'issuer') },
  authentik: { group: 'openid', fields: ['issuer'], defaults: _std('groups'), build: (c) => ({ issuer: c.issuer }), check: (c) => (c.issuer ? null : 'issuer') },
  keycloak: { group: 'openid', fields: ['issuer'], defaults: _std('realm_access.roles'), build: (c) => ({ issuer: c.issuer }), check: (c) => (c.issuer ? null : 'issuer') },
  okta: { group: 'openid', fields: ['issuer'], defaults: _std('groups'), build: (c) => ({ issuer: c.issuer }), check: (c) => (c.issuer ? null : 'issuer') },
});
const IDS = Object.freeze(Object.keys(CATALOG));
const _has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isProviderId = (id) => typeof id === 'string' && _has(CATALOG, id);

/** Dalla configurazione di un provider a ciò che serve per parlargli: { issuer, aliases, scopes } — o { error: campo } se manca/è sbagliato. */
function resolve(id, cfg) {
  if (!isProviderId(id)) return { error: 'provider' };
  const p = CATALOG[id], c = cfg || {};
  if (!c.clientId) return { error: 'clientId' };
  const bad = p.check(c);
  if (bad) return { error: bad };
  const b = p.build(c);
  return { issuer: b.issuer.replace(/\/+$/, ''), aliases: b.aliases || [], scopes: c.scopes || p.defaults.scopes };
}

module.exports = { CATALOG, IDS, isProviderId, resolve };
