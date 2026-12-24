(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.AssetCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var APP_VERSION = '1.6.0';
  var UNDO_LIMIT = 20;
  var indexCache = new WeakMap();

  var CODE_RULES = [
    [/^资产编号$/, 140],
    [/^资产(条码|编码|代码|号)$/, 132],
    [/资产.*(条码|编码)/, 126],
    [/^(条码编号|条形码编号|资产条码|资产条形码)$/, 124],
    [/^(条码|条形码|barcode)$/, 100],
    [/^编号$/, 82],
    [/(条码|条形码|资产编号|资产编码|盘点编号|卡片编号)/, 88],
    [/编号|编码|代码/, 56],
    [/(barcode|asset[\s_-]*id|asset[\s_-]*no|asset[\s_-]*code|tag[\s_-]*no)/, 48],
    [/code/, 30],
    [/序列号|serial|s\/?n/, 12]
  ];

  var KIND_RULES = {
    name: [
      [/^(资产名称|资产名|设备名称|物品名称|品名)$/, 140],
      [/^(名称|name)$/, 96],
      [/资产名称|设备名称|物品名称/, 112],
      [/名称|品名|description/, 58]
    ],
    model: [
      [/^(规格型号|型号规格)$/, 140],
      [/^(型号|model)$/, 112],
      [/^规格$/, 96],
      [/规格型号|型号|规格|spec|model/, 76]
    ],
    location: [
      [/^(存放地点|使用地点|放置地点|安装地点|地点|位置)$/, 140],
      [/存放地点|使用地点|放置地点|安装地点/, 116],
      [/地点|位置|房号|location|place/, 72]
    ],
    department: [
      [/^(管理部门|使用部门|归口部门|部门|科室)$/, 140],
      [/管理部门|使用部门|归口部门/, 114],
      [/部门|科室|department/, 72]
    ]
  };

  var HEADER_HINT = /(资产|编号|编码|代码|条码|名称|型号|规格|部门|地点|位置|存放|保管|使用人|领用|数量|单价|金额|原值|购置|日期|备注|状态|序列号|brand|model|spec|serial|code|name|location|department|date|price|qty|remark|status)/i;

  function toCellString(v) {
    if (v === null || v === undefined) return '';
    if (v instanceof Date) {
      if (isNaN(v.getTime())) return '';
      return formatDateTime(v.getTime());
    }
    return String(v).replace(/\u00a0/g, ' ').trim();
  }

  function normalizeCode(value) {
    if (value === null || value === undefined) return '';
    var s = String(value);
    s = s.replace(/[\u200B-\u200D\uFEFF]/g, '');
    s = s.replace(/[\uFF01-\uFF5E]/g, function (ch) {
      return String.fromCharCode(ch.charCodeAt(0) - 0xfee0);
    });
    s = s.replace(/\u3000/g, ' ');
    s = s.trim().replace(/^['"`]+/, '').replace(/['"`]+$/, '');
    s = s.replace(/\s+/g, '');
    return s.toUpperCase();
  }

  function normalizeHeader(value) {
    return toCellString(value).toLowerCase().replace(/[\s\u3000]+/g, '');
  }

  function scoreWithRules(text, rules) {
    var best = 0;
    for (var i = 0; i < rules.length; i++) {
      var rule = rules[i];
      if (!rule[0].test(text)) continue;
      var score = rule[1];
      if (rule[0].source.indexOf('^') === 0 && rule[0].source.indexOf('$') !== -1) score += 18;
      if (score > best) best = score;
    }
    return best;
  }

  function headerKindScore(text) {
    var h = normalizeHeader(text);
    if (!h) return 0;
    var kinds = ['name', 'model', 'location', 'department'];
    for (var i = 0; i < kinds.length; i++) {
      if (scoreWithRules(h, KIND_RULES[kinds[i]]) > 0) return 2;
    }
    return CODE_RULES.some(function (r) { return r[0].test(h); }) ? 3 : 0;
  }

  function detectHeaderRow(matrix) {
    var best = -1;
    var bestScore = 0;
    var limit = Math.min(Array.isArray(matrix) ? matrix.length : 0, 20);
    for (var i = 0; i < limit; i++) {
      var row = Array.isArray(matrix[i]) ? matrix[i] : [];
      var nonEmpty = 0;
      var recognized = 0;
      var hasCode = false;
      var hasOther = false;
      var strong = 0;
      for (var j = 0; j < row.length; j++) {
        var text = toCellString(row[j]);
        if (!text) continue;
        nonEmpty++;
        var hs = headerKindScore(text);
        if (hs > 0) {
          recognized++;
          if (hs >= 3) hasCode = true;
          if (hs === 2) hasOther = true;
          strong += hs;
        }
      }
      if (nonEmpty === 0 || recognized === 0) continue;
      // 表头通常有 2 个以上可识别字段；只有一列时也允许。
      var score = recognized * 10 + strong + (hasCode ? 4 : 0) + (hasOther ? 2 : 0) - i * 0.15;
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    }
    return best;
  }

  function colLetter(index) {
    var n = index + 1;
    var s = '';
    while (n > 0) {
      var m = (n - 1) % 26;
      s = String.fromCharCode(65 + m) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }

  function isRowEmpty(row) {
    if (!Array.isArray(row)) return true;
    for (var i = 0; i < row.length; i++) {
      if (toCellString(row[i]) !== '') return false;
    }
    return true;
  }

  function parseSheetMatrix(matrix, headerRowIndex) {
    if (!Array.isArray(matrix)) throw new Error('表格内容为空');
    var start = -1;
    var maxCols = 0;
    for (var r = 0; r < matrix.length; r++) {
      if (Array.isArray(matrix[r]) && matrix[r].length > maxCols) maxCols = matrix[r].length;
    }
    if (maxCols === 0) throw new Error('这个工作表是空的');
    if (typeof headerRowIndex === 'number' && headerRowIndex >= 0 && headerRowIndex < matrix.length) {
      start = headerRowIndex;
    }
    var baseHeaders = [];
    if (start >= 0) {
      for (var c = 0; c < maxCols; c++) {
        var h = toCellString(matrix[start][c]);
        baseHeaders.push(h || ('列' + colLetter(c)));
      }
    } else {
      for (var c2 = 0; c2 < maxCols; c2++) baseHeaders.push('列' + colLetter(c2));
    }
    var used = {};
    var headers = baseHeaders.map(function (h) {
      var out = h;
      if (used[out]) {
        used[out] += 1;
        out = out + ' (' + used[out] + ')';
      } else {
        used[out] = 1;
      }
      return out;
    });
    var rows = [];
    var begin = start >= 0 ? start + 1 : 0;
    for (var i = begin; i < matrix.length; i++) {
      var src = Array.isArray(matrix[i]) ? matrix[i] : [];
      if (isRowEmpty(src)) continue;
      var cells = [];
      for (var j = 0; j < headers.length; j++) cells.push(toCellString(src[j]));
      rows.push({ rowNo: i + 1, cells: cells });
    }
    return { headers: headers, rows: rows, headerRowIndex: start, maxCols: maxCols };
  }

  function chooseColumn(headers, rows, kind) {
    var best = -1;
    var bestScore = 0;
    for (var i = 0; i < headers.length; i++) {
      var h = normalizeHeader(headers[i]);
      var s;
      if (kind === 'code') s = scoreWithRules(h, CODE_RULES);
      else s = scoreWithRules(h, KIND_RULES[kind] || []);
      if (s > bestScore) {
        bestScore = s;
        best = i;
      }
    }
    if (kind === 'code' && bestScore <= 0) {
      // 没有可识别的表头时，从内容里找最像“编号”的一列。
      var heuristicBest = -1;
      var heuristicScore = -1;
      for (var c = 0; c < headers.length; c++) {
        var vals = [];
        for (var r = 0; r < rows.length; r++) {
          var v = normalizeCode(rows[r].cells[c]);
          if (v) vals.push(v);
        }
        if (!vals.length) continue;
        var seen = {};
        var unique = 0;
        var codeLike = 0;
        for (var k = 0; k < vals.length; k++) {
          if (!seen[vals[k]]) { seen[vals[k]] = 1; unique++; }
          if (/^[A-Z0-9][A-Z0-9._\-\/]{3,}$/.test(vals[k])) codeLike++;
        }
        var coverage = vals.length / Math.max(1, rows.length);
        var uniqueRatio = unique / vals.length;
        var likeRatio = codeLike / vals.length;
        var score = coverage * 2 + uniqueRatio * 3 + likeRatio * 5 - c * 0.01;
        if (likeRatio >= 0.6 && uniqueRatio >= 0.7 && score > heuristicScore) {
          heuristicScore = score;
          heuristicBest = c;
        }
      }
      if (heuristicBest >= 0) return heuristicBest;
      return headers.length ? 0 : -1;
    }
    return bestScore > 0 ? best : -1;
  }

  function autoMapColumns(headers, rows) {
    return {
      code: chooseColumn(headers, rows, 'code'),
      name: chooseColumn(headers, rows, 'name'),
      model: chooseColumn(headers, rows, 'model'),
      location: chooseColumn(headers, rows, 'location'),
      department: chooseColumn(headers, rows, 'department')
    };
  }

  function makeLedgerId() {
    return 'L' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function buildLedger(parsed, options) {
    options = options || {};
    var headers = parsed.headers.slice();
    var codeCol = options.codeCol;
    if (!Number.isInteger(codeCol) || codeCol < 0 || codeCol >= headers.length) {
      throw new Error('请选择“编号所在列”');
    }
    var rows = [];
    var skipped = 0;
    for (var i = 0; i < parsed.rows.length; i++) {
      var src = parsed.rows[i];
      var code = normalizeCode(src.cells[codeCol]);
      if (!code) { skipped++; continue; }
      if (code.length > 160) code = code.slice(0, 160);
      rows.push({ rowNo: src.rowNo, code: code, cells: src.cells.slice() });
    }
    if (!rows.length) throw new Error('这一列没有可用的编号，请检查“编号所在列”是否选对');
    var mapping = Object.assign({}, options.mapping || {});
    mapping.code = codeCol;
    ['name', 'model', 'location', 'department'].forEach(function (k) {
      var v = mapping[k];
      if (!Number.isInteger(v) || v < 0 || v >= headers.length) mapping[k] = -1;
    });
    return {
      id: makeLedgerId(),
      fileName: options.fileName || '未命名台账',
      sheetName: options.sheetName || '',
      importedAt: new Date().toISOString(),
      headers: headers,
      rows: rows,
      mapping: mapping,
      skippedRows: skipped,
      isDemo: !!options.isDemo
    };
  }

  function createState(ledger) {
    return {
      version: 1,
      ledger: ledger || null,
      scans: {},
      unknown: {},
      undoStack: [],
      lastResult: null
    };
  }

  function isRecordMode(state) {
    return !(state && state.ledger);
  }

  function buildPresetLedger(preset, scope) {
    if (!preset || !Array.isArray(preset.sheets) || !preset.sheets.length) throw new Error('预设内容为空');
    var all = !scope || scope === '__all__';
    var selected = preset.sheets.filter(function (s) { return all || s.name === scope; });
    if (!selected.length) throw new Error('没有找到所选的预设区域');
    var baseHeaders = Array.isArray(preset.headers) ? preset.headers.slice()
      : ['序号', '资产编码', '资产名称', '规格型号', '数量', '使用人', '资产状况', '备注'];
    var headers = baseHeaders.concat(['责任区域']);
    var areaIndex = headers.length - 1;
    var codeCol = baseHeaders.indexOf('资产编码');
    if (codeCol < 0) codeCol = 1;
    var rows = [];
    var skipped = 0;
    selected.forEach(function (sheet) {
      (sheet.rows || []).forEach(function (cells) {
        var code = normalizeCode(cells && cells[codeCol]);
        if (!code) { skipped++; return; }
        var outCells = [];
        for (var i = 0; i < baseHeaders.length; i++) outCells.push(toCellString(cells && cells[i]));
        outCells.push(sheet.name);
        rows.push({ rowNo: rows.length + 1, code: code, cells: outCells });
      });
    });
    if (!rows.length) throw new Error('预设所选区域没有可导入的资产编号');
    var nameCol = baseHeaders.indexOf('资产名称');
    var modelCol = baseHeaders.indexOf('规格型号');
    var userCol = baseHeaders.indexOf('使用人');
    return {
      id: makeLedgerId(),
      fileName: (preset.title || preset.sourceName || '导入预设') + (all ? '（全部区域）' : ' · ' + scope),
      sheetName: all ? '全部区域（' + selected.length + ' 个工作表）' : scope,
      importedAt: new Date().toISOString(),
      headers: headers,
      rows: rows,
      mapping: {
        code: codeCol, name: nameCol, model: modelCol,
        department: userCol, location: areaIndex
      },
      skippedRows: skipped,
      isDemo: false,
      presetId: preset.id || ''
    };
  }

  // 预设搜索：空格分隔的多个关键词需同时命中（不区分大小写）。
  // 预设标题/年级/文件名命中时 titleMatch=true（可导入整个预设）；区域按工作表名命中。
  function searchPresets(presets, query) {
    var list = Array.isArray(presets) ? presets : [];
    var tokens = String(query == null ? '' : query).toLowerCase().split(/\s+/).filter(Boolean);
    var out = [];
    list.forEach(function (preset) {
      if (!preset) return;
      var strictText = [preset.title, preset.sourceName, preset.gradeName].filter(Boolean).join(' ').toLowerCase();
      var titleMatch = tokens.every(function (t) { return strictText.indexOf(t) !== -1; });
      var scopes = [];
      (preset.sheets || []).forEach(function (sheet) {
        var name = String(sheet && sheet.name || '');
        var lower = name.toLowerCase();
        if (tokens.every(function (t) { return lower.indexOf(t) !== -1; })) scopes.push(name);
      });
      if (!tokens.length || titleMatch || scopes.length) {
        out.push({ preset: preset, titleMatch: titleMatch, scopes: scopes });
      }
    });
    return out;
  }

  function getIndex(state) {
    var ledger = state && state.ledger;
    if (!ledger) return { byCode: new Map() };
    var cached = indexCache.get(ledger);
    if (cached) return cached;
    var byCode = new Map();
    for (var i = 0; i < ledger.rows.length; i++) {
      var code = ledger.rows[i].code;
      var arr = byCode.get(code);
      if (arr) arr.push(i); else byCode.set(code, [i]);
    }
    cached = { byCode: byCode };
    indexCache.set(ledger, cached);
    return cached;
  }

  function rowsForCode(state, code) {
    var idx = getIndex(state).byCode.get(normalizeCode(code));
    if (!idx) return [];
    return idx.map(function (i) { return state.ledger.rows[i]; });
  }

  function pad2(n) { return n < 10 ? '0' + n : '' + n; }

  function formatDateTime(ts) {
    if (!ts && ts !== 0) return '';
    if (typeof ts === 'string') {
      var d0 = new Date(ts);
      if (isNaN(d0.getTime())) return ts;
      ts = d0.getTime();
    }
    var d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' +
      pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }

  function formatClock(ts) {
    if (!ts) return '';
    var d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }

  function fileStamp(now) {
    var d = new Date(now || Date.now());
    return '' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '_' + pad2(d.getHours()) + pad2(d.getMinutes());
  }

  function pushUndo(state, action) {
    if (!Array.isArray(state.undoStack)) state.undoStack = [];
    state.undoStack.push(action);
    if (state.undoStack.length > UNDO_LIMIT) state.undoStack.splice(0, state.undoStack.length - UNDO_LIMIT);
  }

  function cloneScanEntry(entry) {
    if (!entry) return entry;
    var out = { count: entry.count, firstAt: entry.firstAt, lastAt: entry.lastAt, format: entry.format || '' };
    if (entry.manual) out.manual = true;
    if (entry.source) out.source = entry.source;
    if (entry.sources && typeof entry.sources === 'object') out.sources = Object.assign({}, entry.sources);
    return out;
  }

  // 单条已核对记录的来源计数：新记录用 sources；旧版只有 manual 标记或没有来源信息。
  function normalizeScanSources(entry) {
    var out = {};
    if (entry && entry.sources && typeof entry.sources === 'object') {
      Object.keys(entry.sources).forEach(function (k) {
        var n = Number(entry.sources[k]) || 0;
        if (n > 0) out[k] = n;
      });
      if (Object.keys(out).length) return out;
    }
    var count = entry && entry.count ? entry.count : 1;
    if (entry && entry.manual) { out['manual-toggle'] = count; return out; }
    out.legacy = count;
    return out;
  }

  function addScanSource(previous, source, isFirst) {
    var out = isFirst ? {} : normalizeScanSources(previous);
    var key = source || 'camera';
    out[key] = (out[key] || 0) + 1;
    return out;
  }

  function recordScan(state, rawCode, meta) {
    meta = meta || {};
    var code = normalizeCode(rawCode);
    if (!code) return { ok: false, error: 'empty', message: '没有识别到有效编号' };
    if (code.length > 160) return { ok: false, error: 'too_long', message: '编号过长，已忽略' };
    var now = typeof meta.now === 'number' ? meta.now : Date.now();
    var format = meta.format || '';
    var source = meta.source || 'camera';
    var prevLastResult = state.lastResult || null;
    if (!state.scans) state.scans = {};
    if (!state.unknown) state.unknown = {};

    // 记录模式：未导入台账时，所有识别到的编号直接记入 scans，不做台账匹配，
    // 也不会被标成“异常”。结果仍使用 match / duplicate 两种既有状态。
    if (!state.ledger) {
      var prevRecord = state.scans[code];
      var recordResult;
      if (prevRecord) {
        var beforeRecord = {
          count: prevRecord.count, firstAt: prevRecord.firstAt, lastAt: prevRecord.lastAt,
          format: prevRecord.format || '', source: prevRecord.source || ''
        };
        state.scans[code] = Object.assign({}, beforeRecord, {
          count: prevRecord.count + 1, lastAt: now,
          format: format || prevRecord.format || '', source: source || prevRecord.source || ''
        });
        recordResult = {
          code: code, kind: 'duplicate', count: prevRecord.count + 1, firstAt: prevRecord.firstAt,
          at: now, atText: formatDateTime(now), format: format || prevRecord.format || '', source: source
        };
        pushUndo(state, { type: 'duplicate', code: code, before: beforeRecord, prevLastResult: prevLastResult });
      } else {
        state.scans[code] = { count: 1, firstAt: now, lastAt: now, format: format, source: source };
        recordResult = {
          code: code, kind: 'match', count: 1, firstAt: now, at: now, atText: formatDateTime(now),
          format: format, source: source
        };
        pushUndo(state, { type: 'match', code: code, prevLastResult: prevLastResult });
      }
      state.lastResult = recordResult;
      return { ok: true, result: recordResult };
    }

    var matchedRows = getIndex(state).byCode.get(code);
    var result;
    if (matchedRows) {
      var prev = state.scans[code];
      if (prev) {
        var before = cloneScanEntry(prev);
        // 记录每次核对来源（连扫/拍照/手动输入），供签发核对证明时分类统计
        state.scans[code] = Object.assign({}, before, {
          count: prev.count + 1, lastAt: now, format: format || prev.format || '',
          sources: addScanSource(prev, source, false)
        });
        result = {
          code: code, kind: 'duplicate', count: prev.count + 1, firstAt: prev.firstAt,
          at: now, atText: formatDateTime(now), format: format || prev.format || '', source: source, rowCount: matchedRows.length
        };
        pushUndo(state, { type: 'duplicate', code: code, before: before, prevLastResult: prevLastResult });
      } else {
        state.scans[code] = { count: 1, firstAt: now, lastAt: now, format: format, sources: addScanSource(null, source, true) };
        result = {
          code: code, kind: 'match', count: 1, firstAt: now, at: now, atText: formatDateTime(now),
          format: format, source: source, rowCount: matchedRows.length
        };
        pushUndo(state, { type: 'match', code: code, prevLastResult: prevLastResult });
      }
    } else {
      var prevUnknown = state.unknown[code];
      if (prevUnknown) {
        var beforeUnknown = { count: prevUnknown.count, firstAt: prevUnknown.firstAt, lastAt: prevUnknown.lastAt, format: prevUnknown.format || '' };
        state.unknown[code] = Object.assign({}, beforeUnknown, { count: prevUnknown.count + 1, lastAt: now, format: format || prevUnknown.format || '' });
        result = {
          code: code, kind: 'unknown', isNew: false, count: prevUnknown.count + 1, firstAt: prevUnknown.firstAt,
          at: now, atText: formatDateTime(now), format: format || prevUnknown.format || '', source: source
        };
        pushUndo(state, { type: 'unknown-existing', code: code, before: beforeUnknown, prevLastResult: prevLastResult });
      } else {
        state.unknown[code] = { count: 1, firstAt: now, lastAt: now, format: format };
        result = {
          code: code, kind: 'unknown', isNew: true, count: 1, firstAt: now,
          at: now, atText: formatDateTime(now), format: format, source: source
        };
        pushUndo(state, { type: 'unknown-new', code: code, prevLastResult: prevLastResult });
      }
    }
    state.lastResult = result;
    return { ok: true, result: result };
  }

  function undoLast(state) {
    if (!Array.isArray(state.undoStack) || !state.undoStack.length) return { ok: false };
    var action = state.undoStack.pop();
    switch (action.type) {
      case 'match':
      case 'manual-on':
        delete state.scans[action.code];
        break;
      case 'duplicate':
      case 'manual-off':
        state.scans[action.code] = action.before;
        break;
      case 'unknown-new':
        delete state.unknown[action.code];
        break;
      case 'unknown-existing':
        state.unknown[action.code] = action.before;
        break;
      case 'record-delete':
        if (!state.scans) state.scans = {};
        state.scans[action.code] = action.before;
        break;
      default:
        return { ok: false };
    }
    state.lastResult = action.prevLastResult || null;
    return { ok: true, code: action.code, actionType: action.type };
  }

  function toggleChecked(state, rawCode, now) {
    var code = normalizeCode(rawCode);
    var rows = getIndex(state).byCode.get(code);
    if (!rows) return { ok: false, message: '该编号不在台账中' };
    now = typeof now === 'number' ? now : Date.now();
    var prevLast = state.lastResult || null;
    if (state.scans[code]) {
      var before = cloneScanEntry(state.scans[code]);
      delete state.scans[code];
      pushUndo(state, { type: 'manual-off', code: code, before: before, prevLastResult: prevLast });
      state.lastResult = (prevLast && prevLast.code !== code) ? prevLast : null;
      return { ok: true, checked: false, code: code };
    }
    state.scans[code] = { count: 1, firstAt: now, lastAt: now, manual: true, format: '', sources: { 'manual-toggle': 1 } };
    pushUndo(state, { type: 'manual-on', code: code, prevLastResult: prevLast });
    state.lastResult = {
      code: code, kind: 'match', count: 1, firstAt: now, at: now, atText: formatDateTime(now),
      format: '', source: 'manual-toggle', manual: true, rowCount: rows.length
    };
    return { ok: true, checked: true, code: code };
  }

  function removeRecord(state, rawCode) {
    var code = normalizeCode(rawCode);
    var rec = state && state.scans ? state.scans[code] : null;
    if (!rec) return { ok: false, message: '没有找到这条记录' };
    var before = cloneScanEntry(rec);
    var prevLast = state.lastResult || null;
    delete state.scans[code];
    pushUndo(state, { type: 'record-delete', code: code, before: before, prevLastResult: prevLast });
    state.lastResult = (prevLast && prevLast.code !== code) ? prevLast : null;
    return { ok: true, code: code };
  }

  function getRecordStats(state) {
    var codes = state && state.scans ? Object.keys(state.scans) : [];
    var scanTotal = 0;
    var duplicateScans = 0;
    for (var i = 0; i < codes.length; i++) {
      var count = state.scans[codes[i]].count || 0;
      scanTotal += count;
      if (count > 1) duplicateScans += count - 1;
    }
    return {
      records: codes.length,
      scanTotal: scanTotal,
      duplicateScans: duplicateScans,
      undoCount: (state && state.undoStack || []).length
    };
  }

  function getRecordList(state) {
    var codes = state && state.scans ? Object.keys(state.scans) : [];
    var list = codes.map(function (code) {
      var r = state.scans[code];
      return {
        code: code,
        count: r.count || 0,
        firstAt: r.firstAt,
        lastAt: r.lastAt,
        firstAtText: formatDateTime(r.firstAt),
        lastAtText: formatDateTime(r.lastAt),
        format: r.format || '',
        source: r.source || ''
      };
    });
    list.sort(function (a, b) { return (b.lastAt || 0) - (a.lastAt || 0); });
    return list;
  }

  function filterRecords(state, query) {
    var list = getRecordList(state);
    var rawQuery = String(query || '').trim();
    if (!rawQuery) return list;
    var qLower = rawQuery.toLowerCase();
    var qCode = normalizeCode(rawQuery);
    return list.filter(function (rec) {
      return rec.code.toLowerCase().indexOf(qLower) !== -1 ||
        (qCode && rec.code.indexOf(qCode) !== -1) ||
        rec.format.toLowerCase().indexOf(qLower) !== -1 ||
        rec.source.toLowerCase().indexOf(qLower) !== -1;
    });
  }

  function recordExportFileName(now, ext) {
    return '资产扫码记录_' + fileStamp(now) + '.' + (ext || 'xlsx');
  }

  function buildRecordWorkbook(XLSX, state, now) {
    now = typeof now === 'number' ? now : Date.now();
    var stats = getRecordStats(state);
    var records = getRecordList(state).slice().sort(function (a, b) { return (a.firstAt || 0) - (b.firstAt || 0); });
    var wb = XLSX.utils.book_new();
    var summary = [
      ['工具版本', '资产盘点助手 v' + APP_VERSION],
      ['导出时间', formatDateTime(now)],
      ['当前模式', '记录模式（未导入台账）'],
      ['已记录编号数', stats.records],
      ['扫码总次数', stats.scanTotal],
      ['重复扫描次数', stats.duplicateScans],
      ['说明', '未导入台账时识别到的编号会直接记录；同一编号重复扫描只累计次数，不重复新增。']
    ];
    var wsSummary = XLSX.utils.aoa_to_sheet([['项目', '内容']].concat(summary));
    wsSummary['!cols'] = [{ wch: 18 }, { wch: 78 }];
    var headers = ['序号', '资产编号', '扫码次数', '首次记录时间', '最近记录时间', '条码类型', '最近来源'];
    var rows = records.map(function (r, i) {
      return [i + 1, r.code, r.count, r.firstAtText, r.lastAtText, r.format || '', r.source || ''];
    });
    var wsRecords = XLSX.utils.aoa_to_sheet([headers].concat(rows));
    wsRecords['!cols'] = [{ wch: 7 }, { wch: 24 }, { wch: 10 }, { wch: 22 }, { wch: 22 }, { wch: 14 }, { wch: 14 }];
    if (rows.length) wsRecords['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length, c: headers.length - 1 } }) };
    XLSX.utils.book_append_sheet(wb, wsSummary, '记录汇总');
    XLSX.utils.book_append_sheet(wb, wsRecords, '扫码记录');
    return wb;
  }

  function recordCsv(state, now) {
    var records = getRecordList(state).slice().sort(function (a, b) { return (a.firstAt || 0) - (b.firstAt || 0); });
    var headers = ['资产编号', '扫码次数', '首次记录时间', '最近记录时间', '条码类型', '最近来源'];
    var lines = [headers].concat(records.map(function (r) {
      return [r.code, r.count, r.firstAtText, r.lastAtText, r.format || '', r.source || ''];
    })).map(function (row) {
      return row.map(function (cell) {
        var s = String(cell == null ? '' : cell);
        if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
        return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      }).join(',');
    });
    return '\ufeff' + lines.join('\r\n') + '\r\n';
  }

  function getStats(state) {
    var ledger = state.ledger;
    var rows = ledger ? ledger.rows : [];
    var total = rows.length;
    var matchedRows = 0;
    for (var i = 0; i < total; i++) if (state.scans[rows[i].code]) matchedRows++;
    var byCode = getIndex(state).byCode;
    var unknownCodes = Object.keys(state.unknown || {}).length;
    var unknownScans = 0;
    Object.keys(state.unknown || {}).forEach(function (k) { unknownScans += state.unknown[k].count || 0; });
    var scanTotal = 0;
    Object.keys(state.scans || {}).forEach(function (k) { scanTotal += state.scans[k].count || 0; });
    return {
      total: total,
      uniqueCodes: byCode.size,
      matchedRows: matchedRows,
      unmatchedRows: total - matchedRows,
      progress: total ? matchedRows / total : 0,
      unknownCodes: unknownCodes,
      unknownScans: unknownScans,
      scanTotal: scanTotal,
      duplicateRowCount: Math.max(0, total - byCode.size),
      undoCount: (state.undoStack || []).length
    };
  }

  // 核对证明所需的分来源统计：按编号记录的事件来源（连扫/拍照/手动输入/手工标记）。
  function getAuditStats(state) {
    var stats = getStats(state);
    var scans = (state && state.scans) || {};
    var codes = Object.keys(scans);
    var events = { camera: 0, photo: 0, manual: 0, 'manual-toggle': 0, legacy: 0 };
    var sets = { camera: {}, photo: {}, manual: {}, 'manual-toggle': {}, legacy: {} };
    var duplicateEvents = 0;
    for (var i = 0; i < codes.length; i++) {
      var code = codes[i];
      var entry = scans[code] || {};
      var bySource = normalizeScanSources(entry);
      Object.keys(bySource).forEach(function (key) {
        var n = bySource[key] || 0;
        if (n <= 0) return;
        if (!(key in events)) { events[key] = 0; sets[key] = {}; }
        events[key] += n;
        sets[key][code] = true;
      });
      duplicateEvents += Math.max(0, (entry.count || 0) - 1);
    }
    var scannerSet = {};
    Object.keys(sets.camera).forEach(function (k) { scannerSet[k] = true; });
    Object.keys(sets.photo).forEach(function (k) { scannerSet[k] = true; });
    var unmatchedCodeSet = {};
    var ledgerRows = (state && state.ledger && state.ledger.rows) || [];
    for (var r = 0; r < ledgerRows.length; r++) {
      if (!state.scans || !state.scans[ledgerRows[r].code]) unmatchedCodeSet[ledgerRows[r].code] = true;
    }
    return {
      total: stats.total,
      uniqueCodes: stats.uniqueCodes,
      matchedRows: stats.matchedRows,
      matchedCodes: codes.length,
      unmatchedRows: stats.unmatchedRows,
      progress: stats.progress,
      complete: stats.total > 0 && stats.unmatchedRows === 0,
      cameraEvents: events.camera,
      photoEvents: events.photo,
      scanEvents: events.camera + events.photo,
      scanCodes: Object.keys(scannerSet).length,
      manualEvents: events.manual,
      manualCodes: Object.keys(sets.manual).length,
      toggleEvents: events['manual-toggle'],
      toggleCodes: Object.keys(sets['manual-toggle']).length,
      legacyEvents: events.legacy,
      legacyCodes: Object.keys(sets.legacy).length,
      unknownCodes: stats.unknownCodes,
      unknownScans: stats.unknownScans,
      unmatchedCodes: Object.keys(unmatchedCodeSet).length,
      anomalyCount: stats.unmatchedRows + stats.unknownCodes,
      duplicateEvents: duplicateEvents,
      undoCount: stats.undoCount
    };
  }

  // 台账中尚未核对（没有核对登记）的行，按异常情况在证明中列示。
  function getUncheckedList(state) {
    if (!state || !state.ledger) return [];
    var rows = state.ledger.rows || [];
    var mapping = state.ledger.mapping || {};
    var scans = state.scans || {};
    var out = [];
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      if (scans[row.code]) continue;
      var cells = row.cells || [];
      function cell(col) {
        return (typeof col === 'number' && col >= 0 && cells[col] != null) ? String(cells[col]) : '';
      }
      out.push({
        code: row.code,
        name: cell(mapping.name),
        model: cell(mapping.model),
        department: cell(mapping.department),
        location: cell(mapping.location),
        rowNo: row.rowNo || 0
      });
    }
    return out;
  }

  // 生成可签名的核对证明摘要（写入 PDF 可见内容与 PDF 签名域元数据）。
  // 未全部核对时同样可签发：未核对（未登记）资产与扫到但台账无此编号的条码都作为异常情况列示。
  function buildAuditPayload(state, meta) {
    meta = meta || {};
    if (!state || !state.ledger) throw new Error('未导入台账，不能生成核对证明');
    var audit = getAuditStats(state);
    if (!audit.total) throw new Error('台账为空，不能生成核对证明');
    var issuedAt = typeof meta.issuedAt === 'number' ? meta.issuedAt : Date.now();
    var ledger = state.ledger;
    var allUnknown = getUnknownList(state);
    var listedUnknown = allUnknown.slice(0, 200);
    var allUnchecked = getUncheckedList(state);
    var listedUnchecked = allUnchecked.slice(0, 200);
    return {
      schema: 'asset-check-audit/v1',
      docId: meta.docId || '',
      issuedAt: issuedAt,
      issuedAtText: formatDateTime(issuedAt),
      issuer: meta.issuer || '',
      signingService: meta.signingService || '',
      operator: meta.operator || '',
      appVersion: APP_VERSION,
      ledger: {
        fileName: ledger.fileName || '未命名台账',
        sheetName: ledger.sheetName || '',
        importedAtText: formatDateTime(ledger.importedAt),
        presetId: ledger.presetId || '',
        total: audit.total,
        uniqueCodes: audit.uniqueCodes
      },
      result: {
        matchedRows: audit.matchedRows,
        matchedCodes: audit.matchedCodes,
        unmatchedRows: audit.unmatchedRows,
        completionPct: audit.total ? Math.round(audit.progress * 10000) / 100 : 0,
        completed: audit.complete
      },
      sources: {
        scanCodes: audit.scanCodes,
        scanEvents: audit.scanEvents,
        cameraEvents: audit.cameraEvents,
        photoEvents: audit.photoEvents,
        manualCodes: audit.manualCodes,
        manualEvents: audit.manualEvents,
        toggleCodes: audit.toggleCodes,
        toggleEvents: audit.toggleEvents,
        legacyCodes: audit.legacyCodes,
        legacyEvents: audit.legacyEvents
      },
      anomalies: {
        totalCount: audit.anomalyCount,
        uncheckedCount: audit.unmatchedRows,
        uncheckedCodes: audit.unmatchedCodes,
        codeCount: audit.unknownCodes,
        scanCount: audit.unknownScans,
        list: listedUnknown.map(function (u) {
          return { code: u.code, count: u.count, firstAtText: u.firstAtText, lastAtText: u.lastAtText, format: u.format || '' };
        }),
        truncated: allUnknown.length > listedUnknown.length,
        uncheckedList: listedUnchecked.map(function (r) {
          return { code: r.code, name: r.name, model: r.model, department: r.department, location: r.location, rowNo: r.rowNo };
        }),
        uncheckedTruncated: allUnchecked.length > listedUnchecked.length
      },
      duplicateEvents: audit.duplicateEvents,
      undoCount: audit.undoCount
    };
  }

  function filterRows(state, query, filter) {
    var rows = state.ledger ? state.ledger.rows : [];
    var rawQuery = String(query || '').trim();
    var qLower = rawQuery.toLowerCase();
    var qCode = normalizeCode(rawQuery);
    var out = [];
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var checked = !!state.scans[row.code];
      if (filter === 'checked' && !checked) continue;
      if (filter === 'unchecked' && checked) continue;
      if (rawQuery) {
        var hit = (qLower && row.code.toLowerCase().indexOf(qLower) !== -1) ||
          (qCode && row.code.indexOf(qCode) !== -1);
        if (!hit) {
          for (var c = 0; c < row.cells.length; c++) {
            if (String(row.cells[c]).toLowerCase().indexOf(qLower) !== -1) { hit = true; break; }
          }
        }
        if (!hit) continue;
      }
      out.push(i);
    }
    return out;
  }

  function getUnknownList(state) {
    var list = [];
    Object.keys(state.unknown || {}).forEach(function (code) {
      var u = state.unknown[code];
      list.push({ code: code, count: u.count, firstAt: u.firstAt, lastAt: u.lastAt, firstAtText: formatDateTime(u.firstAt), lastAtText: formatDateTime(u.lastAt), format: u.format || '' });
    });
    list.sort(function (a, b) { return b.lastAt - a.lastAt; });
    return list;
  }

  function uniqueAppendHeaders(base, extras) {
    var used = {};
    base.forEach(function (h) { used[h] = true; });
    return extras.map(function (name) {
      var out = name;
      var n = 2;
      while (used[out]) { out = name + '(' + n + ')'; n++; }
      used[out] = true;
      return out;
    });
  }

  function buildExportData(state, now) {
    now = typeof now === 'number' ? now : Date.now();
    var ledger = state.ledger;
    var headers = ledger.headers;
    var map = ledger.mapping;
    var extraNames = uniqueAppendHeaders(headers, ['核对状态', '扫码次数', '首次核对时间', '最近核对时间', '核对备注']);
    var byCode = getIndex(state).byCode;
    var full = [];
    var unmatched = [];
    for (var i = 0; i < ledger.rows.length; i++) {
      var row = ledger.rows[i];
      var scan = state.scans[row.code];
      var notes = [];
      var totalWithCode = (byCode.get(row.code) || []).length;
      if (totalWithCode > 1) notes.push('台账内重复编号（共' + totalWithCode + '行）');
      if (scan && scan.manual) notes.push('手工标记');
      if (scan && scan.count > 1) notes.push('重复扫码' + scan.count + '次');
      var outRow = row.cells.slice();
      outRow.push(scan ? '已核对' : '未核对');
      outRow.push(scan ? scan.count : 0);
      outRow.push(scan ? formatDateTime(scan.firstAt) : '');
      outRow.push(scan ? formatDateTime(scan.lastAt) : '');
      outRow.push(notes.join('；'));
      full.push(outRow);
      if (!scan) unmatched.push(outRow.slice());
    }
    var unknownRows = getUnknownList(state).map(function (u) {
      return [u.code, u.count, u.firstAtText, u.lastAtText, '台账中未找到', u.format];
    });
    var stats = getStats(state);
    var summary = [
      ['工具版本', '资产盘点助手 v' + APP_VERSION],
      ['导出时间', formatDateTime(now)],
      ['台账文件', ledger.fileName || ''],
      ['工作表', ledger.sheetName || ''],
      ['台账导入时间', formatDateTime(ledger.importedAt)],
      ['台账编号总数', stats.total],
      ['不重复编号数', stats.uniqueCodes],
      ['已核对数量', stats.matchedRows],
      ['未核对数量', stats.unmatchedRows],
      ['完成率', (stats.progress * 100).toFixed(2) + '%'],
      ['异常条码种类', stats.unknownCodes],
      ['异常扫码次数', stats.unknownScans],
      ['说明', '“异常条码”指扫描到了、但台账编号列中不存在的编号；请人工复核标签或台账。']
    ];
    return {
      summaryHeaders: ['项目', '内容'],
      summary: summary,
      ledgerHeaders: headers.concat(extraNames),
      ledgerRows: full,
      unmatchedHeaders: headers.concat(extraNames),
      unmatchedRows: unmatched,
      unknownHeaders: ['识别编号', '扫码次数', '首次扫码时间', '最近扫码时间', '备注', '条码类型'],
      unknownRows: unknownRows
    };
  }

  function buildResultWorkbook(XLSX, state, now) {
    var data = buildExportData(state, now);
    var wb = XLSX.utils.book_new();
    var wsSummary = XLSX.utils.aoa_to_sheet([data.summaryHeaders].concat(data.summary));
    wsSummary['!cols'] = [{ wch: 18 }, { wch: 78 }];
    var wsLedger = XLSX.utils.aoa_to_sheet([data.ledgerHeaders].concat(data.ledgerRows));
    wsLedger['!cols'] = data.ledgerHeaders.map(function (h, idx) {
      var maxLen = String(h).length * 2;
      for (var r = 0; r < Math.min(data.ledgerRows.length, 80); r++) {
        maxLen = Math.max(maxLen, String(data.ledgerRows[r][idx] == null ? '' : data.ledgerRows[r][idx]).length * 1.6);
      }
      return { wch: Math.max(10, Math.min(36, Math.round(maxLen) + 2)) };
    });
    if (data.ledgerRows.length) wsLedger['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: data.ledgerRows.length, c: data.ledgerHeaders.length - 1 } }) };
    var wsUnmatched = XLSX.utils.aoa_to_sheet([data.unmatchedHeaders].concat(data.unmatchedRows));
    wsUnmatched['!cols'] = data.unmatchedHeaders.map(function (h) { return { wch: Math.max(10, Math.min(32, String(h).length * 2 + 2)) }; });
    if (data.unmatchedRows.length) wsUnmatched['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: data.unmatchedRows.length, c: data.unmatchedHeaders.length - 1 } }) };
    var wsUnknown = XLSX.utils.aoa_to_sheet([data.unknownHeaders].concat(data.unknownRows));
    wsUnknown['!cols'] = [{ wch: 24 }, { wch: 10 }, { wch: 22 }, { wch: 22 }, { wch: 20 }, { wch: 12 }];
    XLSX.utils.book_append_sheet(wb, wsSummary, '核对汇总');
    XLSX.utils.book_append_sheet(wb, wsLedger, '台账核对结果');
    XLSX.utils.book_append_sheet(wb, wsUnmatched, '未核对清单');
    XLSX.utils.book_append_sheet(wb, wsUnknown, '异常条码');
    return wb;
  }

  function exportFileName(now, ext) {
    return '资产核对结果_' + fileStamp(now) + '.' + (ext || 'xlsx');
  }

  function unknownCsv(state, now) {
    var data = buildExportData(state, now);
    var lines = [data.unknownHeaders].concat(data.unknownRows).map(function (row) {
      return row.map(function (cell) {
        var s = String(cell == null ? '' : cell);
        // 防止异常二维码内容被 Excel 当成公式执行（CSV 注入）；XLSX 写入时字符串单元格本身就是文本类型。
        if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
        return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      }).join(',');
    });
    // UTF-8 BOM，Excel 直接打开不乱码
    return '\ufeff' + lines.join('\r\n') + '\r\n';
  }

  return {
    APP_VERSION: APP_VERSION,
    UNDO_LIMIT: UNDO_LIMIT,
    normalizeCode: normalizeCode,
    normalizeHeader: normalizeHeader,
    toCellString: toCellString,
    detectHeaderRow: detectHeaderRow,
    parseSheetMatrix: parseSheetMatrix,
    chooseColumn: chooseColumn,
    autoMapColumns: autoMapColumns,
    buildLedger: buildLedger,
    buildPresetLedger: buildPresetLedger,
    searchPresets: searchPresets,
    createState: createState,
    isRecordMode: isRecordMode,
    getIndex: getIndex,
    rowsForCode: rowsForCode,
    recordScan: recordScan,
    undoLast: undoLast,
    toggleChecked: toggleChecked,
    removeRecord: removeRecord,
    getRecordStats: getRecordStats,
    getRecordList: getRecordList,
    filterRecords: filterRecords,
    recordExportFileName: recordExportFileName,
    buildRecordWorkbook: buildRecordWorkbook,
    recordCsv: recordCsv,
    getStats: getStats,
    getAuditStats: getAuditStats,
    getUncheckedList: getUncheckedList,
    buildAuditPayload: buildAuditPayload,
    filterRows: filterRows,
    getUnknownList: getUnknownList,
    buildExportData: buildExportData,
    buildResultWorkbook: buildResultWorkbook,
    exportFileName: exportFileName,
    unknownCsv: unknownCsv,
    formatDateTime: formatDateTime,
    formatClock: formatClock,
    fileStamp: fileStamp
  };
});
