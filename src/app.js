(function () {
  'use strict';

  var Core = window.AssetCore;
  var Tools = window.BarcodeTools;
  var XLSX = window.XLSX;

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  function formatCount(n) { return Number(n || 0).toLocaleString('zh-CN'); }
  function pad2(n) { return n < 10 ? '0' + n : '' + n; }

  var PAGE_SIZE = 60;
  var STORAGE_KEY = 'asset-check-assistant:state';
  var PREFS_KEY = 'asset-check-assistant:prefs';
  var DB_NAME = 'asset-check-assistant';
  var NATIVE_FORMATS = ['code_128', 'code_39', 'code_93', 'codabar', 'itf', 'ean_13', 'ean_8', 'upc_a', 'upc_e', 'qr_code'];
  var FORMAT_LABELS = {
    code_128: 'Code 128', code_39: 'Code 39', code_93: 'Code 93', codabar: 'Codabar', itf: 'ITF',
    ean_13: 'EAN-13', ean_8: 'EAN-8', upc_a: 'UPC-A', upc_e: 'UPC-E', qr_code: '二维码',
    Code128: 'Code 128', Code39: 'Code 39', Code39Std: 'Code 39', Code39Ext: 'Code 39', Code93: 'Code 93', Codabar: 'Codabar',
    ITF: 'ITF', EAN13: 'EAN-13', EAN8: 'EAN-8', UPCA: 'UPC-A', UPCE: 'UPC-E', QRCode: '二维码'
  };

  var ICONS = {
    idle: '<svg viewBox="0 0 24 24" fill="none"><path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M8 8.5v7M11 8.5v7M14 8.5v7M17 8.5v7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    match: '<svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="1.9"/><path d="m7.8 12.3 2.8 2.8 5.7-6" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    duplicate: '<svg viewBox="0 0 24 24" fill="none"><path d="M8 8.5A1.5 1.5 0 0 1 9.5 7h8A1.5 1.5 0 0 1 19 8.5v8a1.5 1.5 0 0 1-1.5 1.5h-8A1.5 1.5 0 0 1 8 16.5v-8Z" stroke="currentColor" stroke-width="1.8"/><path d="M5 15.5A1.5 1.5 0 0 1 5 12.5V6a1.5 1.5 0 0 1 1.5-1.5h7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M13.5 10.5v3.2l2 1.2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    unknown: '<svg viewBox="0 0 24 24" fill="none"><path d="M12 4 3.2 19.3h17.6L12 4Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M12 9.5v4.3M12 16.7v.2" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/></svg>',
    miss: '<svg viewBox="0 0 24 24" fill="none"><path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.7l1.1-2h5.4l1.1 2h1.7A2.5 2.5 0 0 1 20 8.5v8A2.5 2.5 0 0 1 17.5 19h-11A2.5 2.5 0 0 1 4 16.5v-8Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M9 9.5l6 6M15 9.5l-6 6" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>'
  };

  /* ================= 全局状态 ================= */
  var state = null;
  var db = null;
  var prefs = { sound: true, signOperator: '' };
  var ui = { search: '', filter: 'all', visibleCount: PAGE_SIZE, missMessage: '', lastPerf: '', exportHasUnknown: false };
  var importCtx = null;
  var confirmResolver = null;
  var openModals = [];
  var toastTimer = null;
  var saveTimer = null;
  var saveChain = Promise.resolve();
  var lastRenderedResultKey = '';
  var ledgerHeadHtml = '';
  var activePresetId = '';
  var signingInfo = null;
  var isIssuingPdf = false;

  /* ================= 本地存储 ================= */
  function openDB() {
    return new Promise(function (resolve, reject) {
      if (!('indexedDB' in window)) { reject(new Error('IndexedDB 不可用')); return; }
      var req;
      try { req = indexedDB.open(DB_NAME, 1); } catch (e) { reject(e); return; }
      req.onupgradeneeded = function () {
        var d = req.result;
        if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error('IndexedDB 打开失败')); };
      req.onblocked = function () { reject(new Error('IndexedDB 被阻塞')); };
    });
  }
  function idbGet(d, key) {
    return new Promise(function (resolve, reject) {
      var tx = d.transaction('kv', 'readonly');
      var r = tx.objectStore('kv').get(key);
      r.onsuccess = function () { resolve(r.result); };
      r.onerror = function () { reject(r.error); };
    });
  }
  function idbSet(d, key, value) {
    return new Promise(function (resolve, reject) {
      var tx = d.transaction('kv', 'readwrite');
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function () { reject(tx.error || new Error('保存失败')); };
      tx.onabort = function () { reject(tx.error || new Error('保存被中断')); };
      tx.objectStore('kv').put(value, key);
    });
  }
  function loadPrefs() {
    try {
      var raw = localStorage.getItem(PREFS_KEY);
      if (raw) {
        var p = JSON.parse(raw);
        if (typeof p.sound === 'boolean') prefs.sound = p.sound;
        if (typeof p.signOperator === 'string') prefs.signOperator = p.signOperator;
      }
    } catch (e) {}
    updateSoundButton();
  }
  function savePrefs() {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch (e) {}
  }
  function persistNow() {
    if (!state) return Promise.resolve();
    var payload;
    try { payload = JSON.stringify(state); } catch (e) { return Promise.resolve(); }
    saveChain = saveChain.catch(function () {}).then(function () {
      if (db) return idbSet(db, 'state', payload);
      try { localStorage.setItem(STORAGE_KEY, payload); } catch (e) { return Promise.reject(e); }
    }).catch(function (err) {
      console.warn('保存失败', err);
      toast('本地保存失败，请尽快导出结果');
    });
    return saveChain;
  }
  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () { saveTimer = null; persistNow(); }, 140);
  }

  /* ================= 通用 UI ================= */
  function toast(msg, duration) {
    var el = $('toast');
    el.textContent = msg;
    el.classList.add('is-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('is-show'); }, duration || 2600);
  }
  function openModal(id) {
    var layer = $(id);
    if (!layer) return;
    layer.hidden = false;
    if (openModals.indexOf(id) === -1) openModals.push(id);
    document.body.style.overflow = 'hidden';
  }
  function closeModal(id) {
    var layer = $(id);
    if (!layer) return;
    layer.hidden = true;
    var idx = openModals.indexOf(id);
    if (idx >= 0) openModals.splice(idx, 1);
    if (!openModals.length) document.body.style.overflow = '';
    if (id === 'importModal') importCtx = null;
  }
  function cancelConfirm() {
    var r = confirmResolver;
    confirmResolver = null;
    closeModal('confirmModal');
    if (r) r(false);
  }
  function showConfirm(opts) {
    return new Promise(function (resolve) {
      if (confirmResolver) { confirmResolver(false); confirmResolver = null; }
      confirmResolver = resolve;
      $('confirmTitle').textContent = opts.title || '请确认';
      $('confirmMessage').textContent = opts.message || '';
      var okBtn = $('btnConfirmOk');
      okBtn.textContent = opts.confirmText || '确认';
      okBtn.className = 'btn ' + (opts.danger ? 'btn-danger' : 'btn-primary');
      openModal('confirmModal');
      setTimeout(function () { $('btnConfirmCancel').focus(); }, 30);
    });
  }
  function bindModalEvents() {
    document.addEventListener('click', function (e) {
      var closeBtn = e.target.closest('[data-close]');
      if (closeBtn) {
        var id = closeBtn.getAttribute('data-close');
        if (id === 'confirmModal') cancelConfirm(); else closeModal(id);
        return;
      }
      if (e.target.classList && e.target.classList.contains('modal-layer')) {
        if (e.target.id === 'confirmModal') cancelConfirm(); else closeModal(e.target.id);
      }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && openModals.length) {
        var top = openModals[openModals.length - 1];
        if (top === 'confirmModal') cancelConfirm(); else closeModal(top);
      }
    });
    $('btnConfirmOk').addEventListener('click', function () {
      var r = confirmResolver;
      confirmResolver = null;
      closeModal('confirmModal');
      if (r) r(true);
    });
    $('btnConfirmCancel').addEventListener('click', cancelConfirm);
  }
  function shortWhen(ts) {
    if (!ts) return '';
    var d = new Date(ts), now = new Date();
    if (d.toDateString() === now.toDateString()) return Core.formatClock(ts);
    return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function sourceLabel(source) {
    if (source === 'camera') return '摄像头连扫';
    if (source === 'photo') return '拍照识别';
    if (source === 'manual') return '手动输入';
    if (source === 'manual-toggle') return '手工标记';
    return '扫码';
  }
  function formatLabel(fmt) { return FORMAT_LABELS[fmt] || fmt || ''; }
  function downloadBlob(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = filename; a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 8000);
  }

  /* ================= 声音与震动 ================= */
  var audioCtx = null;
  function warmAudio() {
    try {
      if (!audioCtx) {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (AC) audioCtx = new AC();
      }
      if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
    } catch (e) {}
  }
  function tone(freq, start, dur, gainValue) {
    if (!audioCtx) return;
    var t = audioCtx.currentTime + start;
    var osc = audioCtx.createOscillator();
    var gain = audioCtx.createGain();
    osc.type = 'sine'; osc.frequency.setValueAtTime(freq, t);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(gainValue || 0.06, t + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(gain); gain.connect(audioCtx.destination);
    osc.start(t); osc.stop(t + dur + 0.03);
  }
  function beep(kind) {
    if (!prefs.sound) return;
    try {
      warmAudio();
      if (!audioCtx || audioCtx.state !== 'running') return;
      if (kind === 'success') { tone(880, 0, 0.085, 0.065); tone(1318, 0.085, 0.13, 0.06); }
      else if (kind === 'duplicate') { tone(660, 0, 0.09, 0.055); tone(660, 0.14, 0.09, 0.045); }
      else { tone(320, 0, 0.12, 0.06); tone(240, 0.16, 0.19, 0.055); }
    } catch (e) {}
  }
  function vibrate(pattern) {
    try { if (navigator.vibrate) navigator.vibrate(pattern); } catch (e) {}
  }
  function flash(type) {
    var el = $('scanFlash');
    el.classList.remove('flash-success', 'flash-warn', 'flash-error');
    void el.offsetWidth;
    el.classList.add('flash-' + type);
    setTimeout(function () { el.classList.remove('flash-' + type); }, 520);
  }
  function playFeedback(result) {
    if (!result) return;
    if (result.kind === 'match') { flash('success'); beep('success'); vibrate(35); }
    else if (result.kind === 'duplicate') { flash('warn'); beep('duplicate'); vibrate([25, 35, 25]); }
    else { flash('error'); beep('error'); vibrate([70, 45, 70]); }
  }
  function playMissFeedback() { flash('error'); beep('error'); vibrate([70, 45, 70]); }

  /* ================= 渲染：统计、结果、列表 ================= */
  function setText(id, text) { var el = $(id); if (el) el.textContent = text; }
  function renderStats() {
    if (!state || !state.ledger) return;
    var s = Core.getStats(state);
    setText('statTotal', formatCount(s.total));
    setText('statTotalSub', s.duplicateRowCount > 0 ? '去重后 ' + formatCount(s.uniqueCodes) + ' 个编号' : formatCount(s.total) + ' 条资产记录');
    setText('statMatched', formatCount(s.matchedRows));
    var pct = s.total ? (s.matchedRows === s.total ? 100 : Math.floor(s.progress * 1000) / 10) : 0;
    setText('statMatchedSub', '完成率 ' + pct + '%');
    setText('statUnmatched', formatCount(s.unmatchedRows));
    setText('statUnknown', formatCount(s.unknownCodes));
    setText('statUnknownSub', s.unknownCodes > 0 ? '已扫 ' + formatCount(s.unknownScans) + ' 次 · 点击查看' : '台账中未找到的编号');
    $('statUnknownBtn').classList.toggle('has-unknown', s.unknownCodes > 0);
    $('progressFill').style.width = s.progress * 100 + '%';
    $('progressPct').textContent = pct + '%';
    $('progressTrack').setAttribute('aria-valuenow', String(pct));
    setText('chipAll', formatCount(s.total));
    setText('chipUnchecked', formatCount(s.unmatchedRows));
    setText('chipChecked', formatCount(s.matchedRows));
    setText('listSummary', '共 ' + formatCount(s.total) + ' 条 · 已核对 ' + formatCount(s.matchedRows) + ' · 未核对 ' + formatCount(s.unmatchedRows));
  }

  function describeRow(row, mapping) {
    var headers = state.ledger.headers;
    var title = (mapping.name >= 0 && row.cells[mapping.name]) ? row.cells[mapping.name] : '';
    var fields = [];
    var keys = ['model', 'department', 'location'];
    for (var i = 0; i < keys.length; i++) {
      var idx = mapping[keys[i]];
      if (idx >= 0 && row.cells[idx]) fields.push({ label: headers[idx], value: row.cells[idx] });
    }
    if (!fields.length) {
      for (var c = 0; c < headers.length && fields.length < 3; c++) {
        if (c === mapping.code) continue;
        if (row.cells[c]) fields.push({ label: headers[c], value: row.cells[c] });
      }
    }
    return { title: title, fields: fields };
  }

  function renderResult(animate) {
    if (!state || !state.ledger) return;
    var result = state.lastResult || null;
    var stateName = 'idle';
    var kicker = '等待扫码';
    var codeText = '— — —';
    var title = '核对结果会实时显示在这里';
    var meta = '首次核对后，同一编号再次扫描会提示“重复扫描”，不会重复计数。';
    var timeText = '';
    var fields = [];

    if (ui.missMessage) {
      stateName = 'miss'; kicker = '未识别到条码'; codeText = '— — —'; title = ui.missMessage;
      meta = '请重新拍照，或点击“手动输入”录入标签上的编号。';
    } else if (result) {
      var rows = Core.rowsForCode(state, result.code);
      var row = rows[0] || null;
      var info = row ? describeRow(row, state.ledger.mapping) : { title: '', fields: [] };
      codeText = result.code;
      timeText = shortWhen(result.at);
      if (result.kind === 'match') {
        stateName = 'match';
        kicker = result.source === 'manual-toggle' ? '已手工标记核对' : '核对成功';
        title = info.title || '已在台账中找到该编号';
        meta = sourceLabel(result.source) + ' · ' + result.atText + ' · 第 1 次核对';
        if (rows.length > 1) meta += ' · 台账中有 ' + rows.length + ' 行同编号';
        fields = info.fields;
      } else if (result.kind === 'duplicate') {
        stateName = 'duplicate';
        kicker = '重复扫描 · 已核对过';
        title = info.title || '该资产已经核对过';
        meta = sourceLabel(result.source) + ' · 首次核对 ' + Core.formatDateTime(result.firstAt) + ' · 本次第 ' + result.count + ' 次扫到，不重复计数';
        if (rows.length > 1) meta += ' · 台账中有 ' + rows.length + ' 行同编号';
        fields = info.fields;
      } else if (result.kind === 'unknown') {
        stateName = 'unknown';
        kicker = '未匹配 · 已记入异常';
        title = '台账中没有这个编号';
        meta = sourceLabel(result.source) + ' · ' + result.atText + ' · 已记入异常清单' + (result.count > 1 ? '（累计 ' + result.count + ' 次）' : '');
        fields = [{ label: '处理建议', value: '核对标签是否贴错，或确认该资产是否漏登台账' }];
      }
    }

    var card = $('resultCard');
    card.dataset.state = stateName;
    $('resultIcon').innerHTML = ICONS[stateName] || ICONS.idle;
    setText('resultKicker', kicker);
    setText('resultCode', codeText);
    setText('resultTitle', title);
    setText('resultMeta', meta);
    $('resultTime').textContent = timeText;
    $('resultTime').title = result && result.at ? Core.formatDateTime(result.at) : '';
    var fieldWrap = $('resultFields');
    fieldWrap.replaceChildren();
    fieldWrap.hidden = fields.length === 0;
    fieldWrap.classList.toggle('single', fields.length === 1);
    for (var i = 0; i < fields.length; i++) {
      var wrap = document.createElement('div');
      wrap.className = 'result-field';
      var dt = document.createElement('dt'); dt.textContent = fields[i].label;
      var dd = document.createElement('dd'); dd.textContent = fields[i].value;
      wrap.appendChild(dt); wrap.appendChild(dd); fieldWrap.appendChild(wrap);
    }
    $('btnUndo').disabled = !(state.undoStack && state.undoStack.length);
    var stats = Core.getStats(state);
    $('btnUnknownView').hidden = stats.unknownCodes === 0;
    var key = stateName + '|' + codeText + '|' + (result ? result.at : '') + '|' + (result ? result.count : '') + '|' + title + '|' + ui.missMessage;
    if (animate !== false && key !== lastRenderedResultKey) {
      card.classList.remove('pulse'); void card.offsetWidth; card.classList.add('pulse');
    }
    lastRenderedResultKey = key;
  }

  function renderPerf() {
    var el = $('scanPerf');
    if (!ui.lastPerf) { el.hidden = true; el.textContent = ''; return; }
    el.hidden = false;
    el.textContent = ui.lastPerf;
  }

  function renderRecordResult(animate) {
    if (!state || state.ledger) return;
    var result = state.lastResult || null;
    var stateName = 'idle';
    var kicker = '等待扫码';
    var codeText = '— — —';
    var title = '记录结果会实时显示在这里';
    var meta = '同一编号再次扫描会累计次数，不会重复新增记录。';
    var timeText = '';
    var fields = [];

    if (ui.missMessage) {
      stateName = 'miss'; kicker = '未识别到条码'; codeText = '— — —'; title = ui.missMessage;
      meta = '请重新拍照，或点击“手动输入”录入标签上的编号。';
    } else if (result) {
      codeText = result.code;
      timeText = shortWhen(result.at);
      var src = sourceLabel(result.source);
      var fmt = formatLabel(result.format) || '未识别到类型';
      if (result.kind === 'match') {
        stateName = 'match';
        kicker = '记录成功';
        title = '已记入记录清单';
        meta = src + ' · ' + result.atText + ' · 第 1 次记录';
        fields = [{ label: '累计次数', value: '1 次' }, { label: '条码类型', value: fmt }];
      } else if (result.kind === 'duplicate') {
        stateName = 'duplicate';
        kicker = '重复扫描 · 已记录过';
        title = '该编号已记录过';
        meta = src + ' · 首次记录 ' + Core.formatDateTime(result.firstAt) + ' · 本次第 ' + result.count + ' 次扫到，累计次数已更新';
        fields = [{ label: '累计次数', value: result.count + ' 次' }, { label: '条码类型', value: fmt }];
      }
    }

    var card = $('resultCard');
    card.dataset.state = stateName;
    $('resultIcon').innerHTML = ICONS[stateName] || ICONS.idle;
    setText('resultKicker', kicker);
    setText('resultCode', codeText);
    setText('resultTitle', title);
    setText('resultMeta', meta);
    $('resultTime').textContent = timeText;
    $('resultTime').title = result && result.at ? Core.formatDateTime(result.at) : '';
    var fieldWrap = $('resultFields');
    fieldWrap.replaceChildren();
    fieldWrap.hidden = fields.length === 0;
    fieldWrap.classList.toggle('single', fields.length === 1);
    for (var i = 0; i < fields.length; i++) {
      var wrap = document.createElement('div');
      wrap.className = 'result-field';
      var dt = document.createElement('dt'); dt.textContent = fields[i].label;
      var dd = document.createElement('dd'); dd.textContent = fields[i].value;
      wrap.appendChild(dt); wrap.appendChild(dd); fieldWrap.appendChild(wrap);
    }
    $('btnUndo').disabled = !(state.undoStack && state.undoStack.length);
    $('btnUnknownView').hidden = true;
    var key = stateName + '|' + codeText + '|' + (result ? result.at : '') + '|' + (result ? result.count : '') + '|' + title + '|' + ui.missMessage;
    if (animate !== false && key !== lastRenderedResultKey) {
      card.classList.remove('pulse'); void card.offsetWidth; card.classList.add('pulse');
    }
    lastRenderedResultKey = key;
  }

  function renderList() {
    if (!state || !state.ledger) return;
    var chips = $('filterChips').querySelectorAll('[data-filter]');
    chips.forEach(function (btn) {
      var active = btn.getAttribute('data-filter') === ui.filter;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    var filtered = Core.filterRows(state, ui.search, ui.filter);
    var shown = Math.min(filtered.length, ui.visibleCount);
    var listEl = $('ledgerList');
    var keepScroll = listEl.scrollTop;
    var rowsHtml = '';
    var mapping = state.ledger.mapping;
    for (var k = 0; k < shown; k++) {
      var row = state.ledger.rows[filtered[k]];
      var scan = state.scans[row.code];
      var checked = !!scan;
      var nameMain = mapping.name >= 0 ? row.cells[mapping.name] : '';
      var nameSub = mapping.model >= 0 ? row.cells[mapping.model] : '';
      var locMain = mapping.location >= 0 ? row.cells[mapping.location] : '';
      var locSub = mapping.department >= 0 ? row.cells[mapping.department] : '';
      if (!nameMain && !nameSub) {
        // 没映射名称/型号时，用其余列补位，避免列表空荡
        var alt = [];
        for (var c = 0; c < state.ledger.headers.length && alt.length < 2; c++) {
          if (c === mapping.code || c === mapping.name || c === mapping.model || c === mapping.location || c === mapping.department) continue;
          if (row.cells[c]) alt.push(row.cells[c]);
        }
        nameMain = alt[0] || '';
        nameSub = alt[1] || '';
      }
      if (!locMain && !locSub) {
        locMain = locSub || '';
      }
      var timeTitle = scan ? Core.formatDateTime(scan.lastAt) : '';
      rowsHtml += '<div class="ledger-row ' + (checked ? 'checked' : '') + '" data-row="' + row.rowNo + '">' +
        '<div class="cell-code"><span class="status-dot"></span><span class="code-text">' + esc(row.code) + '</span></div>' +
        '<div class="cell-name"><div class="name-main">' + esc(nameMain || '（未命名）') + '</div>' + (nameSub ? '<div class="name-sub" title="' + esc(nameSub) + '">' + esc(nameSub) + '</div>' : '') + '</div>' +
        '<div class="cell-loc"><div class="loc-main" title="' + esc(locMain) + '">' + esc(locMain || '—') + '</div>' + (locSub ? '<div class="loc-sub" title="' + esc(locSub) + '">' + esc(locSub) + '</div>' : '') + '</div>' +
        '<div class="cell-meta"><span class="count-badge" title="扫码次数">' + (scan ? scan.count : '0') + '<small>次</small></span><span class="time-text" title="' + esc(timeTitle) + '">' + (scan ? esc(shortWhen(scan.lastAt)) : '尚未核对') + '</span></div>' +
        '<div class="cell-action"><button type="button" class="row-btn ' + (checked ? 'row-undo' : '') + '" data-toggle-code="' + esc(row.code) + '" title="' + (checked ? '撤销这一条的核对状态' : '没有条码时手工标记为已核对') + '">' + (checked ? '撤销' : '标记') + '</button></div>' +
        '</div>';
    }
    listEl.innerHTML = rowsHtml;
    listEl.scrollTop = keepScroll;
    var empty = filtered.length === 0;
    $('listEmpty').hidden = !empty;
    if (empty) {
      var t = '还没有资产记录', s = '导入台账后会显示在这里';
      if (ui.search) { t = '没有找到“' + ui.search + '”'; s = '换个关键词试试，或清空搜索'; }
      else if (ui.filter === 'checked') { t = '还没有已核对记录'; s = '扫描条码或点击右侧“标记”后会出现在这里'; }
      else if (ui.filter === 'unchecked') { t = '全部核对完成'; s = '当前台账中没有未核对的资产'; }
      setText('listEmptyTitle', t); setText('listEmptyText', s);
    }
    $('listPageInfo').textContent = filtered.length ? ('显示 ' + formatCount(shown) + ' / 共 ' + formatCount(filtered.length) + ' 条') : '';
    var more = $('btnMore');
    more.hidden = filtered.length <= shown;
    more.textContent = '加载更多（还剩 ' + formatCount(Math.max(0, filtered.length - shown)) + ' 条）';
  }

  function renderRecordList() {
    if (!state || state.ledger) return;
    var stats = Core.getRecordStats(state);
    setText('listSummary', '已记录 ' + formatCount(stats.records) + ' 个编号 · 共 ' + formatCount(stats.scanTotal) + ' 次扫描');
    var filtered = Core.filterRecords(state, ui.search);
    var shown = Math.min(filtered.length, ui.visibleCount);
    var listEl = $('ledgerList');
    var keepScroll = listEl.scrollTop;
    var rowsHtml = '';
    for (var k = 0; k < shown; k++) {
      var rec = filtered[k];
      var fmt = formatLabel(rec.format) || '—';
      var src = rec.source ? sourceLabel(rec.source) : '—';
      rowsHtml += '<div class="ledger-row checked" data-code="' + esc(rec.code) + '">' +
        '<div class="cell-code"><span class="status-dot"></span><span class="code-text">' + esc(rec.code) + '</span></div>' +
        '<div class="cell-name"><div class="name-main">' + esc(fmt) + '</div><div class="name-sub">' + esc(src) + '</div></div>' +
        '<div class="cell-loc"><div class="loc-main" title="' + esc(rec.firstAtText) + '">' + esc(shortWhen(rec.firstAt)) + '</div><div class="loc-sub">首次记录</div></div>' +
        '<div class="cell-meta"><span class="count-badge" title="扫码次数">' + rec.count + '<small>次</small></span><span class="time-text" title="' + esc(rec.lastAtText) + '">' + esc(shortWhen(rec.lastAt)) + '</span></div>' +
        '<div class="cell-action"><button type="button" class="row-btn row-undo" data-delete-code="' + esc(rec.code) + '" title="删除这条记录">删除</button></div>' +
        '</div>';
    }
    listEl.innerHTML = rowsHtml;
    listEl.scrollTop = keepScroll;
    var empty = filtered.length === 0;
    $('listEmpty').hidden = !empty;
    if (empty) {
      var t = '还没有扫码记录', s = '直接用上方扫码、拍照或手动输入，编号会自动记录在这里';
      if (ui.search) { t = '没有找到“' + ui.search + '”'; s = '换个关键词试试，或清空搜索'; }
      setText('listEmptyTitle', t); setText('listEmptyText', s);
    }
    $('listPageInfo').textContent = filtered.length ? ('显示 ' + formatCount(shown) + ' / 共 ' + formatCount(filtered.length) + ' 个编号') : '';
    var more = $('btnMore');
    more.hidden = filtered.length <= shown;
    more.textContent = '加载更多（还剩 ' + formatCount(Math.max(0, filtered.length - shown)) + ' 个）';
  }

  function renderCurrentList() {
    if (state && !state.ledger) renderRecordList(); else renderList();
  }

  function renderAllDynamic() {
    renderWorkspace();
    if (state && !state.ledger) {
      renderRecordResult();
      renderRecordList();
    } else {
      renderStats();
      renderResult();
      renderList();
    }
  }

  function renderWorkspace() {
    var hasLedger = !!(state && state.ledger);
    var recordMode = !hasLedger;
    var recStats = recordMode ? Core.getRecordStats(state) : null;
    $('emptyState').hidden = !recordMode;
    $('statsPanel').hidden = recordMode;
    $('workspace').hidden = false;
    $('btnExport').disabled = recordMode ? !recStats.records : !hasLedger;
    $('btnExport').title = recordMode ? (recStats.records ? '导出扫码记录' : '记录或导入台账后可导出') : '导出核对结果';
    $('scannerTitle').textContent = recordMode ? '扫码记录' : '扫码核对';
    $('listTitle').textContent = recordMode ? '记录清单' : '台账明细';
    $('btnReset').textContent = recordMode ? '清空全部记录' : '清空核对记录';
    $('filterChips').hidden = recordMode;
    $('searchInput').placeholder = recordMode ? '搜索资产编号 / 条码类型' : '搜索编号 / 名称 / 地点 / 型号';
    $('manualHelp').textContent = recordMode
      ? '输入后会自动去掉空格并忽略大小写；同一编号重复输入只累计次数，不重复新增。'
      : '输入后会自动去掉空格并忽略大小写；不在台账中的编号会进入异常清单。';
    $('btnManualSubmit').textContent = recordMode ? '立即记录' : '立即核对';
    var head = $('ledgerHead');
    if (recordMode) {
      if (head.dataset.mode !== 'record') {
        head.innerHTML = '<span>资产编号</span><span>条码类型 / 来源</span><span>首次记录</span><span>扫码 / 最近记录</span><span>操作</span>';
        head.dataset.mode = 'record';
      }
      setText('recordBannerMeta', '已记录 ' + formatCount(recStats.records) + ' 个编号 · 共 ' + formatCount(recStats.scanTotal) + ' 次扫描');
      var recordMeta = '记录模式 · 未导入台账，识别到的编号会直接记录';
      var rMetaEl = $('ledgerMeta');
      rMetaEl.textContent = recordMeta; rMetaEl.title = recordMeta;
      return;
    }
    if (head.dataset.mode === 'record') {
      head.innerHTML = ledgerHeadHtml;
      delete head.dataset.mode;
    }
    var ledger = state.ledger;
    var meta = (ledger.fileName || '未命名台账') + ' · ' + formatCount(ledger.rows.length) + ' 条' + (ledger.isDemo ? ' · 示例数据' : '');
    var metaEl = $('ledgerMeta');
    metaEl.textContent = meta; metaEl.title = meta + (ledger.sheetName ? ' · 工作表：' + ledger.sheetName : '');
  }

  function renderAll() {
    renderWorkspace();
    if (!state || !state.ledger) {
      renderRecordResult(false);
      renderRecordList();
    } else {
      renderStats();
      renderResult();
      renderList();
    }
    renderPerf();
    updateCameraUi();
    updateSoundButton();
  }

  /* ================= 扫码记录 ================= */
  function handleScanText(raw, format, source, opts) {
    opts = opts || {};
    var norm = Core.normalizeCode(raw);
    if (!norm) { toast('没有识别到有效编号'); return { ok: false }; }
    ui.missMessage = '';
    var res = Core.recordScan(state, norm, { format: format || '', source: source || 'camera', now: opts.now || Date.now() });
    if (!res.ok) { toast(res.message || '无法记录'); return res; }
    scheduleSave();
    renderAllDynamic();
    if (opts.perfText) { ui.lastPerf = opts.perfText; renderPerf(); }
    if (opts.silent !== true) playFeedback(res.result);
    return res;
  }

  function undoLastAction() {
    if (!state) return;
    var res = Core.undoLast(state);
    if (!res.ok) { toast('没有可撤销的记录'); return; }
    ui.missMessage = '';
    scheduleSave();
    renderAllDynamic();
    toast('已撤销上一笔：' + res.code);
  }

  function deleteRecord(code) {
    if (!state || state.ledger) return;
    var res = Core.removeRecord(state, code);
    if (!res.ok) { toast(res.message || '删除失败'); return; }
    ui.missMessage = '';
    scheduleSave();
    renderAllDynamic();
    toast('已删除这条记录：' + res.code);
  }

  function toggleRowChecked(code) {
    if (!state) return;
    var res = Core.toggleChecked(state, code);
    if (!res.ok) { toast(res.message || '操作失败'); return; }
    ui.missMessage = '';
    scheduleSave();
    renderAllDynamic();
    toast(res.checked ? '已手工标记为已核对：' + code : '已撤销该编号的核对状态：' + code);
  }

  /* ================= 实时摄像头 ================= */
  var video = $('video');
  var camera = {
    active: false, starting: false, stream: null, track: null, detector: null, mode: '',
    timer: null, busy: false, lastCode: null, lastSeenAt: 0, torchOn: false, torchSupported: false,
    nativeFormats: [], errorStreak: 0
  };
  var client = new Tools.DecoderClient();
  var engineReady = false;
  var engineFailed = false;
  var liveCanvas = document.createElement('canvas');
  var liveCtx = liveCanvas.getContext('2d', { willReadFrequently: true });
  var isLiveSupported = !!(window.isSecureContext && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  var DEFAULT_TIP = '贴准标签再拍：条码在画面中占一半左右，手机尽量与标签平行，识别更快更稳。实时连扫会持续识别并自动去重。';

  function setEngineBadge(text, cls) {
    var el = $('engineBadge');
    el.className = 'engine-badge' + (cls ? ' ' + cls : '');
    setText('engineBadgeText', text);
  }
  function updateCameraUi() {
    var btn = $('btnCamera');
    var can = isLiveSupported;
    btn.disabled = camera.starting || !can;
    $('btnCameraText').textContent = camera.starting ? '正在开启摄像头…' : (camera.active ? '停止连扫' : (can ? '开启摄像头连扫' : '实时连扫需 HTTPS'));
    btn.classList.toggle('btn-primary', !camera.active);
    btn.classList.toggle('btn-ghost', camera.active);
    $('livePill').hidden = !camera.active;
    $('btnTorch').hidden = !(camera.active && camera.torchSupported);
    $('insecureTip').hidden = !(state && !can);
    $('photoTip').textContent = camera.active
      ? '把条码放进取景框内，保持 1–2 秒；同一标签持续停留只记一次，移开后再扫会提示重复扫描。'
      : DEFAULT_TIP;
    $('scannerView').classList.toggle('camera-on', camera.active);
    if (!camera.active && !$('photoBusy').hidden) $('scannerView').classList.remove('camera-on');
  }
  function showCameraError(msg) {
    var el = $('cameraError');
    el.textContent = msg; el.hidden = false;
  }
  function hideCameraError() { $('cameraError').hidden = true; $('cameraError').textContent = ''; }
  function friendlyCameraError(err) {
    var name = err && err.name || '';
    if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
      return '摄像头权限被拒绝。请在浏览器地址栏左侧的“网站设置”里允许摄像头，然后重试；也可以直接使用“拍照识别”，无需摄像头权限。';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return '没有检测到可用的摄像头。请改用“拍照识别”或“相册选图”。';
    if (name === 'NotReadableError' || name === 'TrackStartError') return '摄像头正被其他应用占用，或暂时无法读取。请关闭占用摄像头的应用后重试，或改用“拍照识别”。';
    if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') return '摄像头不支持当前画面参数，请重试；仍不行可改用“拍照识别”。';
    return '无法开启摄像头：' + ((err && err.message) || '未知错误') + '。可以直接使用“拍照识别”。';
  }
  function checkNativeSupport() {
    return new Promise(function (resolve) {
      if (!('BarcodeDetector' in window)) { resolve([]); return; }
      var bd = window.BarcodeDetector;
      if (!bd || typeof bd.getSupportedFormats !== 'function') { resolve([]); return; }
      Promise.resolve(bd.getSupportedFormats()).then(function (formats) {
        var list = NATIVE_FORMATS.filter(function (f) { return formats.indexOf(f) !== -1; });
        resolve(list);
      }).catch(function () { resolve([]); });
    });
  }
  function prefetchEngine() {
    if (engineReady) { if (!camera.active) setEngineBadge('识别引擎就绪', 'is-ready'); return; }
    if (engineFailed) return;
    if (!camera.active) setEngineBadge('识别引擎加载中', '');
    client.init().then(function () {
      engineReady = true; engineFailed = false;
      if (!camera.active) setEngineBadge('识别引擎就绪', 'is-ready');
    }).catch(function (err) {
      engineFailed = true; console.warn('识别引擎加载失败', err);
      if (!camera.active) setEngineBadge('识别引擎加载失败', 'is-error');
    });
  }
  async function toggleCamera() {
    if (camera.starting) return;
    if (camera.active) { stopCamera(); return; }
    if (!isLiveSupported) {
      showCameraError('当前页面不是 HTTPS 安全连接，手机浏览器不允许网页实时调用摄像头。请直接点“拍照识别”（会打开手机相机），或在电脑本机 localhost / HTTPS 部署后使用连扫。');
      return;
    }
    warmAudio();
    hideCameraError();
    ui.missMessage = '';
    renderResult(false);
    camera.starting = true;
    updateCameraUi();
    try {
      var stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1920 }, height: { ideal: 1080 },
          frameRate: { ideal: 30, max: 60 },
          aspectRatio: { ideal: 16 / 9 }
        }
      });
      camera.stream = stream;
      camera.track = stream.getVideoTracks()[0] || stream.getTracks()[0] || null;
      video.srcObject = stream;
      try { await video.play(); } catch (e) {}
      camera.active = true;
      camera.lastCode = null; camera.lastSeenAt = 0; camera.busy = false; camera.errorStreak = 0;
      camera.torchOn = false;
      var caps = {};
      try { caps = camera.track && camera.track.getCapabilities ? camera.track.getCapabilities() : {}; } catch (e2) {}
      camera.torchSupported = !!(caps && caps.torch);
      $('btnTorch').classList.remove('is-on');
      $('btnTorch').setAttribute('aria-label', '打开补光灯'); $('btnTorch').title = '打开补光灯';

      if (!camera.nativeFormats.length) camera.nativeFormats = await checkNativeSupport();
      camera.detector = null; camera.mode = '';
      if (camera.nativeFormats.length) {
        try {
          camera.detector = new window.BarcodeDetector({ formats: camera.nativeFormats });
          camera.mode = 'native';
        } catch (e3) { camera.detector = null; }
      }
      if (camera.detector) {
        setEngineBadge('系统识别 · 连扫中', 'is-live');
      } else {
        camera.mode = 'wasm';
        setEngineBadge('加载识别引擎…', 'is-live');
        await client.init();
        engineReady = true; engineFailed = false;
        setEngineBadge('WASM识别 · 连扫中', 'is-live');
      }
      camera.starting = false;
      updateCameraUi();
      scanTick();
    } catch (err) {
      camera.starting = false;
      console.warn('摄像头开启失败', err);
      stopCamera(true);
      showCameraError(friendlyCameraError(err));
      if (engineReady) setEngineBadge('识别引擎就绪', 'is-ready');
      else if (engineFailed) setEngineBadge('识别引擎加载失败', 'is-error');
      else setEngineBadge('识别引擎待命', '');
      updateCameraUi();
    }
  }
  function stopCamera(keepBadge) {
    camera.active = false; camera.starting = false;
    if (camera.timer) { clearTimeout(camera.timer); camera.timer = null; }
    if (camera.stream) {
      try { camera.stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
    }
    camera.stream = null; camera.track = null; camera.detector = null; camera.mode = '';
    camera.busy = false; camera.torchOn = false; camera.torchSupported = false; camera.lastCode = null;
    try { video.pause(); } catch (e2) {}
    video.srcObject = null;
    if (!keepBadge) {
      if (engineReady) setEngineBadge('识别引擎就绪', 'is-ready');
      else if (engineFailed) setEngineBadge('识别引擎加载失败', 'is-error');
      else setEngineBadge('识别引擎待命', '');
    }
    updateCameraUi();
  }
  async function toggleTorch() {
    if (!camera.active || !camera.track || !camera.torchSupported) return;
    var next = !camera.torchOn;
    try {
      await camera.track.applyConstraints({ advanced: [{ torch: next }] });
      camera.torchOn = next;
      $('btnTorch').classList.toggle('is-on', next);
      $('btnTorch').setAttribute('aria-label', next ? '关闭补光灯' : '打开补光灯');
      $('btnTorch').title = next ? '关闭补光灯' : '打开补光灯';
    } catch (e) {
      toast('这台设备不支持补光灯调节');
    }
  }
  function drawLiveCrop() {
    var vw = video.videoWidth, vh = video.videoHeight;
    var sx = vw * 0.08, sy = vh * 0.28, sw = vw * 0.84, sh = vh * 0.44;
    var outW = Math.min(1100, Math.max(240, Math.round(sw)));
    var outH = Math.max(80, Math.round(sh * outW / sw));
    if (liveCanvas.width !== outW) liveCanvas.width = outW;
    if (liveCanvas.height !== outH) liveCanvas.height = outH;
    liveCtx.imageSmoothingEnabled = true;
    liveCtx.imageSmoothingQuality = 'medium';
    liveCtx.drawImage(video, sx, sy, sw, sh, 0, 0, outW, outH);
  }
  async function scanTick() {
    if (!camera.active) return;
    if (!video.videoWidth || !video.videoHeight || video.readyState < 2) {
      camera.timer = setTimeout(scanTick, 100);
      return;
    }
    if (camera.busy) return;
    camera.busy = true;
    var handled = false;
    var delay = 16;
    try {
      var codes = [];
      var ms = 0;
      if (camera.mode === 'native' && camera.detector) {
        var t0 = performance.now();
        try {
          var nativeCodes = await camera.detector.detect(video);
          codes = (nativeCodes || []).map(function (c) { return { rawValue: c.rawValue || '', format: c.format || '' }; });
          ms = performance.now() - t0;
        } catch (nativeErr) {
          console.warn('系统识别出错，切换 WASM', nativeErr);
          camera.detector = null; camera.mode = 'wasm';
          setEngineBadge('加载识别引擎…', 'is-live');
          await client.init(); engineReady = true;
          setEngineBadge('WASM识别 · 连扫中', 'is-live');
        }
      }
      if (!codes.length && camera.mode === 'wasm') {
        drawLiveCrop();
        var img = liveCtx.getImageData(0, 0, liveCanvas.width, liveCanvas.height);
        var msg = await client.decode(img, {
          tryHarder: false, tryRotate: false, tryInvert: false, tryDownscale: false, tryDenoise: false,
          maxNumberOfSymbols: 4, minLineCount: 2
        });
        ms = msg.elapsedMs || 0;
        codes = (msg.hits || []).map(function (h) { return { rawValue: h.text, format: h.format || '' }; });
      }
      var now = performance.now();
      var nowMs = Date.now();
      var newCode = null, sawSame = false;
      for (var i = 0; i < codes.length; i++) {
        var raw = String(codes[i].rawValue || '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
        var norm = Core.normalizeCode(raw);
        if (!norm) continue;
        if (camera.lastCode && norm === camera.lastCode) { sawSame = true; continue; }
        newCode = { raw: raw, format: codes[i].format || '', norm: norm };
        break;
      }
      if (sawSame) camera.lastSeenAt = now;
      if (newCode) {
        camera.lastCode = newCode.norm;
        camera.lastSeenAt = now;
        camera.errorStreak = 0;
        var fmt = newCode.format;
        handleScanText(newCode.raw, fmt, 'camera', {
          now: nowMs,
          perfText: (camera.mode === 'native' ? '系统识别' : 'WASM识别') + ' · 解码 ' + Math.max(1, Math.round(ms)) + ' ms'
        });
        handled = true;
        delay = camera.mode === 'native' ? 28 : 12;
      } else if (!codes.length) {
        if (camera.lastCode && now - camera.lastSeenAt > 620) camera.lastCode = null;
        delay = camera.mode === 'native' ? 8 : 14;
      } else {
        delay = camera.mode === 'native' ? 8 : 12;
      }
    } catch (err) {
      camera.errorStreak = (camera.errorStreak || 0) + 1;
      console.warn('实时识别异常', err);
      if (camera.errorStreak >= 5) {
        showCameraError('识别连续出错，请停止连扫后重试，或改用“拍照识别”。');
        setEngineBadge('识别异常', 'is-error');
      }
      delay = 80;
    } finally {
      camera.busy = false;
    }
    if (camera.active) camera.timer = setTimeout(scanTick, delay);
  }

  /* ================= 照片识别 ================= */
  var photoPickedUrls = [];
  async function onPhotoPicked(input) {
    var file = input.files && input.files[0];
    try { input.value = ''; } catch (e) {}
    if (!file) return;
    var looksImage = (file.type && file.type.indexOf('image/') === 0) || /\.(jpe?g|png|webp|gif|bmp|heic|heif|avif)$/i.test(file.name || '');
    if (!looksImage) { toast('请选择 JPG、PNG 等图片文件'); return; }
    if (camera.active) stopCamera();
    warmAudio();
    ui.missMessage = '';
    renderResult(false);
    var busy = $('photoBusy');
    var scannerView = $('scannerView');
    var previewUrl = URL.createObjectURL(file);
    $('photoPreview').src = previewUrl;
    busy.hidden = false;
    scannerView.classList.add('photo-busy');
    $('photoBusyTitle').textContent = '正在识别条码…';
    $('photoBusySub').textContent = '准备图像';
    $('btnPhoto').disabled = true; $('btnGallery').disabled = true; $('btnManual').disabled = true;
    var t0 = performance.now();
    try {
      var result = await Tools.decodePhoto(file, client, {
        onProgress: function (p) {
          var phaseTitle = p.phase === 'full' ? '正在分析整张照片…' : (p.phase === 'crop' ? '正在检查条码区域…' : '正在做倾斜校正…');
          $('photoBusyTitle').textContent = phaseTitle;
          $('photoBusySub').textContent = (p.detail || '') + ' · 已用 ' + (p.elapsedMs / 1000).toFixed(1) + ' 秒';
        }
      });
      $('photoBusySub').textContent = '完成，用时 ' + (result.elapsedMs / 1000).toFixed(2) + ' 秒';
      busy.hidden = true; scannerView.classList.remove('photo-busy');
      if (result.ok) {
        var secs = (result.elapsedMs / 1000).toFixed(result.elapsedMs < 1000 ? 2 : 1);
        handleScanText(result.text, result.format, 'photo', { perfText: '照片识别 · ' + result.strategy + ' · 用时 ' + secs + ' 秒' });
      } else {
        ui.missMessage = result.message || '未识别到条码，请靠近一些、让条码更平再拍。';
        renderResult();
        playMissFeedback();
        ui.lastPerf = '照片识别 · 未识别 · 用时 ' + (result.elapsedMs / 1000).toFixed(1) + ' 秒';
        renderPerf();
        toast('没有识别到条码，请调整角度或靠近再拍');
      }
    } catch (err) {
      console.warn('照片识别失败', err);
      busy.hidden = true; scannerView.classList.remove('photo-busy');
      ui.missMessage = '照片识别失败：' + ((err && err.message) || '未知错误') + '。可以重拍，或手动输入编号。';
      renderResult();
      toast('识别失败，请重试或手动输入');
    } finally {
      try { $('photoPreview').removeAttribute('src'); } catch (e2) {}
      URL.revokeObjectURL(previewUrl);
      $('btnPhoto').disabled = false; $('btnGallery').disabled = false; $('btnManual').disabled = false;
      updateCameraUi();
      renderPerf();
    }
  }

  /* ================= 手动输入 ================= */
  function openManualModal() {
    if (!state) return;
    $('manualError').hidden = true;
    $('manualInput').value = '';
    openModal('manualModal');
    setTimeout(function () { try { $('manualInput').focus(); } catch (e) {} }, 60);
  }
  function submitManual(e) {
    if (e) e.preventDefault();
    warmAudio();
    var raw = $('manualInput').value || '';
    var tokens = raw.split(/[\s,，;；]+/).map(function (s) { return s.trim(); }).filter(Boolean);
    var errEl = $('manualError');
    if (!tokens.length) {
      errEl.textContent = '请先输入至少一个资产编号'; errEl.hidden = false;
      $('manualInput').focus();
      return;
    }
    if (tokens.length > 2000) {
      errEl.textContent = '一次最多处理 2000 个编号，请分批粘贴'; errEl.hidden = false;
      return;
    }
    errEl.hidden = true;
    closeModal('manualModal');
    ui.missMessage = '';
    var base = Date.now();
    var matched = 0, duplicates = 0, unknown = 0, invalid = 0, lastRes = null;
    for (var i = 0; i < tokens.length; i++) {
      var res = Core.recordScan(state, tokens[i], { format: '', source: 'manual', now: base + i });
      if (!res.ok) { invalid++; continue; }
      lastRes = res.result;
      if (res.result.kind === 'match') matched++;
      else if (res.result.kind === 'duplicate') duplicates++;
      else unknown++;
    }
    if (!lastRes) { toast('没有可处理的编号'); return; }
    scheduleSave();
    renderAllDynamic();
    ui.lastPerf = '手动输入 · ' + tokens.length + ' 个编号' + (invalid ? '（' + invalid + ' 个无效）' : '');
    renderPerf();
    playFeedback(lastRes);
    if (tokens.length > 1) {
      if (!state.ledger) {
        toast('已处理 ' + (tokens.length - invalid) + ' 个：新增记录 ' + matched + '，重复累计 ' + duplicates);
      } else {
        toast('已处理 ' + (tokens.length - invalid) + ' 个：新增核对 ' + matched + '，重复 ' + duplicates + '，异常 ' + unknown);
      }
    }
  }

  /* ================= 导入台账 ================= */
  function decodeTextBuffer(buf) {
    var bytes = new Uint8Array(buf);
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf);
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(buf);
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
    catch (e) {
      try { return new TextDecoder('gb18030').decode(buf); }
      catch (e2) { try { return new TextDecoder('gbk').decode(buf); } catch (e3) { return new TextDecoder('utf-8').decode(buf); } }
    }
  }
  async function parseSpreadsheetFile(file) {
    var name = (file.name || '').toLowerCase();
    var ext = name.split('.').pop();
    var buf = await file.arrayBuffer();
    if (ext === 'csv' || ext === 'tsv' || ext === 'txt') {
      var text = decodeTextBuffer(buf);
      return XLSX.read(text, { type: 'string', cellDates: false });
    }
    return XLSX.read(new Uint8Array(buf), { type: 'array', cellDates: false, dense: false });
  }
  function getSheetMatrix(wb, sheetName) {
    var ws = wb.Sheets[sheetName];
    if (!ws) return [];
    return XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false, blankrows: true });
  }
  function matrixHasData(matrix) {
    for (var i = 0; i < matrix.length; i++) {
      var row = matrix[i] || [];
      for (var j = 0; j < row.length; j++) if (String(row[j] == null ? '' : row[j]).trim() !== '') return true;
    }
    return false;
  }
  async function beginImport(file) {
    if (!file) return;
    if (camera.active) stopCamera();
    var ext = (file.name || '').toLowerCase().split('.').pop();
    if (['xlsx', 'xls', 'csv', 'tsv'].indexOf(ext) === -1) {
      toast('请选择 .xlsx、.xls 或 .csv 格式的台账文件'); return;
    }
    try {
      var wb = await parseSpreadsheetFile(file);
      if (!wb.SheetNames || !wb.SheetNames.length) { toast('这个表格里没有工作表'); return; }
      var firstSheet = wb.SheetNames[0];
      for (var i = 0; i < wb.SheetNames.length; i++) {
        if (matrixHasData(getSheetMatrix(wb, wb.SheetNames[i]))) { firstSheet = wb.SheetNames[i]; break; }
      }
      importCtx = { workbook: wb, fileName: file.name, sheetName: firstSheet, sheetMatrices: {}, parsed: null, mapping: null, headerRow: 0, autoHeaderRow: -1 };
      var sel = $('importSheet');
      sel.replaceChildren();
      wb.SheetNames.forEach(function (sn) { sel.appendChild(new Option(sn, sn)); });
      sel.value = firstSheet;
      $('importFileMeta').textContent = file.name + '  ·  ' + wb.SheetNames.length + ' 个工作表';
      loadImportSheet(firstSheet);
      openModal('importModal');
    } catch (err) {
      console.warn('台账读取失败', err);
      toast('表格读取失败：' + ((err && err.message) || '文件格式不支持或已损坏'));
    }
  }
  function loadImportSheet(sheetName) {
    if (!importCtx) return;
    importCtx.sheetName = sheetName;
    var matrix = getSheetMatrix(importCtx.workbook, sheetName);
    importCtx.matrix = matrix;
    var autoRow = Core.detectHeaderRow(matrix);
    importCtx.autoHeaderRow = autoRow;
    var sel = $('importHeaderRow');
    sel.replaceChildren();
    var limit = Math.min(matrix.length, 20);
    for (var i = 0; i < limit; i++) sel.appendChild(new Option('第 ' + (i + 1) + ' 行' + (i === autoRow ? '（自动识别）' : ''), String(i)));
    sel.appendChild(new Option('没有表头（首行即数据）', '-1'));
    var chosen = autoRow >= 0 ? autoRow : (matrix.length ? 0 : -1);
    sel.value = String(chosen);
    applyImportHeaderRow(chosen);
  }
  function applyImportHeaderRow(headerRowIndex) {
    if (!importCtx) return;
    importCtx.headerRow = headerRowIndex;
    try {
      var parsed = Core.parseSheetMatrix(importCtx.matrix, headerRowIndex);
      importCtx.parsed = parsed;
      importCtx.mapping = Core.autoMapColumns(parsed.headers, parsed.rows);
      populateImportColumns(parsed.headers, importCtx.mapping);
      updateImportPreview();
    } catch (err) {
      importCtx.parsed = null;
      $('importHint').className = 'import-hint is-error';
      $('importHint').textContent = (err && err.message) || '无法解析这个工作表';
      $('importPreview').innerHTML = '<div class="preview-empty">无法预览：' + esc((err && err.message) || '') + '</div>';
      $('btnConfirmImport').disabled = true;
    }
  }
  function populateImportColumns(headers, mapping) {
    function fill(sel, allowNone) {
      sel.replaceChildren();
      if (allowNone) sel.appendChild(new Option('不使用（结果卡片不显示）', '-1'));
      headers.forEach(function (h, i) { sel.appendChild(new Option('第 ' + (i + 1) + ' 列：' + h, String(i))); });
    }
    fill($('importCodeCol'), false);
    fill($('importNameCol'), true);
    fill($('importModelCol'), true);
    fill($('importLocationCol'), true);
    fill($('importDeptCol'), true);
    $('importCodeCol').value = String(mapping.code >= 0 ? mapping.code : 0);
    $('importNameCol').value = String(mapping.name);
    $('importModelCol').value = String(mapping.model);
    $('importLocationCol').value = String(mapping.location);
    $('importDeptCol').value = String(mapping.department);
  }
  function readImportMapping() {
    return {
      code: Number($('importCodeCol').value),
      name: Number($('importNameCol').value),
      model: Number($('importModelCol').value),
      location: Number($('importLocationCol').value),
      department: Number($('importDeptCol').value)
    };
  }
  function updateImportPreview() {
    if (!importCtx || !importCtx.parsed) return;
    var parsed = importCtx.parsed;
    var mapping = readImportMapping();
    var hint = $('importHint'), note = $('importNote'), confirmBtn = $('btnConfirmImport');
    var ledger;
    try {
      ledger = Core.buildLedger(parsed, { codeCol: mapping.code, mapping: mapping, fileName: importCtx.fileName, sheetName: importCtx.sheetName });
    } catch (err) {
      hint.className = 'import-hint is-error';
      hint.textContent = (err && err.message) || '请选择正确的编号所在列';
      $('importPreview').innerHTML = '<div class="preview-empty">请检查“编号所在列”</div>';
      $('importPreviewMeta').textContent = '';
      confirmBtn.disabled = true;
      return;
    }
    confirmBtn.disabled = false;
    var hasCodeProblem = parsed.rows.length > 0 && (ledger.skippedRows / parsed.rows.length > 0.3 || ledger.rows.length === 0);
    hint.className = 'import-hint' + (hasCodeProblem ? ' is-warn' : '');
    var text = '识别到 ' + formatCount(parsed.rows.length) + ' 行数据，其中 ' + formatCount(ledger.rows.length) + ' 行有编号';
    if (ledger.skippedRows > 0) text += '，另有 ' + formatCount(ledger.skippedRows) + ' 行编号为空将被忽略';
    if (mapping.name < 0) text += '；未自动识别名称列，可在上方手动选择';
    if (importCtx.headerRow < 0) text += '；当前按“无表头”处理';
    if (hasCodeProblem) text += '。编号为空的行较多，请确认“编号所在列”是否选对';
    hint.textContent = text + '。';
    // 预览列：编号列 + 名称/地点/型号/部门 + 其他列补足
    var cols = [mapping.code];
    ['name', 'location', 'model', 'department'].forEach(function (k) { if (mapping[k] >= 0 && cols.indexOf(mapping[k]) === -1) cols.push(mapping[k]); });
    for (var c = 0; c < parsed.headers.length && cols.length < 6; c++) if (cols.indexOf(c) === -1) cols.push(c);
    cols = cols.slice(0, 6);
    var th = '<tr>' + cols.map(function (ci) { return '<th class="' + (ci === mapping.code ? 'col-code' : '') + '">' + esc(parsed.headers[ci]) + '</th>'; }).join('') + '</tr>';
    var tb = '';
    var previewRows = ledger.rows.slice(0, 5);
    for (var r = 0; r < previewRows.length; r++) {
      var cells = previewRows[r].cells;
      tb += '<tr>' + cols.map(function (ci) {
        var val = ci === mapping.code ? previewRows[r].code : (cells[ci] || '');
        return '<td class="' + (ci === mapping.code ? 'col-code' : '') + '" title="' + esc(val) + '">' + esc(val) + '</td>';
      }).join('') + '</tr>';
    }
    $('importPreview').innerHTML = previewRows.length ? ('<table><thead>' + th + '</thead><tbody>' + tb + '</tbody></table>') : '<div class="preview-empty">这个工作表没有可导入的数据</div>';
    $('importPreviewMeta').textContent = previewRows.length ? ('前 ' + previewRows.length + ' 行 / 共 ' + formatCount(ledger.rows.length) + ' 行') : '';
    var hasProgress = state && ((Object.keys(state.scans || {}).length + Object.keys(state.unknown || {}).length) > 0);
    var recordMode = Core.isRecordMode(state);
    note.className = 'import-note' + (hasProgress ? ' is-warn' : '');
    note.textContent = hasProgress
      ? (recordMode
        ? '当前是记录模式的扫码记录。导入台账后会切换为核对模式，并清空现有扫码记录；如需保留请先导出。'
        : '当前已有核对记录。导入新台账会替换当前台账，并清空现有核对记录和异常清单；如需保留请先导出结果。')
      : (recordMode
        ? '导入后将从记录模式切换为核对模式，之后扫码会与台账编号匹配。所有数据只在本机浏览器中解析和处理，不会上传到任何服务器。'
        : '导入后可先检查上面的预览。所有数据只在本机浏览器中解析和处理，不会上传到任何服务器。');
  }
  async function confirmImport() {
    if (!importCtx || !importCtx.parsed) return;
    var mapping = readImportMapping();
    var ledger;
    try {
      ledger = Core.buildLedger(importCtx.parsed, { codeCol: mapping.code, mapping: mapping, fileName: importCtx.fileName, sheetName: importCtx.sheetName });
    } catch (err) { toast((err && err.message) || '无法导入，请检查列映射'); return; }
    var fileName = importCtx.fileName;
    var hasProgress = state && ((Object.keys(state.scans || {}).length + Object.keys(state.unknown || {}).length) > 0);
    var recordMode = Core.isRecordMode(state);
    closeModal('importModal');
    if (hasProgress) {
      var recStats = recordMode ? Core.getRecordStats(state) : null;
      var ok = await showConfirm({
        title: recordMode ? '导入台账并切换核对模式？' : '替换当前台账？',
        message: recordMode
          ? '记录模式下已有 ' + formatCount(recStats.records) + ' 个编号、共 ' + formatCount(recStats.scanTotal) + ' 次扫码记录。导入“' + fileName + '”会切换为核对模式，并清空记录模式下的扫码记录。建议先导出当前记录留档。'
          : '当前已有 ' + Core.getStats(state).matchedRows + ' 条已核对记录。导入“' + fileName + '”会替换台账，并清空现有核对记录与异常清单。建议先导出结果留档。',
        confirmText: recordMode ? '导入并切换' : '替换并导入', danger: true
      });
      if (!ok) return;
    }
    applyLedger(ledger, {
      toastText: '已导入 ' + formatCount(ledger.rows.length) + ' 条资产' + (ledger.skippedRows ? '，忽略 ' + formatCount(ledger.skippedRows) + ' 行空编号' : '')
    });
  }
  function applyLedger(ledger, opts) {
    opts = opts || {};
    stopCamera();
    state = Core.createState(ledger);
    ui.search = ''; ui.filter = 'all'; ui.visibleCount = PAGE_SIZE; ui.missMessage = ''; ui.lastPerf = '';
    $('searchInput').value = ''; $('btnClearSearch').hidden = true;
    lastRenderedResultKey = '';
    persistNow();
    renderAll();
    prefetchEngine();
    if (opts.toastText) toast(opts.toastText);
  }

  /* ================= 导入来源与内置预设 ================= */
  function getPresets() {
    return Array.isArray(window.ASSET_IMPORT_PRESETS) ? window.ASSET_IMPORT_PRESETS : [];
  }
  function findPreset(id) {
    var list = getPresets();
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }
  function getActivePreset() {
    return findPreset(activePresetId) || getPresets()[0] || null;
  }
  function presetSheetStats(preset) {
    var sheetCount = 0, rowCount = 0;
    (preset.sheets || []).forEach(function (s) { sheetCount++; rowCount += (s.rows || []).length; });
    return { sheets: sheetCount, rows: rowCount };
  }
  function hasAnyProgress() {
    return !!(state && ((Object.keys(state.scans || {}).length + Object.keys(state.unknown || {}).length) > 0));
  }
  function openImportSourceModal() {
    var list = getPresets();
    $('btnImportPresetEntry').hidden = list.length === 0;
    if (list.length) {
      var parts = list.map(function (p) {
        var st = presetSheetStats(p);
        return p.title + '（' + formatCount(st.sheets) + ' 个区域 · ' + formatCount(st.rows) + ' 条）';
      });
      setText('importPresetEntryHint', '已内置 ' + formatCount(list.length) + ' 个预设：' + parts.join('、') + '；可搜索并选择全部或单个区域');
    }
    openModal('importSourceModal');
  }
  function readPresetQuery() {
    var el = $('presetSearch');
    return el ? (el.value || '').trim() : '';
  }
  function renderPresetList(matches, activePreset, query) {
    var html = '';
    matches.forEach(function (m) {
      var p = m.preset;
      var st = presetSheetStats(p);
      var active = !!activePreset && p.id === activePreset.id;
      var hitText = query && m.scopes.length < st.sheets ? ' · 区域名命中 ' + formatCount(m.scopes.length) + ' 个' : '';
      html += '<button type="button" class="preset-card' + (active ? ' is-active' : '') + '" data-preset-id="' + esc(p.id) + '" aria-pressed="' + (active ? 'true' : 'false') + '">' +
        '<span class="preset-radio" aria-hidden="true"></span>' +
        '<span class="preset-copy"><strong>' + esc(p.title) + '</strong><span>' + esc(p.description || '') + '</span><small>' + esc(p.sourceName || '') + ' · ' + formatCount(st.sheets) + ' 个区域 · ' + formatCount(st.rows) + ' 条资产' + hitText + '</small></span>' +
        '</button>';
    });
    $('presetList').innerHTML = html;
  }
  function updatePresetPreview() {
    var preset = getActivePreset();
    if (!preset) return;
    var scope = $('presetScope').value || '__all__';
    var isAll = scope === '__all__';
    var ledger;
    try { ledger = Core.buildPresetLedger(preset, scope); }
    catch (err) {
      $('btnConfirmPreset').disabled = true;
      $('presetHint').className = 'import-hint is-error';
      $('presetHint').textContent = (err && err.message) || '无法读取这个预设范围';
      return;
    }
    $('btnConfirmPreset').disabled = false;
    $('presetHint').className = 'import-hint';
    $('presetHint').textContent = '将导入' + (isAll ? '全部 ' + formatCount(preset.sheets.length) + ' 个区域' : '「' + scope + '」') +
      '，共 ' + formatCount(ledger.rows.length) + ' 条资产；自动识别：编号列「资产编码」、名称列「资产名称」、型号列「规格型号」、使用人列「使用人」、地点列「责任区域」。';
    var headers = ['资产编码', '资产名称', '规格型号', '使用人', '责任区域'];
    var cols = [1, 2, 3, 5, 8];
    var th = '<tr>' + headers.map(function (h) {
      return '<th class="' + (h === '资产编码' ? 'col-code' : '') + '">' + h + '</th>';
    }).join('') + '</tr>';
    var previewRows = ledger.rows.slice(0, 5);
    var tb = previewRows.map(function (row) {
      return '<tr>' + cols.map(function (ci) {
        var val = row.cells[ci] || '';
        return '<td class="' + (ci === 1 ? 'col-code' : '') + '" title="' + esc(val) + '">' + esc(val) + '</td>';
      }).join('') + '</tr>';
    }).join('');
    $('presetPreview').innerHTML = previewRows.length
      ? ('<table><thead>' + th + '</thead><tbody>' + tb + '</tbody></table>')
      : '<div class="preview-empty">该范围没有可导入的数据</div>';
    $('presetPreviewMeta').textContent = '前 ' + previewRows.length + ' 条 / 共 ' + formatCount(ledger.rows.length) + ' 条';
    var hasProgress = hasAnyProgress();
    var recordMode = Core.isRecordMode(state);
    var note = $('presetNote');
    note.className = 'import-note' + (hasProgress ? ' is-warn' : '');
    note.textContent = hasProgress
      ? (recordMode
        ? '当前是记录模式的扫码记录。载入预设后会切换为核对模式，并清空现有扫码记录；如需保留请先导出。'
        : '当前已有核对记录。载入预设会替换当前台账，并清空现有核对记录和异常清单；如需保留请先导出结果。')
      : (recordMode
        ? '载入后将从记录模式切换为核对模式，之后扫码会与预设台账编号匹配。预设数据只在本机浏览器中处理，不会上传。'
        : '载入后可在上方切换全部区域或单个班级/办公室。预设数据只在本机浏览器中处理，不会上传。');
  }
  function renderPresetScopeOptions(match, query) {
    var preset = match.preset;
    var sel = $('presetScope');
    var prev = sel.value;
    var total = presetSheetStats(preset);
    var hasQuery = !!query;
    var addScope = function (s) {
      sel.appendChild(new Option(s.name + '（' + formatCount((s.rows || []).length) + ' 条资产）', s.name));
    };
    sel.replaceChildren();
    if (!hasQuery) {
      sel.appendChild(new Option('全部区域（' + formatCount(total.sheets) + ' 个 · ' + formatCount(total.rows) + ' 条资产）', '__all__'));
      (preset.sheets || []).forEach(addScope);
    } else {
      // 标题/年级/文件名命中时可导入整个预设；区域名命中的工作表一并列出
      if (match.titleMatch) sel.appendChild(new Option('全部区域（' + formatCount(total.sheets) + ' 个 · ' + formatCount(total.rows) + ' 条资产）', '__all__'));
      var allowed = {};
      match.scopes.forEach(function (name) { allowed[name] = true; });
      (preset.sheets || []).forEach(function (s) { if (allowed[s.name]) addScope(s); });
    }
    var stillValid = false;
    for (var i = 0; i < sel.options.length; i++) if (sel.options[i].value === prev) { stillValid = true; break; }
    if (stillValid) sel.value = prev;
    else sel.selectedIndex = sel.options.length ? 0 : -1;
    $('presetScopeTag').textContent = hasQuery ? '匹配 ' + formatCount(sel.options.length) + ' 项' : '可选择';
  }
  function renderPresetModal() {
    var query = readPresetQuery();
    var list = getPresets();
    var matches = Core.searchPresets(list, query);
    var current = findPreset(activePresetId);
    var activeMatch = null;
    for (var i = 0; i < matches.length; i++) {
      if (current && matches[i].preset.id === current.id) { activeMatch = matches[i]; break; }
    }
    if (!activeMatch && matches.length) {
      activeMatch = matches[0];
      activePresetId = activeMatch.preset.id;
    }
    $('presetSearchMeta').textContent = query
      ? ('匹配 ' + formatCount(matches.length) + ' / ' + formatCount(list.length) + ' 个预设')
      : ('共 ' + formatCount(list.length) + ' 个预设');
    if (!activeMatch) {
      renderPresetList(matches, null, query);
      $('presetList').innerHTML = '<div class="preset-empty"><strong>没有找到匹配的预设或区域</strong>换个关键词试试，或清空搜索查看全部预设</div>';
      $('presetScope').replaceChildren();
      $('presetScope').disabled = true;
      $('presetScopeTag').textContent = '无匹配';
      $('presetHint').className = 'import-hint is-error';
      $('presetHint').textContent = '没有找到匹配“' + query + '”的预设或区域，可尝试：高三、办公室、1班 等关键词。';
      $('presetPreview').innerHTML = '<div class="preview-empty">没有匹配的数据</div>';
      $('presetPreviewMeta').textContent = '';
      $('presetNote').textContent = '';
      $('presetNote').className = 'import-note';
      $('btnConfirmPreset').disabled = true;
      return;
    }
    renderPresetList(matches, activeMatch.preset, query);
    $('presetScope').disabled = false;
    renderPresetScopeOptions(activeMatch, query);
    updatePresetPreview();
  }
  function openPresetModal(presetId) {
    var list = getPresets();
    if (!list.length) { toast('当前没有可用的导入预设'); return; }
    // 指定了预设就用指定的；否则沿用本次会话上次选择的预设，首次打开默认第一个（高一）
    if (presetId && findPreset(presetId)) activePresetId = presetId;
    else if (!findPreset(activePresetId)) activePresetId = list[0].id;
    $('presetSearch').value = '';
    $('btnClearPresetSearch').hidden = true;
    $('presetScope').replaceChildren();
    renderPresetModal();
    openModal('presetModal');
  }
  async function confirmPresetLoad() {
    var preset = getActivePreset();
    if (!preset) return;
    var scope = $('presetScope').value || '__all__';
    var ledger;
    try { ledger = Core.buildPresetLedger(preset, scope); }
    catch (err) { toast((err && err.message) || '无法载入预设'); return; }
    var hasProgress = hasAnyProgress();
    var recordMode = Core.isRecordMode(state);
    closeModal('presetModal');
    if (hasProgress) {
      var recStats = recordMode ? Core.getRecordStats(state) : null;
      var ok = await showConfirm({
        title: recordMode ? '导入预设并切换核对模式？' : '替换当前台账？',
        message: recordMode
          ? '记录模式下已有 ' + formatCount(recStats.records) + ' 个编号、共 ' + formatCount(recStats.scanTotal) + ' 次扫码记录。载入“' + preset.title + '”会切换为核对模式，并清空记录模式下的扫码记录。建议先导出当前记录留档。'
          : '当前已有 ' + Core.getStats(state).matchedRows + ' 条已核对记录。载入“' + preset.title + '”会替换台账，并清空现有核对记录与异常清单。建议先导出结果留档。',
        confirmText: recordMode ? '载入并切换' : '替换并导入', danger: true
      });
      if (!ok) return;
    }
    applyLedger(ledger, { toastText: '已载入预设：' + preset.title + ' · ' + formatCount(ledger.rows.length) + ' 条资产' });
  }

  /* ================= 模板、重置 ================= */
  function downloadTemplate() {
    try {
      var wb = XLSX.utils.book_new();
      var rows = [
        ['资产编号', '资产名称', '规格型号', '管理部门', '存放地点', '使用人', '购置日期'],
        ['1003050268', '电脑显示屏', 'AOC 24E2H/WW', '德育处', '综合楼109学生社团1', '李老师', '2023-09-01'],
        ['1003047181', '网络交换机', '华为 W626E', '德育处', '综合楼109', '李老师', '2022-08-20'],
        ['1003050269', '教师办公电脑', '联想启天 M450', '教务处', '综合楼203', '王老师', '2023-09-01']
      ];
      var ws = XLSX.utils.aoa_to_sheet(rows);
      ws['!cols'] = [{ wch: 16 }, { wch: 18 }, { wch: 24 }, { wch: 12 }, { wch: 24 }, { wch: 10 }, { wch: 14 }];
      XLSX.utils.book_append_sheet(wb, ws, '资产台账');
      var data = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
      downloadBlob(new Blob([data], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), '资产台账导入模板.xlsx');
      toast('导入模板已开始下载');
    } catch (e) { console.warn(e); toast('模板生成失败'); }
  }
  async function resetProgress() {
    if (!state) return;
    if (!state.ledger) {
      var rs = Core.getRecordStats(state);
      if (!rs.records) { toast('还没有可清空的记录'); return; }
      var okRecord = await showConfirm({
        title: '清空全部记录？',
        message: '将清空当前记录的 ' + formatCount(rs.records) + ' 个编号、共 ' + formatCount(rs.scanTotal) + ' 次扫描以及撤销历史。此操作不可恢复，建议先导出留档。',
        confirmText: '清空记录', danger: true
      });
      if (!okRecord) return;
      stopCamera();
      state.scans = {}; state.unknown = {}; state.undoStack = []; state.lastResult = null;
      ui.missMessage = ''; ui.lastPerf = '';
      lastRenderedResultKey = '';
      persistNow();
      renderAll();
      toast('已清空全部记录');
      return;
    }
    var s = Core.getStats(state);
    var ok = await showConfirm({
      title: '清空核对记录？',
      message: '将清空当前 ' + formatCount(s.matchedRows) + ' 条已核对记录、' + formatCount(s.unknownCodes) + ' 种异常条码以及撤销历史；台账本身保留。此操作不可恢复，建议先导出结果。',
      confirmText: '清空记录', danger: true
    });
    if (!ok) return;
    stopCamera();
    state.scans = {}; state.unknown = {}; state.undoStack = []; state.lastResult = null;
    ui.missMessage = ''; ui.lastPerf = '';
    lastRenderedResultKey = '';
    persistNow();
    renderAll();
    toast('已清空核对记录，台账仍保留');
  }

  /* ================= 导出 ================= */
  function setExportModalCopy(recordMode) {
    var xlsxStrong = document.querySelector('#btnExportXlsx .export-copy strong');
    var xlsxSmall = document.querySelector('#btnExportXlsx .export-copy small');
    var csvStrong = document.querySelector('#btnExportUnknownCsv .export-copy strong');
    var csvSmall = document.querySelector('#btnExportUnknownCsv .export-copy small');
    if (recordMode) {
      setText('exportTitle', '导出扫码记录');
      $('btnExportSignedPdf').hidden = true;
      xlsxStrong.textContent = '扫码记录 Excel';
      xlsxSmall.textContent = '含“记录汇总、扫码记录”2 个工作表，记录编号、扫码次数与时间';
      csvStrong.textContent = '扫码记录 CSV';
      csvSmall.textContent = '适合导入其它系统或发给同事协同核对';
      setText('exportNote', '导出不会清空当前记录。换手机或清理浏览器前，建议先导出一份留档。');
    } else {
      setText('exportTitle', '导出核对结果');
      $('btnExportSignedPdf').hidden = false;
      xlsxStrong.innerHTML = '完整 Excel 工作簿 <em>推荐</em>';
      xlsxSmall.textContent = '含“核对汇总、台账核对结果、未核对清单、异常条码”4 个工作表';
      csvStrong.textContent = '仅异常条码 CSV';
      csvSmall.textContent = '把扫描到但台账中找不到的编号单独给同事复核';
      setText('exportNote', '导出不会清空核对记录。换手机或清理浏览器前，建议先导出一份留档。');
    }
    refreshExportSignOption();
  }
  function openExportModal() {
    if (!state) { toast('请先导入台账'); return; }
    if (!state.ledger) {
      var rs = Core.getRecordStats(state);
      if (!rs.records) { toast('还没有可导出的记录'); return; }
      setExportModalCopy(true);
      $('exportStats').innerHTML =
        '<div class="export-stat"><span>已记录编号</span><strong>' + formatCount(rs.records) + '</strong></div>' +
        '<div class="export-stat"><span>扫码总次数</span><strong>' + formatCount(rs.scanTotal) + '</strong></div>' +
        '<div class="export-stat"><span>重复扫描</span><strong>' + formatCount(rs.duplicateScans) + '</strong></div>';
      $('btnExportUnknownCsv').disabled = false;
      openModal('exportModal');
      return;
    }
    setExportModalCopy(false);
    var s = Core.getStats(state);
    $('exportStats').innerHTML =
      '<div class="export-stat"><span>已核对</span><strong>' + formatCount(s.matchedRows) + '</strong></div>' +
      '<div class="export-stat"><span>未核对</span><strong>' + formatCount(s.unmatchedRows) + '</strong></div>' +
      '<div class="export-stat"><span>异常编号</span><strong>' + formatCount(s.unknownCodes) + '</strong></div>';
    $('btnExportUnknownCsv').disabled = s.unknownCodes === 0;
    openModal('exportModal');
  }
  function refreshExportSignOption() {
    var btn = $('btnExportSignedPdf');
    if (!btn) return;
    if (!state || !state.ledger) { btn.hidden = true; return; }
    btn.hidden = false;
    var s = Core.getStats(state);
    if (!s.total) {
      btn.disabled = true;
      btn.title = '台账为空，无法签发';
      setText('exportSignHint', '台账为空，无法签发');
      return;
    }
    btn.disabled = false;
    btn.title = '';
    setText('exportSignHint', s.unmatchedRows > 0
      ? '未完成核对也可签发 · ' + formatCount(s.unmatchedRows) + ' 条未核对（未登记）将按异常情况列示'
      : '全部已核对 · 在线签发数字签名 PDF（含扫码 / 手动输入 / 异常统计）');
  }
  function exportXlsx() {
    if (!state) return;
    try {
      var now = Date.now();
      if (!state.ledger) {
        var wbRecord = Core.buildRecordWorkbook(XLSX, state, now);
        var dataRecord = XLSX.write(wbRecord, { bookType: 'xlsx', type: 'array', compression: true });
        var filenameRecord = Core.recordExportFileName(now, 'xlsx');
        downloadBlob(new Blob([dataRecord], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), filenameRecord);
        closeModal('exportModal');
        toast('已生成 Excel：' + filenameRecord);
        return;
      }
      var wb = Core.buildResultWorkbook(XLSX, state, now);
      var data = XLSX.write(wb, { bookType: 'xlsx', type: 'array', compression: true });
      var filename = Core.exportFileName(now, 'xlsx');
      downloadBlob(new Blob([data], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), filename);
      closeModal('exportModal');
      toast('已生成 Excel：' + filename);
    } catch (e) { console.warn('导出失败', e); toast('导出失败：' + ((e && e.message) || '未知错误')); }
  }
  function exportUnknownCsv() {
    if (!state) return;
    if (!state.ledger) {
      var rs = Core.getRecordStats(state);
      if (!rs.records) { toast('还没有可导出的记录'); return; }
      var nowRecord = Date.now();
      var csvRecord = Core.recordCsv(state, nowRecord);
      var filenameCsv = Core.recordExportFileName(nowRecord, 'csv');
      downloadBlob(new Blob([csvRecord], { type: 'text/csv;charset=utf-8' }), filenameCsv);
      if (!$('exportModal').hidden) closeModal('exportModal');
      toast('已导出扫码记录 CSV：' + filenameCsv);
      return;
    }
    var list = Core.getUnknownList(state);
    if (!list.length) { toast('目前没有异常条码'); return; }
    var now = Date.now();
    var csv = Core.unknownCsv(state, now);
    var filename = '异常条码_' + Core.fileStamp(now) + '.csv';
    downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), filename);
    if (!$('exportModal').hidden) closeModal('exportModal');
    toast('已导出异常条码 CSV');
  }

  /* ================= 在线签发防篡改 PDF / 验签 ================= */
  var verifyShieldOk = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 3 4.5 6v5.2c0 4.5 3 8.3 7.5 9.8 4.5-1.5 7.5-5.3 7.5-9.8V6L12 3Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="m8.4 12.2 2.4 2.4 4.8-5.1" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  var verifyShieldBad = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 3 4.5 6v5.2c0 4.5 3 8.3 7.5 9.8 4.5-1.5 7.5-5.3 7.5-9.8V6L12 3Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="m9 9 6 6M15 9l-6 6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

  function randomHexChars(n) {
    var out = '';
    if (window.crypto && window.crypto.getRandomValues) {
      var arr = new Uint8Array(Math.ceil(n / 2));
      window.crypto.getRandomValues(arr);
      for (var i = 0; i < arr.length; i++) out += (arr[i] < 16 ? '0' : '') + arr[i].toString(16);
    } else {
      for (var j = 0; j < n; j++) out += Math.floor(Math.random() * 16).toString(16);
    }
    return out.slice(0, n).toUpperCase();
  }
  function base64ToBytesSafe(b64) {
    var bin = window.atob(String(b64 || ''));
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function getSignEligibility() {
    if (!state || !state.ledger) return { ok: false, reason: '仅核对模式（已导入台账）可在线签发' };
    var s = Core.getStats(state);
    if (!s.total) return { ok: false, reason: '台账为空，无法签发' };
    return { ok: true };
  }
  async function refreshSigningService() {
    var box = $('signServiceBox');
    if (!box) return null;
    box.className = 'sign-service';
    $('signServiceText').textContent = '正在连接在线签发服务…';
    signingInfo = null;
    $('btnIssueSignedPdf').disabled = true;
    try {
      var info = await AssetPdfSign.getSigningInfo();
      signingInfo = info;
      if (info.signingEnabled === false) {
        box.className = 'sign-service is-error';
        $('signServiceText').innerHTML = '<div><b>在线签发服务未配置签发授权码</b> · 为防他人冒用签发，服务端未配置授权码时已禁止签发。请联系管理员在服务端配置 <code>SIGN_PASSCODE</code> 后重启服务。</div>';
        $('btnIssueSignedPdf').disabled = true;
        return info;
      }
      box.className = 'sign-service is-ok';
      var subjText = AssetPdfSign.subjectDisplay(info.subject) || info.subjectText || '';
      var rootText = info.rootSubjectText || AssetPdfSign.subjectDisplay(info.rootSubject) || '';
      $('signServiceText').innerHTML = '<div><b>在线签发服务可用</b> · 签发主体：' + esc(subjText) +
        (rootText ? '<small>证书颁发者：' + esc(rootText) + '（自建 CA，非公共可信 CA；Acrobat 需先信任根证书，可在页脚下载）</small>' : '') +
        '<small>签名证书 SHA-256：<code>' + esc(info.certFingerprintGrouped || AssetPdfSign.groupFingerprint(info.certFingerprint)) + '</code></small>' +
        (info.rootCertFingerprint ? '<small>根证书 SHA-256：<code>' + esc(info.rootCertFingerprintGrouped || AssetPdfSign.groupFingerprint(info.rootCertFingerprint)) + '</code></small>' : '') +
        '<small>签名算法：' + esc(info.algorithm || 'RSA-2048 / SHA-256 / PKCS#7 分离签名') + ' · 私钥仅保存在服务器端，签发请求只上传文件摘要</small></div>';
      $('btnIssueSignedPdf').disabled = !getSignEligibility().ok || isIssuingPdf;
      return info;
    } catch (err) {
      signingInfo = null;
      box.className = 'sign-service is-error';
      $('signServiceText').textContent = '在线签发服务不可用：' + ((err && err.message) || '网络异常') + '。本工具全部证明均需在线签发，请检查网络后重试。';
      $('btnIssueSignedPdf').disabled = true;
      return null;
    }
  }
  function openSignModal() {
    var elig = getSignEligibility();
    if (!elig.ok) { toast(elig.reason || '暂不能签发'); return; }
    closeModal('exportModal');
    var a = Core.getAuditStats(state);
    var hasUnchecked = a.unmatchedRows > 0;
    var hasAnomaly = a.anomalyCount > 0;
    $('signSummary').innerHTML =
      '<div class="sign-stat' + (hasUnchecked ? '' : ' is-ok') + '"><span>已核对 / 台账总数</span><strong>' + formatCount(a.matchedRows) + ' / ' + formatCount(a.total) + '</strong><small>' + (hasUnchecked ? '未核对 ' + formatCount(a.unmatchedRows) + ' 条（按异常情况列示）' : '全部核对完成 · 未核对 0 条') + '</small></div>' +
      '<div class="sign-stat"><span>手动输入核对</span><strong>' + formatCount(a.manualCodes) + ' 个编号</strong><small>' + formatCount(a.manualEvents) + ' 次输入 · 手工标记 ' + formatCount(a.toggleCodes) + ' 个</small></div>' +
      '<div class="sign-stat"><span>扫码 / 拍照核对</span><strong>' + formatCount(a.scanCodes) + ' 个编号</strong><small>' + formatCount(a.scanEvents) + ' 次识别（连扫 ' + formatCount(a.cameraEvents) + ' · 拍照 ' + formatCount(a.photoEvents) + '）</small></div>' +
      '<div class="sign-stat' + (hasAnomaly ? ' is-warn' : '') + '"><span>异常情况</span><strong>' + formatCount(a.anomalyCount) + ' 项</strong><small>未核对 ' + formatCount(a.unmatchedRows) + ' 条 · 未登记条码 ' + formatCount(a.unknownCodes) + ' 种' + (a.unknownCodes > 0 ? '（扫 ' + formatCount(a.unknownScans) + ' 次）' : '') + '</small></div>';
    $('signOperator').value = prefs.signOperator || '';
    $('signPasscode').value = '';
    $('signNote').textContent = '';
    $('signNote').className = 'import-note';
    $('btnIssueSignedPdf').disabled = true;
    $('btnIssueSignedPdf').textContent = '生成并在线签发 PDF';
    openModal('signModal');
    refreshSigningService();
  }
  async function doIssueSignedPdf() {
    if (isIssuingPdf) return;
    var elig = getSignEligibility();
    if (!elig.ok) { toast(elig.reason || '还不能签发'); return; }
    var operator = ($('signOperator').value || '').trim().replace(/\s+/g, ' ');
    if (!operator) {
      $('signNote').className = 'import-note is-warn';
      $('signNote').textContent = '请先填写经办人姓名（会显示在证明上）。';
      try { $('signOperator').focus(); } catch (e) {}
      return;
    }
    var passcode = ($('signPasscode').value || '').trim();
    if (!passcode) {
      $('signNote').className = 'import-note is-warn';
      $('signNote').textContent = '请输入签发授权码（向管理员获取）。公开下载的根证书是公钥证书，只能用于验签，不能用于签发。';
      try { $('signPasscode').focus(); } catch (e) {}
      return;
    }
    if (operator.length > 40) operator = operator.slice(0, 40);
    isIssuingPdf = true;
    var btn = $('btnIssueSignedPdf');
    var originalLabel = btn.textContent;
    btn.disabled = true;
    $('signNote').className = 'import-note';
    $('signNote').textContent = '';
    try {
      prefs.signOperator = operator;
      savePrefs();
      btn.textContent = '正在连接在线签发服务…';
      var info = await AssetPdfSign.getSigningInfo();
      signingInfo = info;
      // 以服务端时间为准，避免本机时钟偏差导致签名时间异常
      var issuedAt = info.serverTime || Date.now();
      var d = new Date(issuedAt);
      var docId = 'AC-' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '-' +
        pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds()) + '-' + randomHexChars(4);
      btn.textContent = '正在生成证明页面…';
      var payload = Core.buildAuditPayload(state, {
        issuedAt: issuedAt, docId: docId,
        issuer: info.subject.org, signingService: info.subject.cn, operator: operator
      });
      var pages = await AssetReport.renderPages(payload, {
        subject: info.subject,
        certFingerprint: info.certFingerprint,
        certFingerprintGrouped: info.certFingerprintGrouped || AssetPdfSign.groupFingerprint(info.certFingerprint)
      });
      btn.textContent = '正在排版 PDF…';
      var prepared = await AssetPdfSign.preparePdf({ pages: pages, info: info, payload: payload });
      var digest = await AssetPdfSign.digestPreparedPdf(prepared);
      btn.textContent = '正在请求在线数字签名…';
      var signed = await AssetPdfSign.requestSignature(digest, issuedAt, passcode);
      var cmsBytes = base64ToBytesSafe(signed.cms);
      if (cmsBytes.length !== prepared.cmsHexLength / 2) {
        throw new Error('在线签名长度与预留签名域不一致，请刷新页面后重试');
      }
      AssetPdfSign.embedSignature(prepared, cmsBytes);
      btn.textContent = '正在校验签名…';
      var check = await AssetPdfSign.verifyPdf(prepared.bytes);
      if (!check.valid) throw new Error('签发后自检未通过：' + (check.reason || '签名校验失败'));
      var filename = '资产核对完成证明_' + Core.fileStamp(issuedAt) + '.pdf';
      downloadBlob(new Blob([prepared.bytes], { type: 'application/pdf' }), filename);
      $('signPasscode').value = '';
      closeModal('signModal');
      toast('已在线签发：' + filename);
    } catch (err) {
      console.warn('在线签发失败', err);
      var msg = (err && err.message) || '未知错误';
      $('signNote').className = 'import-note is-warn';
      $('signNote').textContent = '签发失败：' + msg;
      toast('签发失败：' + msg);
    } finally {
      isIssuingPdf = false;
      btn.textContent = originalLabel;
      btn.disabled = !getSignEligibility().ok || !signingInfo;
    }
  }
  function verifyItem(label, value, opts) {
    opts = opts || {};
    return '<div class="verify-item' + (opts.full ? ' full' : '') + (opts.mono ? ' mono' : '') + '"><span>' + esc(label) + '</span><strong>' + esc(value == null || value === '' ? '—' : value) + '</strong></div>';
  }
  function renderVerifyResult(res, fileName, fileSize) {
    var body = $('verifyBody');
    if (!res || !res.valid) {
      body.innerHTML = '<div class="verify-card is-invalid">' +
        '<div class="verify-banner is-invalid"><span class="v-icon">' + verifyShieldBad + '</span><div><h4>验证失败 · 签名无效或文件已被修改</h4>' +
        '<p>该文件未通过数字签名或内容完整性校验，不能作为有效的核对完成证明。</p></div></div>' +
        '<div class="verify-reason">失败原因：' + esc((res && res.reason) || '未知错误') + '</div>' +
        '<div class="verify-note">文件：' + esc(fileName || '—') + (fileSize ? '（' + formatCount(fileSize) + ' 字节）' : '') +
        '<br>可能原因：PDF 在签发后被修改（包括正文、数字、图片、元数据或签名域），或文件不是由本工具在线签发的。</div>' +
        '</div>';
      return;
    }
    var s = res.summary || null;
    var subjectText = (res.subjectText || AssetPdfSign.subjectDisplay(res.subject) || [res.subject && res.subject.org, res.subject && res.subject.cn].filter(Boolean).join(' / ')) || '—';
    var timeVal = res.signingTime instanceof Date && !isNaN(res.signingTime.getTime())
      ? Core.formatDateTime(res.signingTime.getTime()) : (s && s.issuedAtText) || '—';
    var html = '<div class="verify-card is-valid">' +
      '<div class="verify-banner"><span class="v-icon">' + verifyShieldOk + '</span><div><h4>数字签名有效 · 文件未被篡改</h4>' +
      '<p>已用文件内嵌证书公钥验证 PKCS#7 签名，并通过 SHA-256 摘要校验（覆盖签名域以外的全部字节）。</p></div></div>';
    if (s) {
      var src = s.sources || {};
      var an = s.anomalies || {};
      var resResult = s.result || {};
      var resLedger = s.ledger || {};
      var unl = Math.max(0, Number(resResult.unmatchedRows) || 0);
      var uncheckedCount = typeof an.uncheckedCount === 'number' ? an.uncheckedCount : unl;
      var unknownCodes = Number(an.codeCount) || 0;
      var anomalyTotal = typeof an.totalCount === 'number' ? an.totalCount : (uncheckedCount + unknownCodes);
      html += '<div class="verify-summary">' +
        '<span>已核对<b>' + formatCount(resResult.matchedRows) + ' / ' + formatCount(resLedger.total) + '</b></span>' +
        (uncheckedCount > 0 ? '<span>未核对<b>' + formatCount(uncheckedCount) + ' 条</b></span>' : '') +
        '<span>异常情况<b>' + formatCount(anomalyTotal) + ' 项</b></span>' +
        '<span>扫码识别<b>' + formatCount(src.scanCodes) + ' 个 · ' + formatCount(src.scanEvents) + ' 次</b></span>' +
        '<span>手动输入<b>' + formatCount(src.manualCodes) + ' 个 · ' + formatCount(src.manualEvents) + ' 次</b></span>' +
        '<span>手工标记<b>' + formatCount(src.toggleCodes) + ' 个</b></span>' +
        '<span>未登记条码<b>' + formatCount(unknownCodes) + ' 种 · ' + formatCount(an.scanCount) + ' 次</b></span>' +
        '</div>';
    }
    var verifyGridHtml = '';
    if (s) {
      var src2 = s.sources || {};
      var an2 = s.anomalies || {};
      var rr = s.result || {};
      var lg = s.ledger || {};
      var unl2 = Math.max(0, Number(rr.unmatchedRows) || 0);
      var uc2 = typeof an2.uncheckedCount === 'number' ? an2.uncheckedCount : unl2;
      var uk2 = Number(an2.codeCount) || 0;
      var at2 = typeof an2.totalCount === 'number' ? an2.totalCount : (uc2 + uk2);
      var resultLine = '已核对 ' + formatCount(rr.matchedRows) + ' 条 / 共 ' + formatCount(lg.total) + ' 条 · ' +
        (unl2 > 0 ? '未核对 ' + formatCount(unl2) + ' 条（按异常情况列示）' : '未核对 0 条（全部核对完成）');
      var uncheckedLine = '';
      if (uc2 > 0) {
        var uList = Array.isArray(an2.uncheckedList) ? an2.uncheckedList : [];
        var sampleCodes = uList.slice(0, 8).map(function (x) { return x && x.code ? x.code : ''; }).filter(Boolean).join('、');
        uncheckedLine = formatCount(uc2) + ' 条' +
          (sampleCodes ? ('（前 ' + Math.min(8, uList.length) + ' 条：' + sampleCodes + (uList.length < uc2 || an2.uncheckedTruncated ? ' 等' : '') + '）') : '') +
          '；完整清单见 PDF 附录';
      }
      verifyGridHtml +=
        verifyItem('核对结果', resultLine, { full: true }) +
        verifyItem('核对方式明细', '扫码识别（连扫 ' + formatCount(src2.cameraEvents) + ' 次 / 拍照 ' + formatCount(src2.photoEvents) + ' 次） ' + formatCount(src2.scanCodes) + ' 个编号；手动输入 ' + formatCount(src2.manualCodes) + ' 个编号 / ' + formatCount(src2.manualEvents) + ' 次；手工标记 ' + formatCount(src2.toggleCodes) + ' 个编号' + ((src2.legacyEvents || 0) > 0 ? '；旧版未区分来源 ' + formatCount(src2.legacyEvents) + ' 次' : ''), { full: true }) +
        verifyItem('异常情况', '共 ' + formatCount(at2) + ' 项：未核对（未登记）资产 ' + formatCount(uc2) + ' 条 + 未登记条码 ' + formatCount(uk2) + ' 种' + (uc2 === 0 && uk2 === 0 ? '（无异常情况）' : ''), { full: true }) +
        (uc2 > 0 ? verifyItem('未核对（未登记）资产', uncheckedLine, { full: true }) : '') +
        verifyItem('未登记条码', formatCount(uk2) + ' 种 · 共扫到 ' + formatCount(an2.scanCount) + ' 次；重复识别 ' + formatCount(s.duplicateEvents || 0) + ' 次', { full: true });
    }
    var chainItems = '';
    if (res.issuerCert) {
      chainItems = verifyItem('证书颁发者', res.issuerCert.subjectText + '（自建 CA）') +
        verifyItem('根证书 SHA-256 指纹', res.issuerCert.fingerprintGrouped || AssetPdfSign.groupFingerprint(res.issuerCert.fingerprint), { full: true, mono: true });
    }
    html += '<div class="verify-grid">' +
      verifyItem('签发主体', subjectText) +
      verifyItem('签发时间', timeVal) +
      verifyItem('文档编号', (s && s.docId) || '—') +
      verifyItem('台账', s ? (s.ledger.fileName + (s.ledger.sheetName ? ' · ' + s.ledger.sheetName : '')) : '—') +
      verifyGridHtml +
      verifyItem('经办人', (s && s.operator) || '—') +
      verifyItem('签名算法', res.signatureAlgorithm || '—') +
      verifyItem('证书 SHA-256 指纹', res.certFingerprintGrouped || AssetPdfSign.groupFingerprint(res.certFingerprint), { full: true, mono: true }) +
      chainItems +
      verifyItem('PDF 内容 SHA-256 摘要', res.documentDigest || '—', { full: true, mono: true }) +
      '</div>';
    var trustNote;
    if (res.issuerCert) {
      trustNote = '签名证书由「' + esc(res.issuerCert.subjectText) + '」签发，证书链签名校验通过（平台自建私有 CA，非公共/AATL 可信 CA）。根证书 SHA-256 指纹：' + esc(res.issuerCert.fingerprintGrouped || AssetPdfSign.groupFingerprint(res.issuerCert.fingerprint)) +
        '。Adobe Acrobat 首次打开若提示“签名有效性未知 / 签名者身份未知”，是因其尚未信任本平台根证书：请点击页脚“下载签发证书”，在 Acrobat 中点签名 → 签名属性 → 显示签名者证书 → 信任 → 将该根证书添加为受信任证书（选择用于签署文档），再验证签名即可显示有效。内容未被修改的结论可先以本页本机验签为准。';
    } else if (res.selfIssued) {
      trustNote = '内嵌证书为平台自签名证书（自签发证书，非公共 CA 签发）。验签通过说明文件确由持有该证书私钥的在线签发服务签发、且签发后内容完整未被修改；请同时核对签发主体与证书指纹是否与官方公布的一致。';
    } else {
      trustNote = '签名证书链未内嵌或未通过校验；本页仅确认签名值与内容摘要一致，请核对证书指纹并谨慎采信。';
    }
    html += '<div class="verify-note">文件：' + esc(fileName || '—') + '（' + formatCount(fileSize || res.fileSize || 0) + ' 字节，签名覆盖 ' + formatCount(res.signedBytes || 0) + ' 字节）' +
      '<br>' + trustNote + '</div></div>';
    body.innerHTML = html;
  }
  async function verifyPdfFile(file) {
    if (!file) return;
    var bytes;
    try { bytes = new Uint8Array(await file.arrayBuffer()); }
    catch (e) {
      renderVerifyResult({ valid: false, reason: '读取文件失败，请重试' }, file.name, file.size);
      openModal('verifyModal');
      return;
    }
    var res;
    try { res = await AssetPdfSign.verifyPdf(bytes); }
    catch (e) { res = { valid: false, reason: (e && e.message) || '验签过程异常' }; }
    renderVerifyResult(res, file.name, bytes.length);
    openModal('verifyModal');
  }
  async function downloadSigningRootCert() {
    try {
      var bytes = await AssetPdfSign.getSigningRootCert();
      var info = signingInfo;
      if (!info) { try { info = await AssetPdfSign.getSigningInfo(); signingInfo = info; } catch (e) {} }
      var rootName = (info && info.rootSubject && info.rootSubject.org) || '星火智造';
      var filename = rootName + '_电子签章根证书.cer';
      downloadBlob(new Blob([bytes], { type: 'application/pkix-cert' }), filename);
      toast('已下载根证书：' + filename + '（在 Acrobat 中信任后显示签名有效）');
    } catch (err) {
      toast('下载签发证书失败：' + ((err && err.message) || '网络异常'));
    }
  }

  /* ================= 异常清单弹窗 ================= */
  function openUnknownModal() {
    if (!state) return;
    renderUnknownList();
    openModal('unknownModal');
  }
  function renderUnknownList() {
    var list = Core.getUnknownList(state);
    var wrap = $('unknownList');
    if (!list.length) {
      wrap.innerHTML = '<div class="unknown-empty">目前没有异常条码。<br>扫描到但与台账编号列匹配不上的编号会自动记录在这里。</div>';
      $('btnCopyUnknown').disabled = true; $('btnUnknownCsv2').disabled = true;
      return;
    }
    $('btnCopyUnknown').disabled = false; $('btnUnknownCsv2').disabled = false;
    wrap.innerHTML = list.map(function (u) {
      return '<div class="unknown-item"><span class="u-icon"><svg viewBox="0 0 24 24" fill="none"><path d="M12 4 3.2 19.3h17.6L12 4Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M12 9.5v4.3M12 16.7v.2" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/></svg></span>' +
        '<div class="u-main"><code>' + esc(u.code) + '</code><small>首次 ' + esc(u.firstAtText) + ' · 最近 ' + esc(u.lastAtText) + (u.format ? ' · ' + esc(formatLabel(u.format)) : '') + '</small></div>' +
        '<span class="u-count">× ' + u.count + '</span></div>';
    }).join('');
  }
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(function () { return true; }).catch(function () { return fallbackCopy(text); });
    }
    return Promise.resolve(fallbackCopy(text));
  }
  function fallbackCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.left = '-9999px'; ta.style.top = '0';
      document.body.appendChild(ta); ta.focus(); ta.select();
      var ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) { return false; }
  }
  function copyAllUnknown() {
    if (!state) return;
    var codes = Core.getUnknownList(state).map(function (u) { return u.code; });
    if (!codes.length) return;
    copyText(codes.join('\n')).then(function (ok) { toast(ok ? '已复制 ' + codes.length + ' 个异常编号' : '复制失败，请手动选择编号复制'); });
  }

  /* ================= 搜索、筛选 ================= */
  function onSearchInput() {
    ui.search = $('searchInput').value || '';
    ui.visibleCount = PAGE_SIZE;
    $('btnClearSearch').hidden = !ui.search;
    renderCurrentList();
  }
  function setFilter(f) {
    if (ui.filter === f) return;
    ui.filter = f; ui.visibleCount = PAGE_SIZE;
    renderCurrentList();
  }

  /* ================= 绑定事件 ================= */
  function bindEvents() {
    bindModalEvents();

    $('btnExportSignedPdf').addEventListener('click', openSignModal);
    $('btnIssueSignedPdf').addEventListener('click', doIssueSignedPdf);
    $('btnVerifyFromSign').addEventListener('click', function () {
      closeModal('signModal');
      $('verifyPdfInput').click();
    });
    $('btnVerifyPdf').addEventListener('click', function () { $('verifyPdfInput').click(); });
    $('btnDownloadCert').addEventListener('click', downloadSigningRootCert);
    $('btnVerifyAnother').addEventListener('click', function () { $('verifyPdfInput').click(); });
    $('verifyPdfInput').addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      try { e.target.value = ''; } catch (e2) {}
      if (f) verifyPdfFile(f);
    });

    $('btnImport').addEventListener('click', openImportSourceModal);
    $('btnEmptyImport').addEventListener('click', openImportSourceModal);
    $('btnPreset').addEventListener('click', function () { openPresetModal(); });
    $('btnImportLocal').addEventListener('click', function () {
      closeModal('importSourceModal');
      $('ledgerFile').click();
    });
    $('btnImportPresetEntry').addEventListener('click', function () {
      closeModal('importSourceModal');
      openPresetModal();
    });
    $('presetList').addEventListener('click', function (e) {
      var card = e.target.closest('[data-preset-id]');
      if (!card) return;
      activePresetId = card.getAttribute('data-preset-id');
      $('presetScope').value = '';
      renderPresetModal();
    });
    $('presetSearch').addEventListener('input', function () {
      $('btnClearPresetSearch').hidden = !$('presetSearch').value;
      renderPresetModal();
    });
    $('btnClearPresetSearch').addEventListener('click', function () {
      $('presetSearch').value = '';
      $('btnClearPresetSearch').hidden = true;
      renderPresetModal();
      try { $('presetSearch').focus(); } catch (e) {}
    });
    $('presetScope').addEventListener('change', updatePresetPreview);
    $('btnConfirmPreset').addEventListener('click', confirmPresetLoad);
    $('ledgerFile').addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      try { e.target.value = ''; } catch (e2) {}
      if (f) beginImport(f);
    });
    window.addEventListener('dragover', function (e) { e.preventDefault(); });
    window.addEventListener('drop', function (e) { e.preventDefault(); });

    $('btnTemplate').addEventListener('click', downloadTemplate);
    $('btnHelpHero').addEventListener('click', function () { openModal('helpModal'); });
    $('btnHelpFooter').addEventListener('click', function () { openModal('helpModal'); });

    $('importSheet').addEventListener('change', function (e) { loadImportSheet(e.target.value); });
    $('importHeaderRow').addEventListener('change', function (e) { applyImportHeaderRow(Number(e.target.value)); });
    ['importCodeCol', 'importNameCol', 'importModelCol', 'importLocationCol', 'importDeptCol'].forEach(function (id) {
      $(id).addEventListener('change', updateImportPreview);
    });
    $('btnConfirmImport').addEventListener('click', confirmImport);

    $('btnExport').addEventListener('click', openExportModal);
    $('btnExportXlsx').addEventListener('click', exportXlsx);
    $('btnExportUnknownCsv').addEventListener('click', exportUnknownCsv);

    $('btnCamera').addEventListener('click', toggleCamera);
    $('btnTorch').addEventListener('click', toggleTorch);
    $('btnPhoto').addEventListener('click', function () {
      warmAudio();
      if (camera.active) stopCamera();
      $('photoInput').click();
    });
    $('btnGallery').addEventListener('click', function () {
      warmAudio();
      if (camera.active) stopCamera();
      $('galleryInput').click();
    });
    $('photoInput').addEventListener('change', function (e) { onPhotoPicked(e.target); });
    $('galleryInput').addEventListener('change', function (e) { onPhotoPicked(e.target); });

    $('btnManual').addEventListener('click', openManualModal);
    $('manualForm').addEventListener('submit', submitManual);
    $('manualInput').addEventListener('input', function () { $('manualError').hidden = true; });

    $('btnSound').addEventListener('click', function () {
      prefs.sound = !prefs.sound; savePrefs(); updateSoundButton();
      if (prefs.sound) { warmAudio(); beep('success'); toast('提示音已开启'); } else toast('提示音已关闭');
    });
    $('btnUndo').addEventListener('click', undoLastAction);
    $('btnUnknownView').addEventListener('click', openUnknownModal);
    $('statUnknownBtn').addEventListener('click', openUnknownModal);
    $('btnUnknownCsv2').addEventListener('click', exportUnknownCsv);
    $('btnCopyUnknown').addEventListener('click', copyAllUnknown);
    $('btnReset').addEventListener('click', resetProgress);

    $('searchInput').addEventListener('input', onSearchInput);
    $('btnClearSearch').addEventListener('click', function () {
      $('searchInput').value = ''; ui.search = ''; ui.visibleCount = PAGE_SIZE; $('btnClearSearch').hidden = true; renderCurrentList(); $('searchInput').focus();
    });
    $('filterChips').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-filter]');
      if (btn) setFilter(btn.getAttribute('data-filter'));
    });
    $('btnMore').addEventListener('click', function () { ui.visibleCount += PAGE_SIZE; renderCurrentList(); });
    $('ledgerList').addEventListener('click', function (e) {
      var delBtn = e.target.closest('[data-delete-code]');
      if (delBtn) { deleteRecord(delBtn.getAttribute('data-delete-code')); return; }
      var btn = e.target.closest('[data-toggle-code]');
      if (btn) toggleRowChecked(btn.getAttribute('data-toggle-code'));
    });

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) {
        if (camera.active) stopCamera();
        if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
        persistNow();
      }
    });
    window.addEventListener('pagehide', function () {
      if (camera.active) stopCamera();
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
      persistNow();
    });
    window.addEventListener('beforeunload', function () {
      if (camera.active) stopCamera();
    });
  }
  function updateSoundButton() {
    var btn = $('btnSound');
    if (!btn) return;
    btn.setAttribute('aria-pressed', prefs.sound ? 'true' : 'false');
    $('soundLabel').textContent = prefs.sound ? '提示音 开' : '提示音 关';
    btn.title = prefs.sound ? '关闭提示音' : '开启提示音';
  }

  /* ================= 启动 ================= */
  async function init() {
    ledgerHeadHtml = $('ledgerHead').innerHTML;
    bindEvents();
    loadPrefs();
    updateCameraUi();
    setEngineBadge('识别引擎待命', '');
    checkNativeSupport().then(function (list) { camera.nativeFormats = list; });

    try { db = await openDB(); } catch (e) { db = null; console.warn('IndexedDB 不可用，改用 localStorage', e); }
    var loaded = false;
    try {
      var raw = db ? await idbGet(db, 'state') : localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (obj && typeof obj === 'object') {
          var validLedger = obj.ledger && Array.isArray(obj.ledger.rows) && obj.ledger.rows.length;
          if (validLedger || !obj.ledger) {
            if (!obj.scans) obj.scans = {};
            if (!obj.unknown) obj.unknown = {};
            if (!Array.isArray(obj.undoStack)) obj.undoStack = [];
            state = obj;
            loaded = true;
          }
        }
      }
    } catch (e2) { console.warn('读取本地记录失败', e2); }

    if (!loaded) state = Core.createState(null);
    ui.lastPerf = ''; ui.missMessage = '';
    renderAll();
    prefetchEngine();

    if (!window.__ASSET_SINGLE_FILE__ && 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      navigator.serviceWorker.register('sw.js').then(function (reg) {
        // 主动检查一次更新，让长期打开的标签页也能尽快拿到新版本
        try { if (reg && typeof reg.update === 'function') reg.update().catch(function () {}); } catch (e) {}
      }).catch(function (err) { console.warn('Service Worker 注册失败', err); });
    }
  }

  // 暴露给自动化测试（不参与业务逻辑）
  window.__assetApp = {
    getState: function () { return state; },
    setStateForTest: function (s) { state = s; ui.missMessage = ''; ui.lastPerf = ''; lastRenderedResultKey = ''; renderAll(); },
    handleScanText: handleScanText,
    decodePhoto: Tools.decodePhoto,
    client: client,
    beginImport: beginImport,
    openSignModal: openSignModal,
    verifyPdfFile: verifyPdfFile,
    downloadSigningRootCert: downloadSigningRootCert,
    getSigningInfo: function () { return signingInfo; }
  };

  init();
})();
