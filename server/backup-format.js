'use strict';
// ============================================================
//  Il FILE di backup: un contenitore solo, senza dipendenze (gzip e AES-256-GCM di Node).
//
//    "INFRABK1" · u32 lunghezza dell'intestazione · intestazione (JSON, in chiaro) · corpo
//
//  Intestazione: formato, versione dell'app, data, se e' cifrato (e con quali parametri), quanti file per parte, se porta credenziali.
//  Mai un nome di progetto o di apparato: quello sta nel corpo.
//  Corpo: l'archivio compresso con gzip; se c'e' la password, cifrato con AES-256-GCM (chiave da scrypt) e l'intestazione e' dato
//  AUTENTICATO (chi la cambia fa fallire la lettura). Senza password c'e' lo SHA-256 del corpo: un file troncato o rovinato si riconosce.
//
//  L'archivio: voci [u16 lunghezza del nome][nome utf-8][u32 dimensione][byte]. Il nome e' «radice/percorso/relativo» con '/'.
//  Qui si impacchetta e si spacchetta soltanto: DOVE vanno i file (e che non escano dalla loro cartella) lo decide server/backup.js.
// ============================================================
const crypto = require('crypto');
const zlib = require('zlib');
const { promisify } = require('util');

const MAGIC = Buffer.from('INFRABK1', 'latin1');
const FORMAT = 1;
const KIND = 'infranet-backup';
const MIN_PASSWORD = 8;
const MAX_HEADER = 64 * 1024;
const MAX_ENTRY = 0xFFFFFFFF;                     // u32
const MAX_NAME = 1024;
const MAX_ARCHIVE = 2 * 1024 * 1024 * 1024 - 1;   // quanto si decomprime al piu': oltre sarebbe una bomba
const KDF = Object.freeze({ N: 16384, r: 8, p: 1, keylen: 32, maxmem: 64 * 1024 * 1024 });

const scrypt = promisify(crypto.scrypt);
const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

class BackupError extends Error {
  constructor(code, message) { super(message); this.name = 'BackupError'; this.code = code; }
}

/** Confronto di versioni «2.20.0»: -1, 0, 1. Cio' che non si capisce vale 0.0.0. */
function cmpVersion(a, b) {
  const pa = String(a || '').split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b || '').split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d < 0 ? -1 : 1; }
  return 0;
}

/** [{name, data:Buffer}] → Buffer */
function packArchive(entries) {
  const out = [];
  for (const e of entries) {
    const name = Buffer.from(String(e.name), 'utf8');
    if (!name.length || name.length > MAX_NAME) throw new BackupError('bad-entry', 'nome di file non valido: ' + e.name);
    if (e.data.length > MAX_ENTRY) throw new BackupError('too-big', 'file troppo grande: ' + e.name);
    const h = Buffer.alloc(2); h.writeUInt16BE(name.length, 0);
    const s = Buffer.alloc(4); s.writeUInt32BE(e.data.length, 0);
    out.push(h, name, s, e.data);
  }
  return Buffer.concat(out);
}

/** Buffer → [{name, data}]; un archivio troncato o con misure impossibili e' un errore, mai una lettura a meta'. */
function unpackArchive(buf) {
  const entries = [];
  let at = 0;
  while (at < buf.length) {
    if (at + 2 > buf.length) throw new BackupError('corrupt', 'archivio troncato');
    const nl = buf.readUInt16BE(at); at += 2;
    if (!nl || nl > MAX_NAME || at + nl + 4 > buf.length) throw new BackupError('corrupt', 'archivio rovinato');
    const name = buf.toString('utf8', at, at + nl); at += nl;
    const size = buf.readUInt32BE(at); at += 4;
    if (at + size > buf.length) throw new BackupError('corrupt', 'archivio troncato');
    entries.push({ name, data: buf.subarray(at, at + size) }); at += size;
  }
  return entries;
}

async function _key(password, salt) {
  return scrypt(String(password), salt, KDF.keylen, { N: KDF.N, r: KDF.r, p: KDF.p, maxmem: KDF.maxmem });
}

/** @param {{entries:{name:string,data:Buffer}[], meta:object, password?:string}} o → Buffer del file */
async function seal({ entries, meta, password }) {
  const body0 = await gzip(packArchive(entries), { level: 6 });
  const header = { kind: KIND, format: FORMAT, ...meta, encrypted: false };
  let body;
  if (password) {
    if (String(password).length < MIN_PASSWORD) throw new BackupError('weak-password', 'password troppo corta');
    const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
    header.encrypted = true;
    header.kdf = { name: 'scrypt', N: KDF.N, r: KDF.r, p: KDF.p, salt: salt.toString('base64') };
    header.iv = iv.toString('base64');
    const head = _headBytes(header);
    const c = crypto.createCipheriv('aes-256-gcm', await _key(password, salt), iv);
    c.setAAD(head);
    body = Buffer.concat([c.update(body0), c.final(), c.getAuthTag()]);
    return Buffer.concat([head, body]);
  }
  header.sha256 = crypto.createHash('sha256').update(body0).digest('hex');
  body = body0;
  return Buffer.concat([_headBytes(header), body]);
}

function _headBytes(header) {
  const j = Buffer.from(JSON.stringify(header), 'utf8');
  const n = Buffer.alloc(4); n.writeUInt32BE(j.length, 0);
  return Buffer.concat([MAGIC, n, j]);
}

/** Legge SOLO l'intestazione (niente password). → { header, headEnd } */
function readHeader(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < MAGIC.length + 4 || !buf.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new BackupError('not-backup', 'non e\' un file di backup di InfraNet Pro');
  }
  const n = buf.readUInt32BE(MAGIC.length);
  const end = MAGIC.length + 4 + n;
  if (n < 2 || n > MAX_HEADER || end > buf.length) throw new BackupError('corrupt', 'intestazione rovinata');
  let header;
  try { header = JSON.parse(buf.toString('utf8', MAGIC.length + 4, end)); } catch (_) { throw new BackupError('corrupt', 'intestazione rovinata'); }
  if (!header || header.kind !== KIND) throw new BackupError('not-backup', 'non e\' un file di backup di InfraNet Pro');
  if (!Number.isInteger(header.format) || header.format > FORMAT) throw new BackupError('too-new', 'file creato da una versione piu\' nuova del programma');
  return { header, headEnd: end };
}

/** → { header, entries }. Con password sbagliata (o file toccato): BackupError('bad-password'). */
async function open(buf, password) {
  const { header, headEnd } = readHeader(buf);
  const body = buf.subarray(headEnd);
  let plain;
  if (header.encrypted) {
    if (!password) throw new BackupError('need-password', 'il file e\' protetto da password');
    if (!header.kdf || header.kdf.name !== 'scrypt' || header.kdf.N !== KDF.N || header.kdf.r !== KDF.r || header.kdf.p !== KDF.p) {
      throw new BackupError('corrupt', 'parametri di cifratura non riconosciuti');
    }
    if (body.length < 16) throw new BackupError('corrupt', 'file troncato');
    try {
      const d = crypto.createDecipheriv('aes-256-gcm', await _key(password, Buffer.from(header.kdf.salt, 'base64')), Buffer.from(header.iv, 'base64'));
      d.setAAD(buf.subarray(0, headEnd));
      d.setAuthTag(body.subarray(body.length - 16));
      plain = Buffer.concat([d.update(body.subarray(0, body.length - 16)), d.final()]);
    } catch (_) { throw new BackupError('bad-password', 'password sbagliata, o file modificato'); }
  } else {
    if (header.sha256 !== crypto.createHash('sha256').update(body).digest('hex')) throw new BackupError('corrupt', 'file rovinato o troncato');
    plain = body;
  }
  let raw;
  try { raw = await gunzip(plain, { maxOutputLength: MAX_ARCHIVE }); } catch (_) { throw new BackupError('corrupt', 'file rovinato'); }
  return { header, entries: unpackArchive(raw) };
}

module.exports = { BackupError, MAGIC, FORMAT, MIN_PASSWORD, packArchive, unpackArchive, seal, open, readHeader, cmpVersion };
