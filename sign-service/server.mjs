#!/usr/bin/env node
/*
 * 资产盘点助手 · 在线签发服务（零依赖，Node 22+）
 * 职责：持有“星火智造 电子签章根证书”签发的 RSA-2048 签名私钥与证书链（根 CA + 签名证书），
 *       只接受“文件摘要 + 签发时间”并返回 PKCS#7 分离签名；根证书可下载后导入 Acrobat/系统信任。
 * 不接触台账、不保存任何核对数据；私钥不出服务器。
 * 根证书可公开下载（仅公钥证书，用于验签）；签发接口必须携带管理员设置的签发授权码 SIGN_PASSCODE。
 * 环境变量：HOST(默认 127.0.0.1) PORT(默认 8795) DATA_DIR(默认 ./data)
 *          SIGN_ORG(默认 星火智造) SIGN_CN(签名证书 CN，默认 星火智造) SIGN_ROOT_CN(根证书 CN)
 *          SIGN_PASSCODE(签发授权码；未配置时 /api/sign 拒绝一切签发请求)
 */
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 8795);
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const ORG = process.env.SIGN_ORG || '星火智造';
const CN = process.env.SIGN_CN || '星火智造';
const ROOT_ORG = process.env.SIGN_ROOT_ORG || ORG;
const ROOT_CN = process.env.SIGN_ROOT_CN || (ORG + ' 电子签章根证书');
const LEAF_DAYS = 3650;
const ROOT_DAYS = 365 * 15;
const CERT_DAYS = 3650;
const VERSION = '1.2.0';
const SIGN_PASSCODE = process.env.SIGN_PASSCODE || '';
const PASSCODE_HASH = SIGN_PASSCODE ? crypto.createHash('sha256').update(SIGN_PASSCODE, 'utf8').digest() : null;

const OIDS = {
  sha256: '2.16.840.1.101.3.4.2.1',
  sha256WithRSA: '1.2.840.113549.1.1.11',
  data: '1.2.840.113549.1.7.1',
  signedData: '1.2.840.113549.1.7.2',
  contentType: '1.2.840.113549.1.9.3',
  messageDigest: '1.2.840.113549.1.9.4',
  signingTime: '1.2.840.113549.1.9.5',
  basicConstraints: '2.5.29.19',
  keyUsage: '2.5.29.15',
  subjectKeyIdentifier: '2.5.29.14',
  authorityKeyIdentifier: '2.5.29.35'
};

/* ---------------- DER 构造 ---------------- */
function derLen(n) {
  if (n < 128) return Buffer.from([n]);
  const bytes = [];
  while (n > 0) { bytes.unshift(n & 0xff); n = Math.floor(n / 256); }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
function tlv(tag, content) {
  content = Buffer.isBuffer(content) ? content : Buffer.from(content || []);
  return Buffer.concat([Buffer.from([tag]), derLen(content.length), content]);
}
function seq(parts) { return tlv(0x30, Buffer.concat(parts)); }
function setOf(parts) {
  const sorted = parts.slice().sort((a, b) => Buffer.compare(a, b));
  return tlv(0x31, Buffer.concat(sorted));
}
function intDer(value) {
  if (typeof value === 'number') {
    let bytes = [];
    let v = value;
    if (v === 0) bytes = [0];
    while (v > 0) { bytes.unshift(v & 0xff); v = Math.floor(v / 256); }
    if (bytes[0] & 0x80) bytes.unshift(0);
    return tlv(0x02, Buffer.from(bytes));
  }
  let bytes = Array.from(value);
  while (bytes.length > 1 && bytes[0] === 0 && !(bytes[1] & 0x80)) bytes.shift();
  if (!bytes.length) bytes = [0];
  if (bytes[0] & 0x80) bytes.unshift(0);
  return tlv(0x02, Buffer.from(bytes));
}
function oidDer(str) {
  const arcs = str.split('.').map(Number);
  const bytes = [arcs[0] * 40 + arcs[1]];
  for (let i = 2; i < arcs.length; i++) {
    let v = arcs[i];
    if (v < 128) { bytes.push(v); continue; }
    const group = [v & 0x7f];
    v = Math.floor(v / 128);
    while (v > 0) { group.unshift((v & 0x7f) | 0x80); v = Math.floor(v / 128); }
    bytes.push(...group);
  }
  return tlv(0x06, Buffer.from(bytes));
}
function utf8String(str) { return tlv(0x0c, Buffer.from(String(str), 'utf8')); }
function octetString(bytes) { return tlv(0x04, Buffer.from(bytes)); }
function bitString(bytes) { return tlv(0x03, Buffer.concat([Buffer.from([0]), Buffer.from(bytes)])); }
function bitStringUnused(bytes, unusedBits) { return tlv(0x03, Buffer.concat([Buffer.from([unusedBits]), Buffer.from(bytes)])); }
function boolTrue() { return Buffer.from([0x01, 0x01, 0xff]); }
function nullDer() { return Buffer.from([0x05, 0x00]); }
function utcTime(date) {
  const d = date instanceof Date ? date : new Date(date);
  const p = (n) => String(n).padStart(2, '0');
  const s = p(d.getUTCFullYear() % 100) + p(d.getUTCMonth() + 1) + p(d.getUTCDate()) +
    p(d.getUTCHours()) + p(d.getUTCMinutes()) + p(d.getUTCSeconds()) + 'Z';
  return tlv(0x17, Buffer.from(s, 'ascii'));
}
function buildName(org, cn) {
  const rdns = [];
  if (org) rdns.push(setOf([seq([oidDer('2.5.4.10'), utf8String(org)])]));
  if (cn) rdns.push(setOf([seq([oidDer('2.5.4.3'), utf8String(cn)])]));
  return seq(rdns);
}
function hex(buf) { return Buffer.from(buf).toString('hex').toUpperCase(); }

/* ---------------- DER 解析（读取证书字段） ---------------- */
function parseTlv(buf, offset, limit) {
  const start = offset;
  const tag = buf[offset++];
  let l = buf[offset++];
  if (l & 0x80) {
    const n = l & 0x7f;
    l = 0;
    for (let i = 0; i < n; i++) l = l * 256 + buf[offset++];
  }
  if (offset + l > limit) throw new Error('DER 越界');
  return { tag, start, contentStart: offset, end: offset + l };
}
function childTlvs(buf, tlvObj) {
  const out = [];
  let pos = tlvObj.contentStart;
  while (pos < tlvObj.end) {
    const c = parseTlv(buf, pos, tlvObj.end);
    out.push(c);
    pos = c.end;
  }
  return out;
}
function parseCertificateParts(certDer) {
  const cert = parseTlv(certDer, 0, certDer.length);
  const top = childTlvs(certDer, cert);
  const tbs = top[0];
  const t = childTlvs(certDer, tbs);
  let i = 0;
  if (t[i].tag === 0xa0) i++;
  const serial = t[i++];
  i++; // signature algorithm
  const issuer = t[i++];
  const validity = t[i++];
  const subject = t[i++];
  const spki = t[i++];
  return {
    serialDer: certDer.subarray(serial.start, serial.end),
    serialValue: certDer.subarray(serial.contentStart, serial.end),
    issuerDer: certDer.subarray(issuer.start, issuer.end),
    subjectDer: certDer.subarray(subject.start, subject.end),
    validityDer: certDer.subarray(validity.start, validity.end),
    spkiDer: certDer.subarray(spki.start, spki.end)
  };
}

/* ---------------- 身份（私有根 CA + 签名证书，首次启动生成并落盘） ---------------- */
function randomSerial() {
  const b = crypto.randomBytes(16);
  b[0] &= 0x7f;
  if (b[0] === 0) b[0] = 1;
  return b;
}
function keyIdOf(spkiDer) { return crypto.createHash('sha1').update(spkiDer).digest(); }
function certPemOf(der) {
  return '-----BEGIN CERTIFICATE-----\n' + der.toString('base64').match(/.{1,64}/g).join('\n') + '\n-----END CERTIFICATE-----\n';
}
function extBasicConstraints(isCa) {
  const inner = isCa ? seq([boolTrue()]) : seq([]);
  return seq([oidDer(OIDS.basicConstraints), boolTrue(), octetString(inner)]);
}
function extKeyUsage(bytes, unusedBits) {
  return seq([oidDer(OIDS.keyUsage), boolTrue(), octetString(bitStringUnused(bytes, unusedBits))]);
}
function extSubjectKeyId(keyId) {
  return seq([oidDer(OIDS.subjectKeyIdentifier), octetString(octetString(keyId))]);
}
function extAuthorityKeyId(keyId) {
  return seq([oidDer(OIDS.authorityKeyIdentifier), octetString(seq([tlv(0x80, keyId)]))]);
}
function buildCertDer(opts) {
  const sigAlg = seq([oidDer(OIDS.sha256WithRSA), nullDer()]);
  const tbs = seq([
    tlv(0xa0, intDer(2)), intDer(opts.serialBytes), sigAlg,
    opts.issuerName,
    seq([utcTime(opts.notBefore), utcTime(opts.notAfter)]),
    opts.subjectName, opts.spkiDer,
    tlv(0xa3, seq(opts.extensions))
  ]);
  const signature = crypto.sign('sha256', tbs, opts.signingPrivateKey);
  return seq([tbs, sigAlg, bitString(signature)]);
}
async function generateChainIdentity(dataDir) {
  await fsp.mkdir(dataDir, { recursive: true });
  const rootPair = crypto.generateKeyPairSync('rsa', {
    modulusLength: 3072,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  });
  const leafPair = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  });
  const rootSpki = Buffer.from(rootPair.publicKey);
  const leafSpki = Buffer.from(leafPair.publicKey);
  const rootKeyId = keyIdOf(rootSpki);
  const leafKeyId = keyIdOf(leafSpki);
  const rootSerial = randomSerial();
  const leafSerial = randomSerial();
  const rootName = buildName(ROOT_ORG, ROOT_CN);
  const leafName = buildName(ORG, CN);
  const now = Date.now();
  const rootNotBefore = new Date(now - 10 * 60 * 1000);
  const rootNotAfter = new Date(now + ROOT_DAYS * 24 * 3600 * 1000);
  const leafNotBefore = new Date(now - 10 * 60 * 1000);
  const leafNotAfter = new Date(now + LEAF_DAYS * 24 * 3600 * 1000);
  // 根 CA：BasicConstraints critical CA:TRUE；KeyUsage critical keyCertSign + cRLSign
  const rootCertDer = buildCertDer({
    serialBytes: rootSerial, subjectName: rootName, issuerName: rootName, spkiDer: rootSpki,
    signingPrivateKey: rootPair.privateKey, notBefore: rootNotBefore, notAfter: rootNotAfter,
    extensions: [
      extBasicConstraints(true),
      extKeyUsage(Buffer.from([0x06]), 1),
      extSubjectKeyId(rootKeyId)
    ]
  });
  // 签名证书：BasicConstraints critical CA:FALSE；KeyUsage critical digitalSignature + nonRepudiation
  const leafCertDer = buildCertDer({
    serialBytes: leafSerial, subjectName: leafName, issuerName: rootName, spkiDer: leafSpki,
    signingPrivateKey: rootPair.privateKey, notBefore: leafNotBefore, notAfter: leafNotAfter,
    extensions: [
      extBasicConstraints(false),
      extKeyUsage(Buffer.from([0xc0]), 6),
      extSubjectKeyId(leafKeyId),
      extAuthorityKeyId(rootKeyId)
    ]
  });
  const meta = {
    version: 2,
    createdAt: new Date().toISOString(),
    org: ORG, cn: CN, rootOrg: ROOT_ORG, rootCn: ROOT_CN,
    leafFingerprint: hex(crypto.createHash('sha256').update(leafCertDer).digest()),
    rootFingerprint: hex(crypto.createHash('sha256').update(rootCertDer).digest()),
    serialHex: hex(leafSerial), rootSerialHex: hex(rootSerial),
    notBefore: leafNotBefore.toISOString(), notAfter: leafNotAfter.toISOString(),
    rootNotBefore: rootNotBefore.toISOString(), rootNotAfter: rootNotAfter.toISOString()
  };
  await Promise.all([
    fsp.writeFile(path.join(dataDir, 'key.pem'), leafPair.privateKey, { mode: 0o600 }),
    fsp.writeFile(path.join(dataDir, 'root-key.pem'), rootPair.privateKey, { mode: 0o600 }),
    fsp.writeFile(path.join(dataDir, 'cert.der'), leafCertDer, { mode: 0o644 }),
    fsp.writeFile(path.join(dataDir, 'cert.pem'), certPemOf(leafCertDer), { mode: 0o644 }),
    fsp.writeFile(path.join(dataDir, 'root-cert.der'), rootCertDer, { mode: 0o644 }),
    fsp.writeFile(path.join(dataDir, 'root-cert.pem'), certPemOf(rootCertDer), { mode: 0o644 }),
    fsp.writeFile(path.join(dataDir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n', { mode: 0o644 })
  ]);
  return loadIdentity(dataDir);
}
function loadIdentity(dataDir) {
  const keyPem = fs.readFileSync(path.join(dataDir, 'key.pem'), 'utf8');
  const certDer = fs.readFileSync(path.join(dataDir, 'cert.der'));
  const rootCertDer = fs.readFileSync(path.join(dataDir, 'root-cert.der'));
  const meta = JSON.parse(fs.readFileSync(path.join(dataDir, 'meta.json'), 'utf8'));
  if (meta.version !== 2) throw new Error('签发身份不是 CA 链版本');
  const parts = parseCertificateParts(certDer);
  return {
    privateKey: crypto.createPrivateKey(keyPem),
    certDer, rootCertDer,
    issuerDer: parts.issuerDer,
    serialDer: parts.serialDer,
    serialValue: parts.serialValue,
    createdAt: meta.createdAt,
    org: meta.org, cn: meta.cn, rootOrg: meta.rootOrg, rootCn: meta.rootCn,
    fingerprint: hex(crypto.createHash('sha256').update(certDer).digest()),
    rootFingerprint: hex(crypto.createHash('sha256').update(rootCertDer).digest()),
    notBefore: new Date(meta.notBefore), notAfter: new Date(meta.notAfter),
    rootNotBefore: new Date(meta.rootNotBefore), rootNotAfter: new Date(meta.rootNotAfter)
  };
}
function archiveLegacyIdentity(dataDir) {
  const legacyFiles = ['key.pem', 'cert.der', 'cert.pem', 'meta.json'].filter((f) => fs.existsSync(path.join(dataDir, f)));
  if (!legacyFiles.length) return;
  let legacyDir = path.join(dataDir, 'legacy-selfsigned');
  if (fs.existsSync(legacyDir)) legacyDir += '-' + Date.now();
  fs.mkdirSync(legacyDir, { recursive: true, mode: 0o700 });
  for (const f of legacyFiles) fs.renameSync(path.join(dataDir, f), path.join(legacyDir, f));
  console.log('[asset-sign] 旧版自签名密钥/证书已归档：' + legacyDir);
}
const CHAIN_FILES = ['key.pem', 'cert.der', 'root-cert.der', 'root-key.pem', 'meta.json'];
let identity;
if (CHAIN_FILES.every((f) => fs.existsSync(path.join(DATA_DIR, f)))) {
  identity = loadIdentity(DATA_DIR);
  if (identity.org !== ORG || identity.cn !== CN) {
    console.log(`[asset-sign] 沿用已持久化签发身份（${identity.org} / ${identity.cn}）；环境变量仅在首次生成时生效`);
  }
} else {
  if (!fs.existsSync(path.join(DATA_DIR, 'root-cert.der')) && fs.existsSync(path.join(DATA_DIR, 'cert.der'))) {
    archiveLegacyIdentity(DATA_DIR);
  }
  identity = await generateChainIdentity(DATA_DIR);
  console.log(`[asset-sign] 已生成新的私有根 CA 与签名证书：${DATA_DIR}`);
}

/* ---------------- PKCS#7 SignedData ---------------- */
function buildCms(digestBytes, issuedAtMs, id) {
  const signingTime = utcTime(new Date(issuedAtMs));
  const ctypeAttr = seq([oidDer(OIDS.contentType), setOf([oidDer(OIDS.data)])]);
  const mdAttr = seq([oidDer(OIDS.messageDigest), setOf([octetString(digestBytes)])]);
  const stAttr = seq([oidDer(OIDS.signingTime), setOf([signingTime])]);
  const attrsSet = setOf([ctypeAttr, mdAttr, stAttr]);
  const signature = crypto.sign('sha256', attrsSet, id.privateKey);
  const attrsImplicit = Buffer.from(attrsSet);
  attrsImplicit[0] = 0xa0;
  const digestAlg = seq([oidDer(OIDS.sha256), nullDer()]);
  const sigAlg = seq([oidDer(OIDS.sha256WithRSA), nullDer()]);
  const sid = seq([id.issuerDer, id.serialDer]);
  const signerInfo = seq([
    intDer(1), sid, digestAlg, attrsImplicit, sigAlg, octetString(signature)
  ]);
  const signedData = seq([
    intDer(1),
    setOf([digestAlg]),
    seq([oidDer(OIDS.data)]),
    tlv(0xa0, Buffer.concat([id.certDer, id.rootCertDer])),
    setOf([signerInfo])
  ]);
  return seq([oidDer(OIDS.signedData), tlv(0xa0, signedData)]);
}

const dummyDigest = Buffer.alloc(32, 0);
const CMS_LENGTH = buildCms(dummyDigest, Date.now(), identity).length;
const ALGORITHM_TEXT = 'RSA-2048 / SHA-256 / PKCS#7 分离签名（adbe.pkcs7.detached）';
const fingerprintGrouped = (identity.fingerprint.match(/.{1,4}/g) || []).join(' ');
const rootFingerprintGrouped = (identity.rootFingerprint.match(/.{1,4}/g) || []).join(' ');
const subjectText = identity.org === identity.cn ? identity.org : identity.org + ' / ' + identity.cn;
const rootSubjectText = identity.rootOrg === identity.rootCn ? identity.rootOrg : identity.rootOrg + ' / ' + identity.rootCn;

/* ---------------- HTTP 服务 ---------------- */
const rateBuckets = new Map();
function allowRequest(ip) {
  const now = Date.now();
  const bucket = rateBuckets.get(ip) || { start: now, count: 0 };
  if (now - bucket.start > 60000) { bucket.start = now; bucket.count = 0; }
  bucket.count++;
  rateBuckets.set(ip, bucket);
  if (rateBuckets.size > 5000) {
    for (const [k, v] of rateBuckets) if (now - v.start > 120000) rateBuckets.delete(k);
  }
  return bucket.count <= 240;
}
const authFailures = new Map();
function checkSignAuth(req, ip) {
  if (!PASSCODE_HASH) return { ok: false, status: 503, message: '签发服务未配置签发授权码，暂时禁止签发' };
  const provided = String(req.headers['x-sign-passcode'] || '');
  if (provided) {
    const providedHash = crypto.createHash('sha256').update(provided, 'utf8').digest();
    if (crypto.timingSafeEqual(providedHash, PASSCODE_HASH)) {
      authFailures.delete(ip);
      return { ok: true };
    }
  }
  const now = Date.now();
  let rec = authFailures.get(ip);
  if (!rec || now - rec.start > 60000) { rec = { start: now, count: 0 }; authFailures.set(ip, rec); }
  rec.count++;
  if (authFailures.size > 5000) {
    for (const [k, v] of authFailures) if (now - v.start > 120000) authFailures.delete(k);
  }
  if (rec.count > 10) return { ok: false, status: 429, message: '签发授权码错误次数过多，请稍后重试' };
  return { ok: false, status: 401, message: '签发授权码错误或未授权' };
}
function sendJson(res, statusCode, data, extraHeaders) {
  const body = Buffer.from(JSON.stringify(data));
  res.writeHead(statusCode, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  }, extraHeaders || {}));
  res.end(body);
}
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0, done = false;
    req.on('data', (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) { done = true; reject(Object.assign(new Error('请求体过大'), { status: 413 })); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => { if (!done) { done = true; resolve(Buffer.concat(chunks)); } });
    req.on('error', (e) => { if (!done) { done = true; reject(e); } });
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const ip = String(req.headers['x-real-ip'] || req.socket.remoteAddress || 'unknown');
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname;
    if (pathname === '/api/health' && req.method === 'GET') {
      sendJson(res, 200, {
        ok: true, service: 'asset-sign', version: VERSION, ready: true,
        subject: { org: identity.org, cn: identity.cn },
        rootSubject: { org: identity.rootOrg, cn: identity.rootCn },
        certFingerprint: identity.fingerprint, rootCertFingerprint: identity.rootFingerprint,
        signingEnabled: !!PASSCODE_HASH, passcodeRequired: true,
        keyCreatedAt: identity.createdAt
      });
      return;
    }
    if (!allowRequest(ip)) {
      sendJson(res, 429, { ok: false, message: '请求过于频繁，请稍后再试' });
      return;
    }
    if ((pathname === '/api/signing-cert' || pathname === '/api/signing-cert.cer') && req.method === 'GET') {
      const certBody = identity.rootCertDer;
      res.writeHead(200, {
        'Content-Type': 'application/pkix-cert',
        'Content-Length': certBody.length,
        'Content-Disposition': 'attachment; filename="sparkmaker-asset-signing-root.cer"',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      });
      res.end(certBody);
      return;
    }
    if (pathname === '/api/signing-info' && req.method === 'GET') {
      sendJson(res, 200, {
        ok: true,
        service: 'asset-sign', version: VERSION,
        subject: { org: identity.org, cn: identity.cn },
        subjectText,
        rootSubject: { org: identity.rootOrg, cn: identity.rootCn },
        rootSubjectText,
        certFingerprint: identity.fingerprint,
        certFingerprintGrouped: fingerprintGrouped,
        rootCertFingerprint: identity.rootFingerprint,
        rootCertFingerprintGrouped: rootFingerprintGrouped,
        chain: true,
        passcodeRequired: true,
        signingEnabled: !!PASSCODE_HASH,
        serialHex: hex(identity.serialValue),
        notBefore: identity.notBefore.toISOString(),
        notAfter: identity.notAfter.toISOString(),
        rootNotBefore: identity.rootNotBefore.toISOString(),
        rootNotAfter: identity.rootNotAfter.toISOString(),
        keyCreatedAt: identity.createdAt,
        algorithm: ALGORITHM_TEXT,
        digestAlgorithm: 'SHA-256',
        cmsLength: CMS_LENGTH,
        serverTime: Date.now()
      });
      return;
    }
    if (pathname === '/api/sign') {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, message: '请使用 POST 请求' }, { Allow: 'POST' });
        return;
      }
      const auth = checkSignAuth(req, ip);
      if (!auth.ok) {
        sendJson(res, auth.status, { ok: false, message: auth.message });
        return;
      }
      const ct = String(req.headers['content-type'] || '');
      if (!ct.toLowerCase().includes('application/json')) {
        sendJson(res, 415, { ok: false, message: '请求体需为 application/json' });
        return;
      }
      let body;
      try { body = await readBody(req, 4096); }
      catch (e) { sendJson(res, e.status || 400, { ok: false, message: e.message || '读取请求失败' }); return; }
      let data;
      try { data = JSON.parse(body.toString('utf8')); }
      catch (e) { sendJson(res, 400, { ok: false, message: '请求 JSON 格式错误' }); return; }
      const digest = Buffer.from(String(data && data.digest || ''), 'base64');
      if (digest.length !== 32 || digest.toString('base64') !== String(data.digest || '').trim()) {
        sendJson(res, 400, { ok: false, message: 'digest 必须是 32 字节 SHA-256 摘要的 Base64' });
        return;
      }
      const issuedAt = Number(data && data.issuedAt);
      const now = Date.now();
      if (!Number.isFinite(issuedAt) || Math.abs(now - issuedAt) > 10 * 60 * 1000) {
        sendJson(res, 400, { ok: false, message: '签发时间超出允许范围，请校准设备时间后重试' });
        return;
      }
      const cms = buildCms(digest, Math.round(issuedAt), identity);
      if (cms.length !== CMS_LENGTH) {
        console.error('[asset-sign] CMS 长度异常', cms.length, CMS_LENGTH);
        sendJson(res, 500, { ok: false, message: '签名服务内部错误' });
        return;
      }
      console.log(`[asset-sign] signed digest=${digest.toString('hex').slice(0, 16)}… issuedAt=${new Date(Math.round(issuedAt)).toISOString()} ip=${ip}`);
      sendJson(res, 200, {
        ok: true, cms: cms.toString('base64'), cmsLength: cms.length,
        signingTime: new Date(Math.round(issuedAt)).toISOString(),
        algorithm: ALGORITHM_TEXT
      });
      return;
    }
    sendJson(res, 404, { ok: false, message: '接口不存在' });
  } catch (err) {
    console.error('[asset-sign] error:', err);
    if (!res.headersSent) sendJson(res, 500, { ok: false, message: '服务内部错误' });
    else res.end();
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[asset-sign] 在线签发服务已启动 http://${HOST}:${PORT}`);
  console.log(`[asset-sign] 签名证书主体：${subjectText}`);
  console.log(`[asset-sign] 签名证书 SHA-256：${fingerprintGrouped}`);
  console.log(`[asset-sign] 根证书主体：${rootSubjectText}`);
  console.log(`[asset-sign] 根证书 SHA-256：${rootFingerprintGrouped}`);
  if (PASSCODE_HASH) {
    if (SIGN_PASSCODE.length < 8) console.warn('[asset-sign] 警告：签发授权码过短，建议至少 12 位');
    console.log('[asset-sign] 签发授权码：已配置（/api/sign 需携带 X-Sign-Passcode）');
  } else {
    console.warn('[asset-sign] 未配置 SIGN_PASSCODE：/api/sign 已禁止签发（fail-closed）');
  }
  console.log(`[asset-sign] 预留 CMS 长度：${CMS_LENGTH} 字节；数据目录：${DATA_DIR}`);
});
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 2000).unref(); });
}
