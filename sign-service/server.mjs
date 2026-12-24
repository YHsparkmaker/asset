#!/usr/bin/env node
/*
 * 资产盘点助手 · 在线签发服务（零依赖，Node 22+）
 * 职责：持有 RSA-2048 签名私钥与自签名 X.509 证书，只接受“文件摘要 + 签发时间”并返回 PKCS#7 分离签名。
 * 不接触台账、不保存任何核对数据；私钥不出服务器。
 * 环境变量：HOST(默认 127.0.0.1) PORT(默认 8795) DATA_DIR(默认 ./data) SIGN_ORG SIGN_CN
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
const CN = process.env.SIGN_CN || '在线签发服务';
const CERT_DAYS = 3650;
const VERSION = '1.0.0';

const OIDS = {
  sha256: '2.16.840.1.101.3.4.2.1',
  sha256WithRSA: '1.2.840.113549.1.1.11',
  data: '1.2.840.113549.1.7.1',
  signedData: '1.2.840.113549.1.7.2',
  contentType: '1.2.840.113549.1.9.3',
  messageDigest: '1.2.840.113549.1.9.4',
  signingTime: '1.2.840.113549.1.9.5',
  basicConstraints: '2.5.29.19',
  keyUsage: '2.5.29.15'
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

/* ---------------- 身份（首次启动生成，落盘持久化） ---------------- */
async function generateIdentity(dataDir) {
  await fsp.mkdir(dataDir, { recursive: true });
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  });
  let serial = crypto.randomBytes(16);
  serial[0] &= 0x7f;
  if (serial[0] === 0) serial[0] = 1;
  const serialInt = intDer(serial);
  const name = buildName(ORG, CN);
  const notBefore = new Date(Date.now() - 10 * 60 * 1000);
  const notAfter = new Date(Date.now() + CERT_DAYS * 24 * 3600 * 1000);
  const sigAlg = seq([oidDer(OIDS.sha256WithRSA), nullDer()]);
  const validity = seq([utcTime(notBefore), utcTime(notAfter)]);
  const extBasic = seq([oidDer(OIDS.basicConstraints), boolTrue(), octetString(seq([]))]);
  // keyUsage: digitalSignature(bit0) + nonRepudiation(bit1) → 两个有效位，6 个未用位，数据字节 0xC0
  const extKeyUsage = seq([oidDer(OIDS.keyUsage), boolTrue(), octetString(bitString(Buffer.from([0xc0])))]);
  const extensions = tlv(0xa3, seq([extBasic, extKeyUsage]));
  const tbs = seq([tlv(0xa0, intDer(2)), serialInt, sigAlg, name, validity, name, Buffer.from(publicKey), extensions]);
  const signature = crypto.sign('sha256', tbs, privateKey);
  const certDer = seq([tbs, sigAlg, bitString(signature)]);
  const certPem = '-----BEGIN CERTIFICATE-----\n' + certDer.toString('base64').match(/.{1,64}/g).join('\n') + '\n-----END CERTIFICATE-----\n';
  const meta = {
    version: 1, createdAt: new Date().toISOString(), org: ORG, cn: CN,
    serialHex: hex(crypto.createHash('sha256').update(serialInt).digest().subarray(0, 8)),
    notBefore: notBefore.toISOString(), notAfter: notAfter.toISOString()
  };
  const keyPath = path.join(dataDir, 'key.pem');
  const certPath = path.join(dataDir, 'cert.pem');
  const derPath = path.join(dataDir, 'cert.der');
  const metaPath = path.join(dataDir, 'meta.json');
  await fsp.writeFile(keyPath, privateKey, { mode: 0o600 });
  await fsp.writeFile(certPath, certPem, { mode: 0o644 });
  await fsp.writeFile(derPath, certDer, { mode: 0o644 });
  await fsp.writeFile(metaPath, JSON.stringify(meta, null, 2) + '\n', { mode: 0o644 });
  return loadIdentity(dataDir);
}
function loadIdentity(dataDir) {
  const keyPem = fs.readFileSync(path.join(dataDir, 'key.pem'), 'utf8');
  const certDer = fs.readFileSync(path.join(dataDir, 'cert.der'));
  const meta = JSON.parse(fs.readFileSync(path.join(dataDir, 'meta.json'), 'utf8'));
  const parts = parseCertificateParts(certDer);
  return {
    privateKey: crypto.createPrivateKey(keyPem),
    certDer,
    issuerDer: parts.issuerDer,
    serialDer: parts.serialDer,
    serialValue: parts.serialValue,
    createdAt: meta.createdAt,
    org: meta.org,
    cn: meta.cn,
    fingerprint: hex(crypto.createHash('sha256').update(certDer).digest()),
    notBefore: new Date(meta.notBefore),
    notAfter: new Date(meta.notAfter)
  };
}
let identity;
try {
  identity = loadIdentity(DATA_DIR);
} catch (e) {
  identity = await generateIdentity(DATA_DIR);
  console.log(`[asset-sign] 已生成新的在线签发密钥与自签名证书：${DATA_DIR}`);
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
    tlv(0xa0, id.certDer),
    setOf([signerInfo])
  ]);
  return seq([oidDer(OIDS.signedData), tlv(0xa0, signedData)]);
}

const dummyDigest = Buffer.alloc(32, 0);
const CMS_LENGTH = buildCms(dummyDigest, Date.now(), identity).length;
const ALGORITHM_TEXT = 'RSA-2048 / SHA-256 / PKCS#7 分离签名（adbe.pkcs7.detached）';
const fingerprintGrouped = (identity.fingerprint.match(/.{1,4}/g) || []).join(' ');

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
        certFingerprint: identity.fingerprint, keyCreatedAt: identity.createdAt
      });
      return;
    }
    if (!allowRequest(ip)) {
      sendJson(res, 429, { ok: false, message: '请求过于频繁，请稍后再试' });
      return;
    }
    if (pathname === '/api/signing-info' && req.method === 'GET') {
      sendJson(res, 200, {
        ok: true,
        service: 'asset-sign', version: VERSION,
        subject: { org: identity.org, cn: identity.cn },
        subjectText: identity.org + ' / ' + identity.cn,
        certFingerprint: identity.fingerprint,
        certFingerprintGrouped: fingerprintGrouped,
        serialHex: hex(identity.serialValue),
        notBefore: identity.notBefore.toISOString(),
        notAfter: identity.notAfter.toISOString(),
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
  console.log(`[asset-sign] 证书主体：${identity.org} / ${identity.cn}`);
  console.log(`[asset-sign] 证书 SHA-256：${fingerprintGrouped}`);
  console.log(`[asset-sign] 预留 CMS 长度：${CMS_LENGTH} 字节；数据目录：${DATA_DIR}`);
});
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 2000).unref(); });
}
