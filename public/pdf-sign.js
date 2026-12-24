/* 在线签发 · PDF 数字签名与验签（PKCS#7 分离签名，adbe.pkcs7.detached）
 * 私钥只保存在服务器端；页面通过 /api/signing-info 与 /api/sign 获取签名。
 * 本文件只负责：构造带签名域的 PDF、计算待签摘要、嵌入 CMS、校验签名与内容完整性。
 */
(function (global) {
  'use strict';

  var subtle = global.crypto && global.crypto.subtle;
  var enc = new TextEncoder();
  var dec = new TextDecoder();

  var OIDS = {
    sha256: '2.16.840.1.101.3.4.2.1',
    sha256WithRSA: '1.2.840.113549.1.1.11',
    rsaEncryption: '1.2.840.113549.1.1.1',
    data: '1.2.840.113549.1.7.1',
    signedData: '1.2.840.113549.1.7.2',
    contentType: '1.2.840.113549.1.9.3',
    messageDigest: '1.2.840.113549.1.9.4',
    signingTime: '1.2.840.113549.1.9.5'
  };
  var NAME_ATTR = {
    '2.5.4.3': 'cn',
    '2.5.4.6': 'c',
    '2.5.4.7': 'l',
    '2.5.4.8': 'st',
    '2.5.4.10': 'org',
    '2.5.4.11': 'ou'
  };

  function concatBytes() {
    var parts = arguments, total = 0, i;
    for (i = 0; i < parts.length; i++) total += parts[i].length;
    var out = new Uint8Array(total), off = 0;
    for (i = 0; i < parts.length; i++) { out.set(parts[i], off); off += parts[i].length; }
    return out;
  }
  function ascii(str) {
    var out = new Uint8Array(str.length);
    for (var i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
    return out;
  }
  function utf16beBytes(str) {
    var out = new Uint8Array(str.length * 2);
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      out[i * 2] = (c >> 8) & 0xff; out[i * 2 + 1] = c & 0xff;
    }
    return out;
  }
  function bytesToHex(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
    return s.toUpperCase();
  }
  function hexToBytes(hex) {
    hex = String(hex || '').replace(/\s+/g, '');
    if (hex.length % 2) throw new Error('十六进制数据长度异常');
    var out = new Uint8Array(hex.length / 2);
    for (var i = 0; i < out.length; i++) {
      var b = parseInt(hex.substr(i * 2, 2), 16);
      if (isNaN(b)) throw new Error('十六进制数据格式异常');
      out[i] = b;
    }
    return out;
  }
  function groupFingerprint(hex) {
    return (String(hex || '').toUpperCase().match(/.{1,4}/g) || []).join(' ');
  }
  function subjectDisplay(name) {
    if (!name) return '';
    if (name.org && name.cn && name.org !== name.cn) return name.org + ' / ' + name.cn;
    return name.org || name.cn || '';
  }
  function bytesToBase64(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return global.btoa(s);
  }
  function base64ToBytes(b64) {
    var bin = global.atob(String(b64 || ''));
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function bytesToBinaryString(bytes) {
    var chunks = [], step = 0x8000;
    for (var i = 0; i < bytes.length; i += step) {
      chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, Math.min(bytes.length, i + step))));
    }
    return chunks.join('');
  }
  function indexOfAscii(bytes, text) {
    var pat = ascii(text), limit = bytes.length - pat.length;
    outer: for (var i = 0; i <= limit; i++) {
      for (var j = 0; j < pat.length; j++) if (bytes[i + j] !== pat[j]) continue outer;
      return i;
    }
    return -1;
  }

  /* ---------------- DER 解析 ---------------- */
  function parseTlv(buf, offset, limit) {
    var start = offset;
    if (offset >= limit) throw new Error('DER 数据意外结束');
    var tag = buf[offset++];
    if (offset >= limit) throw new Error('DER 长度缺失');
    var l = buf[offset++];
    if (l & 0x80) {
      var n = l & 0x7f;
      if (n === 0 || n > 4) throw new Error('不支持的 DER 长度编码');
      l = 0;
      for (var i = 0; i < n; i++) {
        if (offset >= limit) throw new Error('DER 长度截断');
        l = l * 256 + buf[offset++];
      }
    }
    if (offset + l > limit) throw new Error('DER 内容长度越界');
    return { tag: tag, start: start, contentStart: offset, end: offset + l, len: l };
  }
  function children(buf, tlv) {
    var out = [], pos = tlv.contentStart;
    while (pos < tlv.end) {
      var child = parseTlv(buf, pos, tlv.end);
      out.push(child);
      pos = child.end;
    }
    return out;
  }
  function oidContent(str) {
    var arcs = str.split('.').map(Number);
    var bytes = [arcs[0] * 40 + arcs[1]];
    for (var i = 2; i < arcs.length; i++) {
      var v = arcs[i];
      if (v < 128) { bytes.push(v); continue; }
      var group = [v & 0x7f];
      v = Math.floor(v / 128);
      while (v > 0) { group.unshift((v & 0x7f) | 0x80); v = Math.floor(v / 128); }
      for (var j = 0; j < group.length; j++) bytes.push(group[j]);
    }
    return new Uint8Array(bytes);
  }
  function oidText(content) {
    var arcs = [], v = 0, first = true;
    for (var i = 0; i < content.length; i++) {
      v = v * 128 + (content[i] & 0x7f);
      if (!(content[i] & 0x80)) {
        if (first) { arcs.push(Math.floor(v / 40), v % 40); first = false; }
        else arcs.push(v);
        v = 0;
      }
    }
    return arcs.join('.');
  }
  function rawOf(buf, tlv) { return buf.subarray(tlv.start, tlv.end); }
  function contentOf(buf, tlv) { return buf.subarray(tlv.contentStart, tlv.end); }
  function equalBytes(a, b) {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  function stripLeadingZeros(bytes) {
    var i = 0;
    while (i < bytes.length - 1 && bytes[i] === 0) i++;
    return bytes.subarray(i);
  }
  function decodeDirectoryString(tag, content) {
    if (tag === 0x0c || tag === 0x13 || tag === 0x16 || tag === 0x1a) {
      try { return dec.decode(content); } catch (e) { return ''; }
    }
    if (tag === 0x0e) { // BMPString
      try { return new TextDecoder('utf-16be').decode(content); } catch (e) { return ''; }
    }
    if (tag === 0x1c) { // UniversalString
      var s = '';
      for (var i = 0; i + 3 < content.length; i += 4) {
        var cp = ((content[i] << 24) | (content[i + 1] << 16) | (content[i + 2] << 8) | content[i + 3]) >>> 0;
        s += String.fromCodePoint(cp);
      }
      return s;
    }
    if (tag === 0x14) { // TeletexString/T61
      var t = '';
      for (var j = 0; j < content.length; j++) t += String.fromCharCode(content[j]);
      return t;
    }
    return '';
  }
  function parseName(buf, tlv) {
    var result = { raw: rawOf(buf, tlv).slice(), text: '' };
    var parts = [];
    var rdns = children(buf, tlv);
    for (var i = 0; i < rdns.length; i++) {
      var attrs = children(buf, rdns[i]);
      for (var j = 0; j < attrs.length; j++) {
        var kv = children(buf, attrs[j]);
        if (kv.length < 2 || kv[0].tag !== 0x06) continue;
        var key = oidText(contentOf(buf, kv[0]));
        var name = NAME_ATTR[key];
        var val = decodeDirectoryString(kv[1].tag, contentOf(buf, kv[1]));
        if (name) result[name] = val;
        parts.push((name ? name.toUpperCase() : key) + '=' + val);
      }
    }
    result.text = parts.join(', ');
    return result;
  }
  function parseDerTime(buf, tlv) {
    var s = dec.decode(contentOf(buf, tlv));
    var m = s.match(/^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?Z$/);
    if (tlv.tag === 0x17 && m) {
      var yy = Number(m[1]);
      var year = yy >= 50 ? 1900 + yy : 2000 + yy;
      return new Date(Date.UTC(year, Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0)));
    }
    var g = s.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?Z$/);
    if (tlv.tag === 0x18 && g) {
      return new Date(Date.UTC(Number(g[1]), Number(g[2]) - 1, Number(g[3]), Number(g[4]), Number(g[5]), Number(g[6] || 0)));
    }
    return null;
  }
  function parseCertificate(certDer) {
    var cert = parseTlv(certDer, 0, certDer.length);
    if (cert.tag !== 0x30) throw new Error('证书格式异常');
    var top = children(certDer, cert);
    if (top.length < 3) throw new Error('证书结构不完整');
    var tbs = top[0];
    if (tbs.tag !== 0x30) throw new Error('证书 TBSCertificate 异常');
    var t = children(certDer, tbs);
    var idx = 0;
    if (t[idx] && t[idx].tag === 0xA0) idx++; // version
    var serial = t[idx++];
    var tbsSigAlg = t[idx++];
    var issuerTlv = t[idx++];
    var validityTlv = t[idx++];
    var subjectTlv = t[idx++];
    var spkiTlv = t[idx++];
    if (!serial || serial.tag !== 0x02 || !issuerTlv || !validityTlv || !subjectTlv || !spkiTlv || spkiTlv.tag !== 0x30) {
      throw new Error('证书字段不完整');
    }
    var validityKids = children(certDer, validityTlv);
    var certSignature = top[2] && top[2].tag === 0x03 && top[2].end > top[2].contentStart + 1
      ? certDer.subarray(top[2].contentStart + 1, top[2].end).slice() : null;
    return {
      der: certDer.slice(),
      tbsDer: rawOf(certDer, tbs).slice(),
      serialDer: rawOf(certDer, serial).slice(),
      serialValue: stripLeadingZeros(contentOf(certDer, serial)).slice(),
      issuerDer: rawOf(certDer, issuerTlv).slice(),
      issuer: parseName(certDer, issuerTlv),
      subjectDer: rawOf(certDer, subjectTlv).slice(),
      subject: parseName(certDer, subjectTlv),
      validityDer: rawOf(certDer, validityTlv).slice(),
      notBefore: validityKids[0] ? parseDerTime(certDer, validityKids[0]) : null,
      notAfter: validityKids[1] ? parseDerTime(certDer, validityKids[1]) : null,
      spkiDer: rawOf(certDer, spkiTlv).slice(),
      signature: certSignature
    };
  }

  /* ---------------- 在线签发接口 ---------------- */
  function apiUrl(path) {
    var base = global.ASSET_SIGN_API_BASE || '';
    var clean = String(path).replace(/^\/+/, '');
    if (base) return String(base).replace(/\/+$/, '') + '/' + clean;
    var docBase = (global.document && global.document.baseURI) || global.location.href;
    return new global.URL(clean, docBase).href;
  }
  async function getSigningInfo() {
    if (!subtle) throw new Error('当前页面不是安全上下文，无法使用在线签发');
    var resp;
    try {
      resp = await global.fetch(apiUrl('api/signing-info'), { cache: 'no-store' });
    } catch (e) {
      throw new Error('无法连接在线签发服务，请检查网络后重试');
    }
    var data = null;
    try { data = await resp.json(); } catch (e) {}
    if (!resp.ok || !data || !data.ok) {
      throw new Error((data && data.message) || ('在线签发服务暂不可用（HTTP ' + resp.status + '）'));
    }
    if (!data.cmsLength || !data.subject || !data.certFingerprint) throw new Error('在线签发服务返回的信息不完整');
    return data;
  }
  async function requestSignature(digestBytes, issuedAt, passcode) {
    if (!passcode) throw new Error('请输入签发授权码（向管理员获取）');
    var resp;
    try {
      resp = await global.fetch(apiUrl('api/sign'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sign-Passcode': String(passcode) },
        body: JSON.stringify({ digest: bytesToBase64(digestBytes), issuedAt: issuedAt })
      });
    } catch (e) {
      throw new Error('无法连接在线签发服务，请检查网络后重试');
    }
    var data = null;
    try { data = await resp.json(); } catch (e) {}
    if (!resp.ok || !data || !data.ok) {
      throw new Error((data && data.message) || ('在线签发失败（HTTP ' + resp.status + '）'));
    }
    if (!data.cms) throw new Error('在线签发服务未返回签名数据');
    return data;
  }
  async function getSigningRootCert() {
    var resp;
    try {
      resp = await global.fetch(apiUrl('api/signing-cert'), { cache: 'no-store' });
    } catch (e) {
      throw new Error('无法连接在线签发服务，请检查网络后重试');
    }
    if (!resp.ok) throw new Error('下载签发根证书失败（HTTP ' + resp.status + '）');
    var buf = await resp.arrayBuffer();
    var bytes = new Uint8Array(buf);
    if (bytes.length < 200) throw new Error('签发根证书数据异常');
    return bytes;
  }

  /* ---------------- PDF 生成（留出 CMS 签名位） ---------------- */
  function pad2(n) { return n < 10 ? '0' + n : '' + n; }
  function pdfDate(ms) {
    var d = new Date(ms);
    var off = -d.getTimezoneOffset();
    var sign = off >= 0 ? '+' : '-';
    off = Math.abs(off);
    return 'D:' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) +
      pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds()) +
      sign + pad2(Math.floor(off / 60)) + "'" + pad2(off % 60) + "'";
  }
  function pdfHexText(str) {
    return '<FEFF' + bytesToHex(utf16beBytes(String(str == null ? '' : str))) + '>';
  }
  function escapeLiteral(str) {
    return String(str == null ? '' : str).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  }
  function paddedNum(n, width) {
    var s = String(n);
    while (s.length < width) s = ' ' + s;
    return s;
  }

  async function preparePdf(options) {
    var pages = options && options.pages;
    var info = (options && options.info) || {};
    var payload = (options && options.payload) || {};
    if (!Array.isArray(pages) || !pages.length) throw new Error('报告没有页面');
    var cmsLength = info.cmsLength;
    if (!(cmsLength > 0)) throw new Error('缺少在线签发参数（cmsLength）');
    var issuedAt = payload.issuedAt || Date.now();
    var docId = String(payload.docId || '');
    if (!/^[A-Za-z0-9._-]+$/.test(docId)) throw new Error('文档编号格式异常');

    var N = pages.length;
    var pageBase = 4;
    var acroFormObj = 4 + N * 3;
    var annotObj = acroFormObj + 1;
    var sigObj = acroFormObj + 2;
    var totalObjs = sigObj;
    var placeholder = '<' + new Array(cmsLength * 2 + 1).join('0') + '>';
    var brPlaceholder = '[0 0000000000 0000000000 0000000000]';

    var chunks = [], length = 0, offsets = {};
    function push(bytes) { chunks.push(bytes); length += bytes.length; }
    function pushAscii(text) { push(ascii(text)); }
    function startObj(num) { offsets[num] = length; pushAscii(num + ' 0 obj\n'); }
    function endObj() { pushAscii('\nendobj\n'); }

    push(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

    startObj(1);
    pushAscii('<< /Type /Catalog /Pages 2 0 R /AcroForm ' + acroFormObj + ' 0 R >>');
    endObj();

    var kids = [];
    for (var i = 0; i < N; i++) kids.push((pageBase + i * 3) + ' 0 R');
    startObj(2);
    pushAscii('<< /Type /Pages /Kids [' + kids.join(' ') + '] /Count ' + N + ' >>');
    endObj();

    var title = '固定资产盘点核对完成证明 · ' + docId;
    var author = (info.subject && (info.subject.org || info.subject.cn)) || payload.issuer || '';
    var subjectLine = '台账：' + ((payload.ledger && payload.ledger.fileName) || '') + '；已核对 ' +
      ((payload.result && payload.result.matchedRows) || 0) + '/' + ((payload.ledger && payload.ledger.total) || 0) + ' 条';
    var creator = '资产盘点助手 v' + (payload.appVersion || '');
    var summaryJson = JSON.stringify(payload);
    var pdfM = pdfDate(issuedAt);
    startObj(3);
    pushAscii('<< /Title ' + pdfHexText(title) +
      ' /Author ' + pdfHexText(author) +
      ' /Subject ' + pdfHexText(subjectLine) +
      ' /Creator ' + pdfHexText(creator) +
      ' /Producer (asset-check-assistant online signing service; RSA-2048/SHA-256; PKCS#7 detached)' +
      ' /CreationDate (' + pdfM + ') /ModDate (' + pdfM + ')' +
      ' /AuditId (' + escapeLiteral(docId) + ')' +
      ' /AuditSummary ' + pdfHexText(summaryJson) + ' >>');
    endObj();

    var pageW = '595.28', pageH = '841.89';
    for (var p = 0; p < N; p++) {
      var pageObj = pageBase + p * 3, contentObj = pageObj + 1, imgObj = pageObj + 2;
      var page = pages[p];
      if (!page || !page.jpeg || !page.width || !page.height) throw new Error('第 ' + (p + 1) + ' 页图像数据异常');
      startObj(pageObj);
      pushAscii('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + pageW + ' ' + pageH + ']' +
        ' /Resources << /XObject << /Im0 ' + imgObj + ' 0 R >> /ProcSet [/PDF /ImageC] >>' +
        ' /Contents ' + contentObj + ' 0 R' + (p === 0 ? ' /Annots [' + annotObj + ' 0 R]' : '') + ' >>');
      endObj();

      var content = ascii('q ' + pageW + ' 0 0 ' + pageH + ' 0 0 cm /Im0 Do Q\n');
      startObj(contentObj);
      pushAscii('<< /Length ' + content.length + ' >>\nstream\n');
      push(content);
      pushAscii('endstream');
      endObj();

      startObj(imgObj);
      pushAscii('<< /Type /XObject /Subtype /Image /Width ' + page.width + ' /Height ' + page.height +
        ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + page.jpeg.length + ' >>\nstream\n');
      push(page.jpeg);
      pushAscii('\nendstream');
      endObj();
    }

    startObj(acroFormObj);
    pushAscii('<< /Fields [' + annotObj + ' 0 R] /SigFlags 3 /NeedAppearances true >>');
    endObj();

    startObj(annotObj);
    pushAscii('<< /Type /Annot /Subtype /Widget /FT /Sig /T (Signature1) /Rect [0 0 0 0] /F 132 /P ' + pageBase + ' 0 R /V ' + sigObj + ' 0 R >>');
    endObj();

    startObj(sigObj);
    var sigName = (info.subject && info.subject.org && info.subject.cn)
      ? (info.subject.org + ' · ' + info.subject.cn)
      : ((info.subject && (info.subject.org || info.subject.cn)) || '星火智造');
    pushAscii('<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached' +
      ' /ByteRange ' + brPlaceholder +
      ' /Contents ' + placeholder +
      ' /Name ' + pdfHexText(sigName) +
      ' /M (' + pdfM + ')' +
      ' /Reason ' + pdfHexText('固定资产盘点核对完成证明（在线电子签发）') +
      ' /Location ' + pdfHexText((info.subject && info.subject.org) || '') + ' >>');
    endObj();

    var xrefOffset = length;
    pushAscii('xref\n0 ' + (totalObjs + 1) + '\n0000000000 65535 f \n');
    for (var o = 1; o <= totalObjs; o++) {
      if (offsets[o] == null) throw new Error('PDF 对象偏移缺失：' + o);
      var offStr = String(offsets[o]);
      while (offStr.length < 10) offStr = '0' + offStr;
      pushAscii(offStr + ' 00000 n \n');
    }
    var idBytes = new Uint8Array(16);
    global.crypto.getRandomValues(idBytes);
    var idHex = bytesToHex(idBytes);
    pushAscii('trailer\n<< /Size ' + (totalObjs + 1) + ' /Root 1 0 R /Info 3 0 R /ID [<' + idHex + '> <' + idHex + '>] >>\n' +
      'startxref\n' + xrefOffset + '\n%%EOF\n');

    var bytes = concatBytes.apply(null, chunks);
    var brStart = indexOfAscii(bytes, '/ByteRange ' + brPlaceholder);
    if (brStart < 0) throw new Error('PDF 签名域构造失败');
    brStart += '/ByteRange '.length;
    var contentsPos = indexOfAscii(bytes, '/Contents ' + placeholder);
    if (contentsPos < 0) throw new Error('PDF 签名内容占位构造失败');
    var br1 = contentsPos + '/Contents '.length;
    var br2 = br1 + placeholder.length;
    if (br1 <= 0 || br2 >= bytes.length) throw new Error('PDF 签名范围异常');
    var br3 = bytes.length - br2;
    var brText = '[0' + (' ' + paddedNum(br1, 10)) + (' ' + paddedNum(br2, 10)) + (' ' + paddedNum(br3, 10)) + ']';
    if (brText.length !== brPlaceholder.length) throw new Error('PDF 签名范围长度异常');
    bytes.set(ascii(brText), brStart);

    return {
      bytes: bytes,
      byteRange: [0, br1, br2, br3],
      cmsHexStart: br1 + 1,
      cmsHexLength: cmsLength * 2,
      docId: docId
    };
  }

  async function digestPreparedPdf(prepared) {
    var b = prepared.bytes, br = prepared.byteRange;
    var signedPart = concatBytes(b.subarray(0, br[1]), b.subarray(br[2], br[2] + br[3]));
    return new Uint8Array(await subtle.digest('SHA-256', signedPart));
  }

  function embedSignature(prepared, cmsBytes) {
    if (!cmsBytes || cmsBytes.length !== prepared.cmsHexLength / 2) {
      throw new Error('签名数据长度与预留签名域不一致（' + (cmsBytes ? cmsBytes.length : 0) + ' / ' + (prepared.cmsHexLength / 2) + ' 字节）');
    }
    var hex = bytesToHex(cmsBytes);
    if (hex.length !== prepared.cmsHexLength) throw new Error('签名十六进制长度异常');
    prepared.bytes.set(ascii(hex), prepared.cmsHexStart);
    return prepared.bytes;
  }

  /* ---------------- 验签 ---------------- */
  function parseSignedAttrs(cms, attrsTlv) {
    var result = { messageDigest: null, contentType: null, signingTime: null, raw: rawOf(cms, attrsTlv).slice() };
    var content = contentOf(cms, attrsTlv);
    var pos = 0, base = attrsTlv.contentStart;
    while (pos < content.length) {
      var attr = parseTlv(cms, base + pos, attrsTlv.end);
      pos = attr.end - base;
      var kids = children(cms, attr);
      if (kids.length < 2 || kids[0].tag !== 0x06) continue;
      var type = oidText(contentOf(cms, kids[0]));
      var values = children(cms, kids[1]);
      if (!values.length) continue;
      if (type === OIDS.messageDigest && values[0].tag === 0x04) {
        result.messageDigest = contentOf(cms, values[0]).slice();
      } else if (type === OIDS.contentType && values[0].tag === 0x06) {
        result.contentType = oidText(contentOf(cms, values[0]));
      } else if (type === OIDS.signingTime && (values[0].tag === 0x17 || values[0].tag === 0x18)) {
        result.signingTime = parseDerTime(cms, values[0]);
      }
    }
    return result;
  }

  async function verifyPdf(input) {
    try {
      if (!subtle) throw new Error('当前页面不是安全上下文，无法验签');
      var bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
      if (bytes.length < 64) throw new Error('文件为空或过小，不是有效的 PDF');
      var head = dec.decode(bytes.subarray(0, 5));
      if (head !== '%PDF-') throw new Error('不是 PDF 文件（缺少 PDF 文件头）');
      var bin = bytesToBinaryString(bytes);
      if (bin.indexOf('/SubFilter /adbe.pkcs7.detached') === -1 && bin.indexOf('/SubFilter/adbe.pkcs7.detached') === -1) {
        throw new Error('未找到本工具支持的签名域（adbe.pkcs7.detached）');
      }
      var m = bin.match(/\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/);
      if (!m) throw new Error('未找到签名范围（ByteRange），文件可能已损坏');
      var br = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
      if (br[0] !== 0 || br[1] <= 0 || br[3] <= 0 || br[2] <= br[1] || br[2] + br[3] !== bytes.length) {
        throw new Error('签名范围与文件长度不一致，文件可能已被修改');
      }
      if (bytes[br[1]] !== 0x3c || bytes[br[2] - 1] !== 0x3e) throw new Error('签名内容边界异常，文件可能已被修改');
      var cmsHex = dec.decode(bytes.subarray(br[1] + 1, br[2] - 1));
      if (!/^[0-9a-fA-F\s]+$/.test(cmsHex)) throw new Error('签名数据不是有效的十六进制');
      var cms = hexToBytes(cmsHex);
      if (!cms.length) throw new Error('签名数据为空');

      var docHash = new Uint8Array(await subtle.digest('SHA-256', concatBytes(bytes.subarray(0, br[1]), bytes.subarray(br[2], br[2] + br[3]))));

      var ci = parseTlv(cms, 0, cms.length);
      if (ci.tag !== 0x30) throw new Error('签名数据结构异常');
      var ciKids = children(cms, ci);
      if (ciKids.length < 2 || ciKids[0].tag !== 0x06 || !equalBytes(contentOf(cms, ciKids[0]), oidContent(OIDS.signedData))) {
        throw new Error('签名不是 PKCS#7 SignedData');
      }
      var sdWrap = ciKids[1];
      if (sdWrap.tag !== 0xA0) throw new Error('签名内容结构异常');
      var sd = parseTlv(cms, sdWrap.contentStart, sdWrap.end);
      if (sd.tag !== 0x30) throw new Error('SignedData 结构异常');
      var sdParts = children(cms, sd);
      var si = 0;
      si++; // version
      var digestAlgs = sdParts[si++];
      if (!digestAlgs || digestAlgs.tag !== 0x31) throw new Error('摘要算法集合缺失');
      var dAlgKids = children(cms, digestAlgs);
      var hasSha256 = dAlgKids.some(function (k) {
        var kk = children(cms, k);
        return kk[0] && kk[0].tag === 0x06 && equalBytes(contentOf(cms, kk[0]), oidContent(OIDS.sha256));
      });
      if (!hasSha256) throw new Error('签名摘要算法不是 SHA-256');
      var encap = sdParts[si++];
      if (!encap || encap.tag !== 0x30) throw new Error('签名封装内容结构异常');
      var encapKids = children(cms, encap);
      if (encapKids.length !== 1 || !equalBytes(contentOf(cms, encapKids[0]), oidContent(OIDS.data))) {
        throw new Error('仅支持分离签名（detached SignedData）');
      }
      var certsTlv = null;
      if (sdParts[si] && sdParts[si].tag === 0xA0) certsTlv = sdParts[si++];
      if (sdParts[si] && sdParts[si].tag === 0xA1) si++; // CRLs
      var signerInfos = sdParts[si];
      if (!signerInfos || signerInfos.tag !== 0x31) throw new Error('签名者信息缺失');
      if (!certsTlv) throw new Error('签名未内嵌证书');
      var certList = [];
      var certPos = certsTlv.contentStart;
      while (certPos < certsTlv.end) {
        var certEntry = parseTlv(cms, certPos, certsTlv.end);
        if (certEntry.tag === 0x30) {
          try { certList.push(parseCertificate(cms.subarray(certEntry.start, certEntry.end))); } catch (e) {}
        }
        certPos = certEntry.end;
      }
      if (!certList.length) throw new Error('签名未内嵌可用证书');

      var signerList = children(cms, signerInfos);
      if (!signerList.length) throw new Error('签名者信息为空');
      var signerInfo = signerList[0];
      var siParts = children(cms, signerInfo);
      var idx = 0;
      idx++; // version
      var sid = siParts[idx++];
      if (!sid || sid.tag !== 0x30) throw new Error('签名者标识异常');
      var sidKids = children(cms, sid);
      if (sidKids.length < 2) throw new Error('签名者标识不完整');
      var sidIssuer = rawOf(cms, sidKids[0]);
      var sidSerial = stripLeadingZeros(contentOf(cms, sidKids[1]));
      var cert = null;
      for (var certIdx = 0; certIdx < certList.length; certIdx++) {
        if (equalBytes(sidIssuer, certList[certIdx].issuerDer) && equalBytes(sidSerial, certList[certIdx].serialValue)) {
          cert = certList[certIdx];
          break;
        }
      }
      if (!cert) throw new Error('未找到与签名者标识匹配的内嵌证书');
      var signerDigestAlg = siParts[idx++];
      if (signerDigestAlg) {
        var sdaKids = children(cms, signerDigestAlg);
        if (!sdaKids[0] || !equalBytes(contentOf(cms, sdaKids[0]), oidContent(OIDS.sha256))) throw new Error('签名者摘要算法不是 SHA-256');
      }
      var signedAttrsTlv = null;
      if (siParts[idx] && siParts[idx].tag === 0xA0) signedAttrsTlv = siParts[idx++];
      if (!signedAttrsTlv) throw new Error('签名缺少 signedAttrs，无法验证');
      var sigAlgTlv = siParts[idx++];
      if (sigAlgTlv) {
        var saKids = children(cms, sigAlgTlv);
        var saOid = saKids[0] ? contentOf(cms, saKids[0]) : null;
        if (!saOid || (!equalBytes(saOid, oidContent(OIDS.sha256WithRSA)) && !equalBytes(saOid, oidContent(OIDS.rsaEncryption)))) {
          throw new Error('不支持的签名算法');
        }
      }
      var sigTlv = siParts[idx++];
      if (!sigTlv || sigTlv.tag !== 0x04) throw new Error('签名字节缺失');
      var signature = contentOf(cms, sigTlv).slice();

      var attrs = parseSignedAttrs(cms, signedAttrsTlv);
      if (!attrs.messageDigest) throw new Error('签名缺少消息摘要属性');
      if (attrs.contentType && attrs.contentType !== OIDS.data) throw new Error('签名内容类型异常');
      // 用证书公钥先验证 signedAttrs 的签名，再看摘要是否匹配文档
      var publicKey;
      try {
        publicKey = await subtle.importKey('spki', cert.spkiDer, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
      } catch (e) {
        throw new Error('内嵌证书公钥无法解析');
      }
      var attrsSet = attrs.raw.slice();
      if (attrsSet[0] !== 0xA0) throw new Error('signedAttrs 标签异常');
      attrsSet[0] = 0x31;
      var sigOk = false;
      try {
        sigOk = await subtle.verify({ name: 'RSASSA-PKCS1-v1_5' }, publicKey, signature, attrsSet);
      } catch (e) { sigOk = false; }
      if (!sigOk) throw new Error('数字签名校验失败，签名数据或文件可能已被修改');
      if (!equalBytes(attrs.messageDigest, docHash)) {
        throw new Error('文档内容与签名摘要不匹配，文件在签发后被修改');
      }

      var certFingerprint = bytesToHex(new Uint8Array(await subtle.digest('SHA-256', cert.der)));
      var summary = null;
      var sm = bin.match(/\/AuditSummary\s*<([0-9a-fA-F\s]+)>/);
      if (sm) {
        try {
          var raw = hexToBytes(sm[1]);
          if (raw.length >= 2 && raw[0] === 0xfe && raw[1] === 0xff) raw = raw.subarray(2);
          summary = JSON.parse(new TextDecoder('utf-16be').decode(raw));
        } catch (e) { summary = null; }
      }
      var selfIssued = equalBytes(cert.issuerDer, cert.subjectDer);
      var issuerCert = null;
      if (!selfIssued) {
        for (var ic = 0; ic < certList.length; ic++) {
          var cand = certList[ic];
          if (cand !== cert && equalBytes(cand.subjectDer, cert.issuerDer)) { issuerCert = cand; break; }
        }
      }
      var chainVerified = false;
      if (issuerCert && cert.signature) {
        try {
          var issuerKey = await subtle.importKey('spki', issuerCert.spkiDer, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
          chainVerified = await subtle.verify({ name: 'RSASSA-PKCS1-v1_5' }, issuerKey, cert.signature, cert.tbsDer);
        } catch (e) { chainVerified = false; }
      }
      var issuerCertInfo = null;
      if (issuerCert && chainVerified) {
        var issuerFp = bytesToHex(new Uint8Array(await subtle.digest('SHA-256', issuerCert.der)));
        issuerCertInfo = {
          subject: issuerCert.subject,
          subjectText: subjectDisplay(issuerCert.subject),
          fingerprint: issuerFp,
          fingerprintGrouped: groupFingerprint(issuerFp),
          notBefore: issuerCert.notBefore,
          notAfter: issuerCert.notAfter,
          selfIssued: equalBytes(issuerCert.issuerDer, issuerCert.subjectDer)
        };
      }
      return {
        valid: true,
        fileSize: bytes.length,
        byteRange: br,
        signedBytes: br[1] + br[3],
        documentDigest: bytesToHex(docHash),
        certFingerprint: certFingerprint,
        certFingerprintGrouped: groupFingerprint(certFingerprint),
        serialHex: bytesToHex(cert.serialValue),
        subject: cert.subject,
        subjectText: subjectDisplay(cert.subject),
        issuer: cert.issuer,
        selfIssued: selfIssued,
        chainVerified: chainVerified,
        issuerCert: issuerCertInfo,
        notBefore: cert.notBefore,
        notAfter: cert.notAfter,
        signingTime: attrs.signingTime || (summary && summary.issuedAt ? new Date(summary.issuedAt) : null),
        signatureAlgorithm: 'RSA-2048 / SHA-256（PKCS#7 分离签名）',
        digestAlgorithm: 'SHA-256',
        summary: summary
      };
    } catch (err) {
      return { valid: false, reason: (err && err.message) || String(err) };
    }
  }

  global.AssetPdfSign = {
    getSigningInfo: getSigningInfo,
    getSigningRootCert: getSigningRootCert,
    requestSignature: requestSignature,
    preparePdf: preparePdf,
    digestPreparedPdf: digestPreparedPdf,
    embedSignature: embedSignature,
    verifyPdf: verifyPdf,
    groupFingerprint: groupFingerprint,
    subjectDisplay: subjectDisplay,
    bytesToHex: bytesToHex,
    bytesToBase64: bytesToBase64
  };
})(typeof window !== 'undefined' ? window : globalThis);
