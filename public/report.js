/* 资产盘点助手 · 核对完成证明（Canvas 排版 → JPEG 页 → PDF） */
(function (global) {
  'use strict';

  var W = 1240, H = 1754;
  var C = {
    ink: '#15251f', ink2: '#42564d', muted: '#7a8a83',
    primary: '#0e7a5f', primaryDark: '#0a5d48', primarySoft: '#e7f5ef',
    gold: '#a8843c', goldSoft: '#f7f1e4',
    line: '#dbe5df', lineSoft: '#e9efe9', paper: '#fffefb', white: '#ffffff',
    amber: '#a96409', amberSoft: '#fff4df', red: '#b23a2c', redSoft: '#fdece8',
    green: '#0c7a5d', greenSoft: '#e6f6ef'
  };
  var FONT = '"Microsoft YaHei", "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Source Han Sans SC", "WenQuanYi Micro Hei", sans-serif';
  var MONO = '"Cascadia Mono", "Consolas", "SFMono-Regular", "Menlo", monospace';

  function font(size, weight, mono) { return (weight || 500) + ' ' + size + 'px ' + (mono ? MONO : FONT); }
  function fmt(n) { return Number(n || 0).toLocaleString('zh-CN'); }
  function roundRect(ctx, x, y, w, h, r) {
    var rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }
  function fitText(ctx, text, maxWidth) {
    var s = String(text == null ? '' : text);
    if (ctx.measureText(s).width <= maxWidth) return s;
    var ell = '…';
    while (s.length > 1 && ctx.measureText(s + ell).width > maxWidth) s = s.slice(0, -1);
    return s + ell;
  }
  function text(ctx, str, x, y, opts) {
    opts = opts || {};
    ctx.save();
    ctx.font = font(opts.size || 22, opts.weight || 500, opts.mono);
    ctx.fillStyle = opts.color || C.ink;
    ctx.textAlign = opts.align || 'left';
    ctx.textBaseline = opts.baseline || 'alphabetic';
    if (opts.maxWidth) {
      ctx.fillText(fitText(ctx, str, opts.maxWidth), x, y);
    } else {
      ctx.fillText(String(str == null ? '' : str), x, y);
    }
    ctx.restore();
  }
  function line(ctx, x1, y1, x2, y2, color, width) {
    ctx.save();
    ctx.strokeStyle = color || C.line;
    ctx.lineWidth = width || 1;
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    ctx.restore();
  }
  function spacedText(ctx, str, x, y, spacing, opts) {
    opts = opts || {};
    ctx.save();
    ctx.font = font(opts.size || 18, opts.weight || 600, opts.mono);
    ctx.fillStyle = opts.color || C.gold;
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    var total = 0, chars = String(str).split('');
    chars.forEach(function (ch) { total += ctx.measureText(ch).width + spacing; });
    total -= spacing;
    var cx = opts.align === 'center' ? x - total / 2 : (opts.align === 'right' ? x - total : x);
    chars.forEach(function (ch) { ctx.fillText(ch, cx, y); cx += ctx.measureText(ch).width + spacing; });
    ctx.restore();
  }
  function brandMark(ctx, x, y, size) {
    ctx.save();
    ctx.fillStyle = C.primary;
    roundRect(ctx, x, y, size, size, size * 0.28); ctx.fill();
    ctx.fillStyle = '#ffffff';
    var unit = size / 32;
    [[7, 8, 3, 16], [12, 8, 2, 16], [16, 8, 4, 16], [22, 8, 2, 16], [25, 8, 3, 16]].forEach(function (b) {
      roundRect(ctx, x + b[0] * unit, y + b[1] * unit, b[2] * unit, b[3] * unit, 1.2 * unit); ctx.fill();
    });
    ctx.restore();
  }
  function pageFrame(ctx) {
    ctx.fillStyle = C.paper; ctx.fillRect(0, 0, W, H);
    ctx.save();
    ctx.strokeStyle = '#d6c9ae'; ctx.lineWidth = 3;
    roundRect(ctx, 42, 42, W - 84, H - 84, 14); ctx.stroke();
    ctx.strokeStyle = '#ece2cd'; ctx.lineWidth = 1.2;
    roundRect(ctx, 52, 52, W - 104, H - 104, 10); ctx.stroke();
    ctx.restore();
  }
  function topBar(ctx, payload, rightText) {
    brandMark(ctx, 96, 78, 38);
    text(ctx, '资产盘点助手', 146, 95, { size: 21, weight: 760, color: C.ink });
    text(ctx, '在线电子签发', 146, 117, { size: 14, weight: 600, color: C.muted });
    text(ctx, rightText, W - 96, 98, { size: 16, weight: 600, color: C.muted, mono: true, align: 'right', maxWidth: 520 });
    line(ctx, 96, 136, W - 96, 136, C.line, 1.2);
  }
  function bottomFooter(ctx, payload, pageNo, totalPages) {
    line(ctx, 96, 1636, W - 96, 1636, C.line, 1.2);
    text(ctx, '本证明由资产盘点助手在线签发服务数字签名（PKCS#7 分离签名，RSA-2048 / SHA-256）；正文、统计及元数据被修改后验签将失败。', 96, 1668, { size: 15, color: C.muted, maxWidth: W - 192 });
    text(ctx, '证书由' + (payload.issuer || '签发机构') + '电子签章根证书签发（自建 CA）；请在官方验证入口核对指纹，Acrobat 信任根证书后显示有效。', 96, 1693, { size: 15, color: C.muted, maxWidth: W - 192 });
    text(ctx, payload.docId || '', 96, 1608, { size: 14, weight: 600, color: C.muted, mono: true });
    text(ctx, '第 ' + pageNo + ' / ' + totalPages + ' 页', W - 96, 1608, { size: 14, weight: 600, color: C.muted, mono: true, align: 'right' });
  }
  function sectionTitle(ctx, zh, en, x, y) {
    ctx.save();
    ctx.fillStyle = C.primary; roundRect(ctx, x, y - 19, 7, 24, 3); ctx.fill();
    ctx.restore();
    text(ctx, zh, x + 18, y, { size: 24, weight: 780, color: C.ink });
    if (en) spacedText(ctx, en, W - 96, y - 2, 1.6, { size: 13, weight: 600, color: C.gold, align: 'right' });
  }
  function labelValue(ctx, label, value, x, y, labelWidth, maxWidth, opts) {
    opts = opts || {};
    text(ctx, label, x, y, { size: 17, weight: 600, color: C.muted });
    text(ctx, value == null || value === '' ? '—' : value, x + labelWidth, y, {
      size: opts.size || 21, weight: opts.weight || 680, color: opts.color || C.ink, maxWidth: maxWidth, mono: opts.mono
    });
  }
  function drawStar(ctx, cx, cy, spikes, outer, inner) {
    ctx.save();
    ctx.beginPath();
    for (var i = 0; i < spikes * 2; i++) {
      var r = i % 2 === 0 ? outer : inner;
      var ang = -Math.PI / 2 + i * Math.PI / spikes;
      var px = cx + Math.cos(ang) * r, py = cy + Math.sin(ang) * r;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath(); ctx.fill(); ctx.restore();
  }
  function drawArcText(ctx, str, radius, centerAngle, sweep, size, weight) {
    var chars = Array.from(String(str));
    if (!chars.length) return;
    var step = sweep / Math.max(1, chars.length - 1);
    var start = centerAngle - sweep / 2;
    ctx.save();
    ctx.font = font(size, weight || 700);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    chars.forEach(function (ch, i) {
      var angle = start + step * i;
      ctx.save();
      ctx.translate(Math.cos(angle) * radius, Math.sin(angle) * radius);
      ctx.rotate(angle + Math.PI / 2);
      ctx.fillText(ch, 0, 0);
      ctx.restore();
    });
    ctx.restore();
  }
  function fitCenteredText(ctx, str, y, maxW, size, weight, mono) {
    var s = size;
    ctx.save();
    ctx.font = font(s, weight, mono);
    while (ctx.measureText(str).width > maxW && s > 9) { s -= 1; ctx.font = font(s, weight, mono); }
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(str, 0, y);
    ctx.restore();
  }
  function drawSeal(ctx, cx, cy, r, info, payload) {
    ctx.save();
    ctx.translate(cx, cy); ctx.rotate(-0.08);
    ctx.globalAlpha = 0.86;
    var red = '#b6372a';
    ctx.strokeStyle = red; ctx.fillStyle = red;
    ctx.lineWidth = 5.5; ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.stroke();
    ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(0, 0, r - 10, 0, Math.PI * 2); ctx.stroke();
    var org = String((info && info.subject && info.subject.org) || payload.issuer || '在线签发服务');
    var chars = Array.from(org);
    var arcRadius = r - 24;
    var sweep = Math.min(2.55, Math.max(1.2, chars.length * 0.215));
    var orgSize = chars.length > 12 ? 13 : (chars.length <= 6 ? 18 : 15);
    drawArcText(ctx, org, arcRadius, -Math.PI / 2, sweep, orgSize, 760);
    drawStar(ctx, 0, -14, 5, r * 0.21, r * 0.085);
    var cn = String((info && info.subject && info.subject.cn) || payload.signingService || '电子签发专用章');
    var label = cn.indexOf('章') !== -1 ? cn : (cn === org ? '电子签发专用章' : (cn + '专用章'));
    fitCenteredText(ctx, label, r * 0.38, r * 1.36, 19, 760);
    fitCenteredText(ctx, 'ONLINE SIGNING', r * 0.60, r * 1.2, 11, 700, true);
    fitCenteredText(ctx, (payload.issuedAtText || '').slice(0, 10), r * 0.80, r * 1.02, 12, 600);
    ctx.restore();
  }
  function certFingerprint(info) {
    if (info && info.certFingerprintGrouped) return info.certFingerprintGrouped;
    var hex = String((info && info.certFingerprint) || '').toUpperCase();
    return (hex.match(/.{1,4}/g) || []).join(' ');
  }
  function wrapGroups(grouped, groupsPerLine) {
    var groups = String(grouped || '').split(/\s+/).filter(Boolean);
    var lines = [];
    for (var i = 0; i < groups.length; i += groupsPerLine) lines.push(groups.slice(i, i + groupsPerLine).join(' '));
    return lines;
  }

  function drawMainPage(ctx, payload, info, totalPages) {
    pageFrame(ctx);
    topBar(ctx, payload, '文档编号  ' + payload.docId);

    // 标题区
    spacedText(ctx, 'ASSET INVENTORY VERIFICATION CERTIFICATE', W / 2, 208, 3.2, { size: 16, weight: 600, color: C.gold, align: 'center' });
    text(ctx, '固定资产核对完成证明', W / 2, 292, { size: 68, weight: 820, color: C.ink, align: 'center' });
    // 标题下装饰线
    line(ctx, W / 2 - 150, 322, W / 2 + 150, 322, C.gold, 2);
    drawStar(ctx, W / 2, 322, 4, 9, 3.5);
    ctx.save(); ctx.fillStyle = C.gold; drawStar(ctx, W / 2, 322, 4, 8, 3.2); ctx.restore();
    text(ctx, '电子签发 · 防篡改 · 可在线验签', W / 2, 366, { size: 23, weight: 600, color: C.primary, align: 'center' });

    // 基本信息卡
    var bx = 96, by = 444, bw = W - 192, bh = 196;
    ctx.save(); ctx.fillStyle = 'rgba(255,255,255,.86)'; roundRect(ctx, bx, by, bw, bh, 20); ctx.fill();
    ctx.strokeStyle = C.line; ctx.lineWidth = 1.4; roundRect(ctx, bx, by, bw, bh, 20); ctx.stroke(); ctx.restore();
    var leftX = bx + 32, rightX = bx + 520, labelW = 108;
    var rowsY = [by + 42, by + 88, by + 134, by + 178];
    var ledger = payload.ledger || {};
    var result = payload.result || {};
    var anoms = payload.anomalies || {};
    var uncheckedCount = typeof anoms.uncheckedCount === 'number' ? anoms.uncheckedCount : (result.unmatchedRows || 0);
    var unknownCodeCount = anoms.codeCount || 0;
    var anomalyTotal = typeof anoms.totalCount === 'number' ? anoms.totalCount : (uncheckedCount + unknownCodeCount);
    var partial = uncheckedCount > 0;
    var pctText = result.completionPct != null ? result.completionPct : 100;
    text(ctx, partial
      ? '兹证明本证明所载台账的固定资产核对情况如下（未核对完成的资产按异常情况列示）：'
      : '兹证明本证明所载台账的固定资产已完成全部核对，核对结果与来源统计如下：',
      W / 2, 414, { size: 22, weight: 500, color: C.ink2, align: 'center' });
    labelValue(ctx, '台账名称', ledger.fileName, leftX, rowsY[0], labelW, 380);
    labelValue(ctx, '工作表', ledger.sheetName || '—', rightX, rowsY[0], 78, 300);
    labelValue(ctx, '导入时间', ledger.importedAtText, leftX, rowsY[1], labelW, 370, { mono: false, size: 19 });
    labelValue(ctx, '签发时间', payload.issuedAtText, rightX, rowsY[1], 78, 330, { size: 19 });
    var issuerDisplay = (payload.issuer || '') + (payload.signingService && payload.signingService !== payload.issuer ? ' / ' + payload.signingService : '');
    labelValue(ctx, '签发主体', issuerDisplay, leftX, rowsY[2], labelW, 470, { size: 19 });
    labelValue(ctx, '经办人', payload.operator || '—', rightX, rowsY[2], 78, 300, { size: 19 });
    labelValue(ctx, '文档编号', payload.docId, leftX, rowsY[3], labelW, 350, { size: 18, mono: true });
    labelValue(ctx, '核对状态', uncheckedCount > 0
      ? ('部分核对（' + pctText + '%）')
      : '全部已核对（100%）', rightX, rowsY[3], 78, 310, { size: 19, color: uncheckedCount > 0 ? C.amber : C.green });

    // 一、核对结果总览
    sectionTitle(ctx, '一、核对结果总览', 'VERIFICATION SUMMARY', 96, 706);
    var hasAnomaly = anomalyTotal > 0;
    var tiles = [
      { label: '台账总数', value: fmt(ledger.total), unit: '条资产', sub: '不重复编号 ' + fmt(ledger.uniqueCodes) + ' 个', color: C.ink, bg: C.white, accent: '#9fb4aa' },
      { label: '已核对', value: fmt(result.matchedRows), unit: '条', sub: '完成率 ' + pctText + '%', color: C.green, bg: C.greenSoft, accent: C.primary },
      { label: '未核对', value: fmt(result.unmatchedRows), unit: '条', sub: uncheckedCount > 0 ? '按异常情况列示' : '没有未核对资产', color: uncheckedCount > 0 ? C.amber : C.ink2, bg: C.white, accent: uncheckedCount > 0 ? '#dc9a3c' : '#9fb4aa' },
      { label: '异常情况', value: fmt(anomalyTotal), unit: '项', sub: '未核对 ' + fmt(uncheckedCount) + ' 条 · 未登记条码 ' + fmt(unknownCodeCount) + ' 种', color: hasAnomaly ? C.amber : C.ink2, bg: hasAnomaly ? C.amberSoft : C.white, accent: hasAnomaly ? '#dc9a3c' : '#9fb4aa' }
    ];
    var tw = (bw - 3 * 16) / 4, ty = 730, th = 152;
    tiles.forEach(function (t, i) {
      var tx = 96 + i * (tw + 16);
      ctx.save(); ctx.fillStyle = t.bg; roundRect(ctx, tx, ty, tw, th, 18); ctx.fill();
      ctx.strokeStyle = C.line; ctx.lineWidth = 1.3; roundRect(ctx, tx, ty, tw, th, 18); ctx.stroke();
      ctx.fillStyle = t.accent; roundRect(ctx, tx + 22, ty + 18, 28, 5, 2.5); ctx.fill(); ctx.restore();
      text(ctx, t.label, tx + 22, ty + 51, { size: 19, weight: 650, color: C.ink2 });
      text(ctx, t.value, tx + 22, ty + 108, { size: 52, weight: 820, color: t.color });
      var vw = ctx.measureText ? (function () { ctx.save(); ctx.font = font(52, 820); var w = ctx.measureText(t.value).width; ctx.restore(); return w; })() : 0;
      text(ctx, t.unit, tx + 22 + vw + 8, ty + 106, { size: 17, weight: 600, color: C.muted });
      text(ctx, t.sub, tx + 22, ty + 136, { size: 13.5, weight: 550, color: C.muted, maxWidth: tw - 36 });
    });

    // 二、核对方式与来源明细
    sectionTitle(ctx, '二、核对方式与来源明细', 'METHOD BREAKDOWN', 96, 938);
    var tx0 = 96, twt = bw, tableTop = 962;
    var src = payload.sources || {};
    var rows = [
      { label: '摄像头 / 拍照识别扫码', codes: src.scanCodes || 0, events: src.scanEvents || 0, note: '连扫 ' + fmt(src.cameraEvents || 0) + ' 次 · 拍照/相册 ' + fmt(src.photoEvents || 0) + ' 次' },
      { label: '手动输入编号', codes: src.manualCodes || 0, events: src.manualEvents || 0, note: '手动输入或粘贴编号后核对' },
      { label: '手工标记', codes: src.toggleCodes || 0, events: src.toggleEvents || 0, note: '无条码资产人工确认' }
    ];
    if ((src.legacyEvents || 0) > 0) {
      rows.push({ label: '旧版记录（未区分来源）', codes: src.legacyCodes || 0, events: src.legacyEvents || 0, note: '升级前产生的核对记录' });
    }
    rows.push({ label: '未登记条码（台账无此编号）', codes: unknownCodeCount, events: anoms.scanCount || 0, note: '扫到但台账中不存在的编号，不计入已核对', warn: true });
    var colX = [tx0 + 24, tx0 + 388, tx0 + 548, tx0 + 688];
    var headH = 42, rowH = 44;
    var tableH = headH + rows.length * rowH + 8;
    ctx.save(); ctx.fillStyle = 'rgba(255,255,255,.9)'; roundRect(ctx, tx0, tableTop, twt, tableH, 16); ctx.fill();
    ctx.strokeStyle = C.line; ctx.lineWidth = 1.3; roundRect(ctx, tx0, tableTop, twt, tableH, 16); ctx.stroke(); ctx.restore();
    ctx.save(); ctx.fillStyle = '#f2f7f4'; roundRect(ctx, tx0 + 1, tableTop + 1, twt - 2, headH, 15); ctx.fill(); ctx.restore();
    line(ctx, tx0, tableTop + headH, tx0 + twt, tableTop + headH, C.line, 1.2);
    var hy = tableTop + 28;
    text(ctx, '核对方式', colX[0], hy, { size: 16, weight: 700, color: C.ink2 });
    text(ctx, '涉及编号数', colX[1] + 50, hy, { size: 16, weight: 700, color: C.ink2, align: 'right' });
    text(ctx, '操作次数', colX[2] + 50, hy, { size: 16, weight: 700, color: C.ink2, align: 'right' });
    text(ctx, '说明', colX[3], hy, { size: 16, weight: 700, color: C.ink2 });
    rows.forEach(function (r, i) {
      var ry = tableTop + headH + i * rowH;
      if (i > 0) line(ctx, tx0 + 18, ry, tx0 + twt - 18, ry, C.lineSoft, 1);
      var base = ry + 29;
      var warn = r.warn && r.codes > 0;
      text(ctx, r.label, colX[0], base, { size: 18, weight: 650, color: warn ? C.amber : C.ink });
      text(ctx, fmt(r.codes), colX[1] + 50, base, { size: 20, weight: 760, color: warn ? C.amber : C.ink, align: 'right', mono: true });
      text(ctx, fmt(r.events), colX[2] + 50, base, { size: 20, weight: 760, color: warn ? C.amber : C.ink, align: 'right', mono: true });
      text(ctx, r.note, colX[3], base, { size: 16, weight: 500, color: C.muted, maxWidth: tx0 + twt - colX[3] - 22 });
    });
    var noteY = tableTop + tableH + 26;
    var dupText = (payload.duplicateEvents || 0) > 0
      ? '同一编号重复识别 ' + fmt(payload.duplicateEvents) + ' 次，只累计次数，不重复计入已核对。'
      : '核对过程中未发生重复识别。';
    var anomalyNote = (uncheckedCount > 0 || unknownCodeCount > 0)
      ? '未核对（未登记）资产 ' + fmt(uncheckedCount) + ' 条、未登记条码 ' + fmt(unknownCodeCount) + ' 种均属异常情况，不计入已核对，清单见附录。'
      : '未核对 0 条、未登记条码 0 种，无异常情况。';
    text(ctx, '注：' + dupText + anomalyNote, tx0 + 4, noteY, { size: 14.5, weight: 500, color: C.muted, maxWidth: bw - 8 });

    // 三、数字签名与验签（随明细表行数自适应，旧版记录多一行时压缩间距）
    var sigTop = tableTop + tableH + (rows.length > 4 ? 56 : 74);
    // 分隔装饰线
    line(ctx, 96, sigTop - 22, W - 96, sigTop - 22, C.line, 1.2);
    sectionTitle(ctx, '三、数字签名与在线验签', 'DIGITAL SIGNATURE', 96, sigTop + 8);

    var sx = 112, sy = sigTop + 56;
    text(ctx, '签名算法', sx, sy, { size: 16, weight: 600, color: C.muted });
    text(ctx, 'RSA-2048 / SHA-256 · PKCS#7 分离签名（adbe.pkcs7.detached）', sx + 108, sy, { size: 17, weight: 620, color: C.ink, maxWidth: 610 });
    sy += 34;
    text(ctx, '签发服务', sx, sy, { size: 16, weight: 600, color: C.muted });
    text(ctx, issuerDisplay, sx + 108, sy, { size: 17, weight: 650, color: C.ink });
    sy += 34;
    text(ctx, '证书指纹', sx, sy, { size: 16, weight: 600, color: C.muted });
    var fpLines = wrapGroups(certFingerprint(info), 8);
    fpLines.forEach(function (ln, i) {
      text(ctx, ln, sx + 108, sy + i * 25, { size: 15, weight: 600, color: C.ink2, mono: true });
    });
    sy += fpLines.length * 25 + 8;
    text(ctx, '验签方式', sx, sy, { size: 16, weight: 600, color: C.muted });
    text(ctx, '打开 https://asset.sparkmaker.online/ → 页脚「验证签发 PDF」上传本文件', sx + 108, sy, { size: 15, weight: 550, color: C.ink2, maxWidth: 620 });
    sy += 24;
    text(ctx, '验签只依赖文件内嵌证书公钥，可确认内容与签名一致、未被修改。', sx + 108, sy, { size: 15, weight: 500, color: C.muted, maxWidth: 620 });

    // 红色电子签发章
    drawSeal(ctx, 1004, sigTop + 116, 88, info, payload);

    // 声明条
    var decY = 1522;
    ctx.save(); ctx.fillStyle = '#f6faf7'; roundRect(ctx, 96, decY, bw, 68, 14); ctx.fill();
    ctx.strokeStyle = C.line; ctx.lineWidth = 1.2; roundRect(ctx, 96, decY, bw, 68, 14); ctx.stroke(); ctx.restore();
    text(ctx, '本证明签发后内容不可篡改。任何对正文、统计数字、图像、元数据或签名域的修改，都会导致验签失败。', 120, decY + 32, { size: 17, weight: 650, color: C.ink2, maxWidth: bw - 48 });
    text(ctx, '请保留原始 PDF 文件；需要核对真伪时，使用本工具「验证签发 PDF」并核对签发主体与证书指纹。', 120, decY + 56, { size: 15, weight: 500, color: C.muted, maxWidth: bw - 48 });

    bottomFooter(ctx, payload, 1, totalPages);
  }

  function drawUncheckedAppendixPage(ctx, payload, info, items, startNo, pageNo, totalPages, title) {
    pageFrame(ctx);
    topBar(ctx, payload, '文档编号  ' + payload.docId + '  ·  附录');
    spacedText(ctx, 'APPENDIX · UNCHECKED ASSETS', 96, 204, 2.4, { size: 14, weight: 600, color: C.gold });
    text(ctx, title || '附录：未核对（未登记）资产清单', 96, 262, { size: 42, weight: 800, color: C.ink, maxWidth: W - 192 });
    var anoms = payload.anomalies || {};
    text(ctx, '未核对（未登记）资产共 ' + fmt(anoms.uncheckedCount || items.length) + ' 条，按异常情况列示；以下列出 ' + fmt(items.length) + ' 条' +
      (anoms.uncheckedTruncated ? '（仅列前 200 条，完整清单请导出未核对清单）' : ''), 96, 302, { size: 17, weight: 500, color: C.ink2, maxWidth: W - 192 });

    var tx = 96, ty = 332, tw = W - 192;
    var cols = [
      { key: 'no', title: '序号', x: 24, align: 'left', width: 48 },
      { key: 'code', title: '资产编号', x: 82, align: 'left', width: 212 },
      { key: 'name', title: '资产名称', x: 306, align: 'left', width: 246 },
      { key: 'department', title: '使用人 / 部门', x: 568, align: 'left', width: 138 },
      { key: 'location', title: '存放地点 / 区域', x: 720, align: 'left', width: 190 },
      { key: 'rowNo', title: '原表行', x: 1024, align: 'right', width: 66 }
    ];
    var rowH = 42, headH = 44;
    var tableH = headH + items.length * rowH + 12;
    ctx.save(); ctx.fillStyle = 'rgba(255,255,255,.92)'; roundRect(ctx, tx, ty, tw, tableH, 16); ctx.fill();
    ctx.strokeStyle = C.line; ctx.lineWidth = 1.3; roundRect(ctx, tx, ty, tw, tableH, 16); ctx.stroke(); ctx.restore();
    ctx.save(); ctx.fillStyle = '#f2f7f4'; roundRect(ctx, tx + 1, ty + 1, tw - 2, headH, 15); ctx.fill(); ctx.restore();
    line(ctx, tx, ty + headH, tx + tw, ty + headH, C.line, 1.2);
    cols.forEach(function (c) {
      if (c.align === 'right') text(ctx, c.title, tx + c.x, ty + 29, { size: 15, weight: 700, color: C.ink2, align: 'right' });
      else text(ctx, c.title, tx + c.x, ty + 29, { size: 15, weight: 700, color: C.ink2 });
    });
    items.forEach(function (it, i) {
      var ry = ty + headH + i * rowH;
      if (i > 0) line(ctx, tx + 16, ry, tx + tw - 16, ry, C.lineSoft, 1);
      var base = ry + 28;
      if (i % 2 === 1) { ctx.save(); ctx.fillStyle = 'rgba(244,248,246,.6)'; ctx.fillRect(tx + 2, ry, tw - 4, rowH); ctx.restore(); }
      text(ctx, String(startNo + i), tx + cols[0].x, base, { size: 15, weight: 600, color: C.muted, mono: true });
      text(ctx, it.code, tx + cols[1].x, base, { size: 16, weight: 700, color: C.ink, mono: true, maxWidth: cols[1].width });
      text(ctx, it.name || '—', tx + cols[2].x, base, { size: 16, weight: 600, color: C.ink, maxWidth: cols[2].width });
      text(ctx, it.department || '—', tx + cols[3].x, base, { size: 15, weight: 500, color: C.ink2, maxWidth: cols[3].width });
      text(ctx, it.location || '—', tx + cols[4].x, base, { size: 15, weight: 500, color: C.ink2, maxWidth: cols[4].width });
      text(ctx, it.rowNo ? String(it.rowNo) : '—', tx + cols[5].x, base, { size: 14, weight: 600, color: C.muted, align: 'right', mono: true });
    });
    bottomFooter(ctx, payload, pageNo, totalPages);
  }

  function drawAppendixPage(ctx, payload, info, items, startNo, pageNo, totalPages, title) {
    pageFrame(ctx);
    topBar(ctx, payload, '文档编号  ' + payload.docId + '  ·  附录');
    spacedText(ctx, 'APPENDIX · UNREGISTERED BARCODES', 96, 204, 2.4, { size: 14, weight: 600, color: C.gold });
    text(ctx, title || '附录：未登记条码清单', 96, 262, { size: 42, weight: 800, color: C.ink, maxWidth: W - 192 });
    var anoms = payload.anomalies || {};
    text(ctx, '未登记条码共 ' + fmt(anoms.codeCount || 0) + ' 种，累计扫到 ' + fmt(anoms.scanCount || 0) + ' 次；以下列出 ' + fmt(items.length) + ' 种' + (anoms.truncated ? '（仅列前 200 种，完整清单请导出异常 CSV）' : ''), 96, 302, { size: 17, weight: 500, color: C.ink2, maxWidth: W - 192 });

    var tx = 96, ty = 332, tw = W - 192;
    var cols = [
      { key: 'no', title: '序号', x: 24, align: 'left', width: 48 },
      { key: 'code', title: '条码编号', x: 86, align: 'left', width: 260 },
      { key: 'count', title: '扫码次数', x: 470, align: 'right', width: 80 },
      { key: 'first', title: '首次扫码时间', x: 500, align: 'left', width: 172 },
      { key: 'last', title: '最近扫码时间', x: 692, align: 'left', width: 172 },
      { key: 'format', title: '条码类型', x: 890, align: 'left', width: 130 }
    ];
    var rowH = 42, headH = 44;
    var tableH = headH + items.length * rowH + 12;
    ctx.save(); ctx.fillStyle = 'rgba(255,255,255,.92)'; roundRect(ctx, tx, ty, tw, tableH, 16); ctx.fill();
    ctx.strokeStyle = C.line; ctx.lineWidth = 1.3; roundRect(ctx, tx, ty, tw, tableH, 16); ctx.stroke(); ctx.restore();
    ctx.save(); ctx.fillStyle = '#f2f7f4'; roundRect(ctx, tx + 1, ty + 1, tw - 2, headH, 15); ctx.fill(); ctx.restore();
    line(ctx, tx, ty + headH, tx + tw, ty + headH, C.line, 1.2);
    cols.forEach(function (c) {
      if (c.align === 'right') text(ctx, c.title, tx + c.x, ty + 29, { size: 15, weight: 700, color: C.ink2, align: 'right' });
      else text(ctx, c.title, tx + c.x, ty + 29, { size: 15, weight: 700, color: C.ink2 });
    });
    items.forEach(function (it, i) {
      var ry = ty + headH + i * rowH;
      if (i > 0) line(ctx, tx + 16, ry, tx + tw - 16, ry, C.lineSoft, 1);
      var base = ry + 28;
      if (i % 2 === 1) { ctx.save(); ctx.fillStyle = 'rgba(244,248,246,.6)'; ctx.fillRect(tx + 2, ry, tw - 4, rowH); ctx.restore(); }
      text(ctx, String(startNo + i), tx + cols[0].x, base, { size: 15, weight: 600, color: C.muted, mono: true });
      text(ctx, it.code, tx + cols[1].x, base, { size: 16, weight: 700, color: C.ink, mono: true, maxWidth: cols[1].width });
      text(ctx, fmt(it.count), tx + cols[2].x, base, { size: 17, weight: 750, color: C.amber, align: 'right', mono: true });
      text(ctx, it.firstAtText || '—', tx + cols[3].x, base, { size: 14, weight: 500, color: C.ink2, mono: true, maxWidth: cols[3].width });
      text(ctx, it.lastAtText || '—', tx + cols[4].x, base, { size: 14, weight: 500, color: C.ink2, mono: true, maxWidth: cols[4].width });
      text(ctx, it.format || '—', tx + cols[5].x, base, { size: 14, weight: 500, color: C.ink2, maxWidth: cols[5].width });
    });
    bottomFooter(ctx, payload, pageNo, totalPages);
  }

  function canvasToJpeg(canvas, quality) {
    return new Promise(function (resolve, reject) {
      canvas.toBlob(function (blob) {
        if (!blob) { reject(new Error('证明图像生成失败')); return; }
        blob.arrayBuffer().then(function (buf) { resolve(new Uint8Array(buf)); }).catch(reject);
      }, 'image/jpeg', quality || 0.9);
    });
  }

  async function renderPages(payload, info) {
    info = info || {};
    var anomalies = payload.anomalies || {};
    var unchecked = Array.isArray(anomalies.uncheckedList) ? anomalies.uncheckedList : [];
    var unknown = Array.isArray(anomalies.list) ? anomalies.list : [];
    var perPage = 26;
    var uncheckedPages = unchecked.length ? Math.ceil(unchecked.length / perPage) : 0;
    var unknownPages = unknown.length ? Math.ceil(unknown.length / perPage) : 0;
    var totalPages = 1 + uncheckedPages + unknownPages;
    var hasBoth = unchecked.length > 0 && unknown.length > 0;
    var uncheckedTitle = '附录' + (hasBoth ? ' A' : '') + '：未核对（未登记）资产清单';
    var unknownTitle = '附录' + (hasBoth ? ' B' : '') + '：未登记条码清单';
    var pages = [];
    var canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    var ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('当前浏览器不支持 Canvas 绘图，无法生成证明');
    drawMainPage(ctx, payload, info, totalPages);
    pages.push({ jpeg: await canvasToJpeg(canvas), width: W, height: H });
    var pageNo = 2;
    for (var u = 0; u < uncheckedPages; u++) {
      var uSlice = unchecked.slice(u * perPage, (u + 1) * perPage);
      canvas = document.createElement('canvas');
      canvas.width = W; canvas.height = H;
      ctx = canvas.getContext('2d');
      drawUncheckedAppendixPage(ctx, payload, info, uSlice, u * perPage + 1, pageNo++, totalPages, uncheckedTitle);
      pages.push({ jpeg: await canvasToJpeg(canvas), width: W, height: H });
    }
    for (var a = 0; a < unknownPages; a++) {
      var slice = unknown.slice(a * perPage, (a + 1) * perPage);
      canvas = document.createElement('canvas');
      canvas.width = W; canvas.height = H;
      ctx = canvas.getContext('2d');
      drawAppendixPage(ctx, payload, info, slice, a * perPage + 1, pageNo++, totalPages, unknownTitle);
      pages.push({ jpeg: await canvasToJpeg(canvas), width: W, height: H });
    }
    return pages;
  }

  global.AssetReport = {
    renderPages: renderPages,
    PAGE_WIDTH: W,
    PAGE_HEIGHT: H
  };
})(typeof window !== 'undefined' ? window : globalThis);
