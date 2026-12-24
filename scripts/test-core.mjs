import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const XLSX = require('xlsx');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const moduleShim = { exports: {} };
new Function('module', 'exports', fs.readFileSync(path.join(root, 'src', 'core.js'), 'utf8'))(moduleShim, moduleShim.exports);
const Core = moduleShim.exports;

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (err) { console.error('  ✗ ' + name + '\n    ' + (err && err.stack || err)); process.exitCode = 1; }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }
function eq(a, b, msg) { if (a !== b) throw new Error((msg || 'not equal') + ': ' + JSON.stringify(a) + ' !== ' + JSON.stringify(b)); }

console.log('\n资产盘点助手 · 核心逻辑测试');

test('编号规范化：保留前导零、去空格、全角转半角、忽略大小写', () => {
  eq(Core.normalizeCode(' １００３ 050268 '), '1003050268');
  eq(Core.normalizeCode('00120'), '00120');
  eq(Core.normalizeCode(" 'a-001 ' "), 'A-001');
  eq(Core.normalizeCode('SN\tA 12'), 'SNA12');
  eq(Core.normalizeCode(''), '');
  eq(Core.normalizeCode(null), '');
});

test('自动定位表头：跳过标题行和空行', () => {
  const matrix = [
    ['焦作市宇华实验学校固定资产台账'],
    [],
    ['序号', '资产编号', '资产名称', '规格型号', '管理部门', '存放地点', '购置日期'],
    [1, '1003050268', '电脑显示屏', 'AOC 24E2H/WW', '德育处', '综合楼109', '2023-09-01']
  ];
  eq(Core.detectHeaderRow(matrix), 2);
});

test('自动识别编号/名称/型号/部门/地点列', () => {
  const parsed = Core.parseSheetMatrix([
    ['序号', '资产编号', '资产名称', '规格型号', '管理部门', '存放地点', '购置日期'],
    ['1', '1003050268', '电脑显示屏', 'AOC 24E2H/WW', '德育处', '综合楼109', '2023-09-01'],
    ['2', '1003047181', '网络交换机', '华为W626E', '德育处', '综合楼109', '2022-08-20']
  ], 0);
  const map = Core.autoMapColumns(parsed.headers, parsed.rows);
  eq(map.code, 1); eq(map.name, 2); eq(map.model, 3); eq(map.department, 4); eq(map.location, 5);
});

test('无表头时按内容选择最像编号的一列，并可手动指定无表头', () => {
  const matrix = [
    ['1', '1003050268', '电脑显示屏'],
    ['2', '1003047181', '网络交换机'],
    ['3', '1003050269', '教师办公电脑']
  ];
  const parsed = Core.parseSheetMatrix(matrix, -1);
  eq(parsed.headers[0], '列A');
  eq(parsed.rows.length, 3);
  eq(Core.autoMapColumns(parsed.headers, parsed.rows).code, 1);
});

test('构建台账：空编号行忽略、保留原始行号、重复编号两份都保留', () => {
  const parsed = Core.parseSheetMatrix([
    ['资产编号', '资产名称', '存放地点'],
    ['00120', '电脑', '机房'],
    ['', '小计', ''],
    ['00120', '电脑', '机房'],
    ['A-001', '打印机', '办公室']
  ], 0);
  const ledger = Core.buildLedger(parsed, { codeCol: 0, mapping: { name: 1, location: 2 }, fileName: 'test.xlsx', sheetName: 'Sheet1' });
  eq(ledger.rows.length, 3);
  eq(ledger.skippedRows, 1);
  eq(ledger.rows[0].code, '00120');
  eq(ledger.rows[0].rowNo, 2);
  eq(ledger.rows[1].rowNo, 4);
  eq(ledger.rows[2].code, 'A-001');
  eq(ledger.headers[2], '存放地点');
});

const ledger = (() => {
  const parsed = Core.parseSheetMatrix([
    ['资产编号', '资产名称', '规格型号', '管理部门', '存放地点'],
    ['1003050268', '电脑显示屏', 'AOC 24E2H/WW', '德育处', '综合楼109学生社团1'],
    ['1003047181', '网络交换机', '华为 W626E', '德育处', '综合楼109'],
    ['1003050269', '教师办公电脑', '联想启天 M450', '教务处', '综合楼203'],
    ['1003050270', '激光打印机', '惠普 1108', '教务处', '综合楼203'],
    ['00120', '前导零设备', '测试型号', '总务处', '仓库'],
    ['1003050271', '重复编号设备', '重复型号', '总务处', '仓库'],
    ['1003050271', '重复编号设备B', '重复型号B', '总务处', '仓库']
  ], 0);
  return Core.buildLedger(parsed, { codeCol: 0, mapping: { name: 1, model: 2, department: 3, location: 4 }, fileName: '台账.xlsx', sheetName: 'Sheet1' });
})();

test('扫码状态机：首次匹配 / 重复扫描 / 未知异常', () => {
  const s = Core.createState(ledger);
  let r = Core.recordScan(s, '1003050268', { now: new Date('2026-12-23T10:00:00+08:00').getTime(), source: 'camera' });
  eq(r.ok, true); eq(r.result.kind, 'match'); eq(r.result.count, 1);
  r = Core.recordScan(s, '1003050268', { now: new Date('2026-12-23T10:00:05+08:00').getTime(), source: 'camera' });
  eq(r.result.kind, 'duplicate'); eq(r.result.count, 2);
  eq(s.scans['1003050268'].count, 2);
  r = Core.recordScan(s, '9999999999', { now: 1000, source: 'photo' });
  eq(r.result.kind, 'unknown'); eq(r.result.isNew, true);
  r = Core.recordScan(s, '9999999999', { now: 2000, source: 'photo' });
  eq(r.result.kind, 'unknown'); eq(r.result.isNew, false); eq(s.unknown['9999999999'].count, 2);
  const st = Core.getStats(s);
  eq(st.total, 7); eq(st.uniqueCodes, 6); eq(st.matchedRows, 1); eq(st.unmatchedRows, 6);
  eq(st.unknownCodes, 1); eq(st.unknownScans, 2); eq(st.duplicateRowCount, 1);
});

test('前导零编号、重复台账编号匹配与统计', () => {
  const s = Core.createState(ledger);
  Core.recordScan(s, '00120', { now: 100 });
  let st = Core.getStats(s);
  eq(st.matchedRows, 1);
  Core.recordScan(s, ' 00120 ', { now: 200 });
  eq(s.scans['00120'].count, 2);
  Core.recordScan(s, '1003050271', { now: 300 });
  st = Core.getStats(s);
  eq(st.matchedRows, 3, '重复编号的两行台账都应计入已核对');
  eq(Core.rowsForCode(s, '1003050271').length, 2);
  eq(s.scans['1003050271'].count, 1);
  Core.recordScan(s, '1003050271', { now: 400 });
  const data = Core.buildExportData(s, 123456789);
  const row00120 = data.ledgerRows.find(r => r[0] === '00120');
  eq(row00120[5], '已核对'); eq(row00120[6], 2);
  const rowDup = data.ledgerRows.find(r => r[0] === '1003050271');
  assert(rowDup[9].includes('重复编号') && rowDup[9].includes('重复扫码'), '核对备注应提示重复编号和重复扫码');
});

test('撤销栈：首次匹配、重复扫描、异常、手工标记都可正确回退', () => {
  const s = Core.createState(ledger);
  Core.recordScan(s, '1003050268', { now: 100 });
  Core.recordScan(s, '1003050268', { now: 200 });
  Core.recordScan(s, 'BAD-001', { now: 300 });
  Core.recordScan(s, 'BAD-001', { now: 400 });
  eq(s.undoStack.length, 4);
  Core.undoLast(s);
  eq(s.unknown['BAD-001'].count, 1);
  Core.undoLast(s);
  eq(s.unknown['BAD-001'], undefined);
  Core.undoLast(s);
  eq(s.scans['1003050268'].count, 1);
  Core.undoLast(s);
  eq(s.scans['1003050268'], undefined);
  eq(s.lastResult, null);
  eq(Core.undoLast(s).ok, false);

  const r = Core.toggleChecked(s, '1003050269', 500);
  eq(r.ok, true); eq(r.checked, true); eq(s.scans['1003050269'].manual, true);
  const st = Core.getStats(s);
  eq(st.matchedRows, 1);
  const r2 = Core.toggleChecked(s, '1003050269', 600);
  eq(r2.checked, false); eq(s.scans['1003050269'], undefined);
  Core.undoLast(s);
  eq(s.scans['1003050269'].manual, true);
  Core.undoLast(s);
  eq(s.scans['1003050269'], undefined);
});

test('搜索与筛选', () => {
  const s = Core.createState(ledger);
  Core.recordScan(s, '1003047181', { now: 100 });
  eq(Core.filterRows(s, '交换机', 'all').length, 1);
  eq(Core.filterRows(s, '1003050269', 'all').length, 1);
  eq(Core.filterRows(s, '综合楼203', 'all').length, 2);
  eq(Core.filterRows(s, '', 'checked').length, 1);
  eq(Core.filterRows(s, '', 'unchecked').length, 6);
  eq(Core.filterRows(s, '不存在', 'all').length, 0);
});

test('导出数据：4 个工作表结构、未核对清单、异常清单、CSV BOM 与转义', () => {
  const s = Core.createState(ledger);
  Core.recordScan(s, '1003050268', { now: 1766460000000, source: 'photo' });
  Core.recordScan(s, 'UNKNOWN,"001', { now: 1766460001000, source: 'manual' });
  const wb = Core.buildResultWorkbook(XLSX, s, 1766460010000);
  eq(wb.SheetNames.join(','), '核对汇总,台账核对结果,未核对清单,异常条码');
  const full = XLSX.utils.sheet_to_json(wb.Sheets['台账核对结果'], { header: 1 });
  eq(full[0].slice(-5).join('|'), '核对状态|扫码次数|首次核对时间|最近核对时间|核对备注');
  const matched = full.find(r => r[0] === '1003050268');
  eq(matched[5], '已核对'); eq(String(matched[6]), '1');
  const unmatched = XLSX.utils.sheet_to_json(wb.Sheets['未核对清单'], { header: 1 });
  eq(unmatched.length, 1 + 6);
  const unknown = XLSX.utils.sheet_to_json(wb.Sheets['异常条码'], { header: 1 });
  eq(unknown.length, 2); eq(unknown[1][0], 'UNKNOWN,"001'); eq(unknown[1][4], '台账中未找到');
  const csv = Core.unknownCsv(s, 1766460010000);
  assert(csv.charCodeAt(0) === 0xfeff, 'CSV 应包含 UTF-8 BOM');
  assert(csv.includes('"UNKNOWN,""001"'), 'CSV 应正确转义双引号');
  assert(Core.exportFileName(1766460010000, 'xlsx').startsWith('资产核对结果_'));
});

test('导出列名冲突时自动追加后缀', () => {
  const parsed = Core.parseSheetMatrix([['资产编号', '核对状态', '资产名称'], ['1003050268', '在用', '电脑']], 0);
  const l = Core.buildLedger(parsed, { codeCol: 0, mapping: { name: 2 } });
  const s = Core.createState(l);
  const data = Core.buildExportData(s, 1766460010000);
  assert(data.ledgerHeaders.includes('核对状态') && data.ledgerHeaders.includes('核对状态(2)'), '系统追加列应避免重名');
  eq(data.ledgerRows[0][1], '在用', '原“核对状态”列内容应完整保留');
  eq(data.ledgerRows[0][3], '未核对', '系统核对状态应写入新增列');
});

test('异常 CSV 对以 = + - @ 开头的内容加前缀，避免 Excel 公式注入', () => {
  const s = Core.createState(ledger);
  Core.recordScan(s, '=1+1', { now: 100 });
  const csv = Core.unknownCsv(s, 200);
  assert(csv.includes("'=1+1"), 'CSV 应以单引号前缀阻止公式执行');
});

test('导入预设：全部区域/单个区域可切换，责任区域与使用人列映射正确', () => {
  const preset = {
    id: 'p1', title: '测试责任书', sourceName: 'test.xls',
    headers: ['序号', '资产编码', '资产名称', '规格型号', '数量', '使用人', '资产状况', '备注'],
    sheets: [
      { name: '401教室', rows: [
        ['1', '00120', '课桌', '木质', '1', '张老师', '', ''],
        ['2', 'ABC-1', '讲台', '钢制', '1', '张老师', '', ''],
        ['3', '', '空编号行', '', '', '', '', '']
      ] },
      { name: '403办公室', rows: [
        ['1', '1003050268', '电脑', 'X1', '1', '李老师', '', '']
      ] }
    ]
  };
  const all = Core.buildPresetLedger(preset, '__all__');
  eq(all.headers.length, 9);
  eq(all.headers[8], '责任区域');
  eq(all.rows.length, 3);
  eq(all.rows[0].code, '00120');
  eq(all.rows[0].cells[8], '401教室');
  eq(all.rows[2].cells[8], '403办公室');
  eq(all.skippedRows, 1);
  eq(all.mapping.code, 1); eq(all.mapping.name, 2); eq(all.mapping.model, 3);
  eq(all.mapping.department, 5); eq(all.mapping.location, 8);
  const one = Core.buildPresetLedger(preset, '403办公室');
  eq(one.rows.length, 1);
  eq(one.rows[0].cells[5], '李老师');
  eq(one.rows[0].cells[8], '403办公室');
  eq(one.sheetName, '403办公室');
  assert(one.fileName.includes('测试责任书'));
  const s = Core.createState(all);
  const r = Core.recordScan(s, '1003050268', { now: 1 });
  eq(r.result.kind, 'match');
  const d = Core.buildExportData(s, 1000);
  assert(d.ledgerHeaders.includes('责任区域') && d.ledgerHeaders.includes('使用人'));
  let threw = false;
  try { Core.buildPresetLedger(preset, '不存在的区域'); } catch (e) { threw = true; }
  eq(threw, true, '不存在的范围应报错');
});

test('预设搜索：按预设标题/年级/区域名筛选，多关键词同时命中，无结果显示空', () => {
  const presets = [
    { id: 'g2', title: '高二责任书 12.21', gradeName: '高二年级', sourceName: '高二责任书12.21(1).xls', description: '高二年级 3 个区域资产责任书', sheets: [
      { name: '教学楼401-402高二1班', rows: [] }, { name: '教学楼403高二办公室1', rows: [] }, { name: '3号教学楼走廊', rows: [] }
    ] },
    { id: 'g3', title: '高三责任书 12.21', gradeName: '高三年级', sourceName: '高三责任书12.21.xls', description: '高三年级 3 个区域资产责任书', sheets: [
      { name: '教学楼101-102高三1班', rows: [] }, { name: '教学楼103高三办公室1', rows: [] }, { name: '一楼厢房大厅', rows: [] }
    ] }
  ];
  let r = Core.searchPresets(presets, '');
  eq(r.length, 2);
  eq(r[0].titleMatch, true);
  eq(r[0].scopes.length, 3, '空搜索应返回全部区域');
  r = Core.searchPresets(presets, '高三');
  eq(r.length, 1);
  eq(r[0].preset.id, 'g3');
  eq(r[0].titleMatch, true, '年级命中标题应可整份导入');
  eq(r[0].scopes.length, 2, '名称含“高三”的区域命中 2 个，不含的如“一楼厢房大厅”不命中');
  r = Core.searchPresets(presets, '办公室');
  eq(r.length, 2);
  eq(r[0].titleMatch, false, '仅描述里出现“办公室”不应视为整份命中');
  eq(r[1].titleMatch, false);
  eq(r[0].scopes.join(','), '教学楼403高二办公室1');
  eq(r[1].scopes.join(','), '教学楼103高三办公室1');
  r = Core.searchPresets(presets, '高三 办公室');
  eq(r.length, 1);
  eq(r[0].titleMatch, false, '区域限定后不应整份导入');
  eq(r[0].scopes.join(','), '教学楼103高三办公室1');
  r = Core.searchPresets(presets, '12.21');
  eq(r.length, 2);
  eq(r[0].titleMatch && r[1].titleMatch, true);
  r = Core.searchPresets(presets, '走廊');
  eq(r.length, 1);
  eq(r[0].preset.id, 'g2');
  eq(r[0].scopes.join(','), '3号教学楼走廊');
  eq(Core.searchPresets(presets, '不存在的关键词').length, 0);
});

test('记录模式：未导入台账直接记录编号，重复只累计次数，不产生异常', () => {
  const s = Core.createState(null);
  eq(Core.isRecordMode(s), true);
  let r = Core.recordScan(s, ' 1003050268 ', { now: 1000, source: 'photo', format: 'code_128' });
  eq(r.ok, true);
  eq(r.result.kind, 'match');
  eq(r.result.count, 1);
  eq(s.lastResult.kind, 'match');
  r = Core.recordScan(s, '1003050268', { now: 2000, source: 'manual' });
  eq(r.result.kind, 'duplicate');
  eq(r.result.count, 2);
  eq(Core.recordScan(s, 'BAD-001', { now: 3000 }).result.kind, 'match');
  eq(Object.keys(s.unknown).length, 0, '记录模式不应把编号记成异常条码');
  const stats = Core.getRecordStats(s);
  eq(stats.records, 2);
  eq(stats.scanTotal, 3);
  eq(stats.duplicateScans, 1);
  eq(Core.getRecordList(s).length, 2);
  eq(Core.filterRecords(s, 'bad').length, 1);
  eq(Core.filterRecords(s, 'code_128').length, 1);
});

test('记录模式：撤销、删除与清空记录均可回退；导出结构与 CSV', () => {
  const s = Core.createState();
  Core.recordScan(s, '1003050268', { now: 1000, source: 'photo', format: 'code_128' });
  Core.recordScan(s, '1003050268', { now: 2000, source: 'manual' });
  Core.recordScan(s, '=1+1', { now: 3000, source: 'manual' });
  Core.undoLast(s);
  eq(s.scans['=1+1'], undefined);
  eq(s.scans['1003050268'].count, 2);
  const removed = Core.removeRecord(s, '1003050268');
  eq(removed.ok, true);
  eq(s.scans['1003050268'], undefined);
  eq(Core.undoLast(s).ok, true);
  eq(s.scans['1003050268'].count, 2);
  const wb = Core.buildRecordWorkbook(XLSX, s, 1766460010000);
  eq(wb.SheetNames.join(','), '记录汇总,扫码记录');
  const rows = XLSX.utils.sheet_to_json(wb.Sheets['扫码记录'], { header: 1 });
  eq(rows[0].join('|'), '序号|资产编号|扫码次数|首次记录时间|最近记录时间|条码类型|最近来源');
  eq(rows[1][1], '1003050268');
  eq(String(rows[1][2]), '2');
  eq(rows[1][6], 'manual');
  const csv = Core.recordCsv(Object.assign(Core.createState(), { scans: { '=SUM(A1)': { count: 1, firstAt: 1000, lastAt: 1000, format: '', source: 'manual' } } }), 2000);
  assert(csv.charCodeAt(0) === 0xfeff, '记录 CSV 应包含 UTF-8 BOM');
  assert(csv.includes("'=SUM(A1)"), '记录 CSV 应对公式开头编号加单引号');
  assert(Core.recordExportFileName(1766460010000, 'xlsx').startsWith('资产扫码记录_'));
});

test('核对证明统计：来源分类（扫码/手动/手工标记/旧版）、异常情况与可签发', () => {
  const s = Core.createState(ledger);
  const empty = Core.buildAuditPayload(s, { issuedAt: 1000, docId: 'AC-EMPTY' });
  eq(empty.result.completed, false, '未核对也应允许生成证明摘要');
  eq(empty.result.matchedRows, 0); eq(empty.result.unmatchedRows, 7); eq(empty.result.completionPct, 0);
  eq(empty.anomalies.totalCount, 7); eq(empty.anomalies.uncheckedCount, 7); eq(empty.anomalies.uncheckedCodes, 6);
  eq(empty.anomalies.codeCount, 0); eq(empty.anomalies.uncheckedList.length, 7);
  eq(empty.anomalies.uncheckedList[0].code, '1003050268');
  eq(empty.anomalies.uncheckedList[0].name, '电脑显示屏');
  eq(empty.anomalies.uncheckedList[0].department, '德育处');
  eq(empty.anomalies.uncheckedList[0].location, '综合楼109学生社团1');
  eq(empty.anomalies.uncheckedTruncated, false);
  Core.recordScan(s, '1003050268', { now: 100, source: 'camera' });
  Core.recordScan(s, '1003050268', { now: 200, source: 'camera' });
  Core.recordScan(s, '1003047181', { now: 300, source: 'photo' });
  Core.recordScan(s, '1003050269', { now: 400, source: 'manual' });
  Core.recordScan(s, '1003050270', { now: 500, source: 'manual' });
  Core.recordScan(s, 'BAD-001', { now: 600, source: 'manual' });
  Core.toggleChecked(s, '00120', 700);
  Core.recordScan(s, '1003050271', { now: 800, source: 'manual' });
  const a = Core.getAuditStats(s);
  eq(a.complete, true);
  eq(a.matchedRows, 7);
  eq(a.unmatchedRows, 0);
  eq(a.matchedCodes, 6, '重复编号两行共用 1 个已核对编号');
  eq(a.cameraEvents, 2); eq(a.photoEvents, 1); eq(a.scanEvents, 3); eq(a.scanCodes, 2);
  eq(a.manualEvents, 3); eq(a.manualCodes, 3);
  eq(a.toggleEvents, 1); eq(a.toggleCodes, 1);
  eq(a.legacyEvents, 0);
  eq(a.unknownCodes, 1); eq(a.unknownScans, 1);
  eq(a.duplicateEvents, 1);
  const p = Core.buildAuditPayload(s, { issuedAt: 1766460000000, docId: 'AC-TEST-1', issuer: '签发主体', signingService: '在线签发', operator: '张老师' });
  eq(p.schema, 'asset-check-audit/v1');
  eq(p.docId, 'AC-TEST-1');
  eq(p.ledger.total, 7);
  eq(p.result.matchedRows, 7); eq(p.result.unmatchedRows, 0); eq(p.result.completed, true); eq(p.result.completionPct, 100);
  eq(p.sources.scanCodes, 2); eq(p.sources.scanEvents, 3);
  eq(p.sources.manualCodes, 3); eq(p.sources.manualEvents, 3);
  eq(p.sources.toggleCodes, 1); eq(p.sources.toggleEvents, 1);
  eq(p.anomalies.codeCount, 1); eq(p.anomalies.scanCount, 1); eq(p.anomalies.list[0].code, 'BAD-001');
  eq(p.anomalies.totalCount, 1); eq(p.anomalies.uncheckedCount, 0); eq(p.anomalies.uncheckedCodes, 0);
  eq(p.anomalies.uncheckedList.length, 0); eq(p.anomalies.uncheckedTruncated, false);
  eq(p.operator, '张老师');

  // 重复拍照后再撤销：来源计数与重复次数恢复
  Core.recordScan(s, '1003047181', { now: 900, source: 'photo' });
  eq(s.scans['1003047181'].sources.photo, 2);
  eq(Core.getAuditStats(s).photoEvents, 2);
  Core.undoLast(s);
  eq(s.scans['1003047181'].sources.photo, 1);
  eq(Core.getAuditStats(s).photoEvents, 1);
  eq(Core.getAuditStats(s).duplicateEvents, 1);
  // 撤销手工标记：manual-off 恢复后计入手工标记
  Core.toggleChecked(s, '00120', 1000);
  eq(Core.getAuditStats(s).complete, false);
  Core.undoLast(s);
  eq(Core.getAuditStats(s).toggleCodes, 1);
  eq(Core.getAuditStats(s).complete, true);

  // 旧版记录（无 sources 字段）：普通记录归为“未区分来源”，manual 归为手工标记
  const legacy = Core.createState(ledger);
  legacy.scans['1003050268'] = { count: 2, firstAt: 1, lastAt: 2, format: '' };
  legacy.scans['1003050271'] = { count: 1, firstAt: 1, lastAt: 2, format: '' };
  legacy.scans['1003047181'] = { count: 1, firstAt: 1, lastAt: 2, format: '', manual: true };
  const la = Core.getAuditStats(legacy);
  eq(la.legacyEvents, 3); eq(la.legacyCodes, 2);
  eq(la.toggleEvents, 1); eq(la.toggleCodes, 1);
  eq(la.scanEvents, 0);
});

test('核对证明：部分核对时可签发，未核对（未登记）资产按异常情况列示并支持清单截断', () => {
  const s = Core.createState(ledger);
  Core.recordScan(s, '1003050268', { now: 100, source: 'photo' });
  Core.recordScan(s, '1003050271', { now: 200, source: 'manual' });
  Core.recordScan(s, 'GHOST-1', { now: 300, source: 'camera' });
  Core.recordScan(s, 'GHOST-1', { now: 400, source: 'camera' });
  const a = Core.getAuditStats(s);
  eq(a.matchedRows, 3); eq(a.unmatchedRows, 4); eq(a.unmatchedCodes, 4);
  eq(a.complete, false); eq(a.anomalyCount, 5);
  const p = Core.buildAuditPayload(s, { issuedAt: 1766460000000, docId: 'AC-PARTIAL', operator: '王老师' });
  eq(p.result.completed, false);
  eq(p.result.matchedRows, 3); eq(p.result.unmatchedRows, 4); eq(p.result.completionPct, 42.86);
  eq(p.anomalies.totalCount, 5); eq(p.anomalies.uncheckedCount, 4); eq(p.anomalies.uncheckedCodes, 4);
  eq(p.anomalies.codeCount, 1); eq(p.anomalies.scanCount, 2);
  eq(p.anomalies.uncheckedList.map(x => x.code).join(','), '1003047181,1003050269,1003050270,00120');
  eq(p.anomalies.uncheckedList[0].name, '网络交换机');
  eq(p.anomalies.list[0].code, 'GHOST-1');

  const parsed = Core.parseSheetMatrix([['资产编号', '资产名称']].concat(
    Array.from({ length: 210 }, (_, i) => ['B' + String(i + 1).padStart(4, '0'), '资产' + (i + 1)])
  ), 0);
  const big = Core.buildLedger(parsed, { codeCol: 0, mapping: { name: 1 }, fileName: 'big.xlsx', sheetName: 'Sheet1' });
  const bs = Core.createState(big);
  for (let i = 0; i < 205; i++) Core.recordScan(bs, 'X' + i, { now: i, source: 'manual' });
  const bp = Core.buildAuditPayload(bs, { issuedAt: 1766460000000, docId: 'AC-BIG' });
  eq(bp.result.matchedRows, 0); eq(bp.result.unmatchedRows, 210); eq(bp.result.completed, false);
  eq(bp.anomalies.uncheckedList.length, 200); eq(bp.anomalies.uncheckedCount, 210); eq(bp.anomalies.uncheckedTruncated, true);
  eq(bp.anomalies.codeCount, 205); eq(bp.anomalies.list.length, 200); eq(bp.anomalies.truncated, true);
  eq(bp.anomalies.totalCount, 415);
});

test('性能：台账 5000 行时记录 2000 次扫码并统计', () => {
  const rows = [['资产编号', '资产名称', '存放地点']];
  for (let i = 0; i < 5000; i++) rows.push([String(1000000000 + i), '设备' + i, '综合楼' + (i % 50)]);
  const parsed = Core.parseSheetMatrix(rows, 0);
  const l = Core.buildLedger(parsed, { codeCol: 0, mapping: { name: 1, location: 2 } });
  const s = Core.createState(l);
  const t0 = performance.now();
  for (let i = 0; i < 2000; i++) Core.recordScan(s, String(1000000000 + (i % 1700)), { now: 1000 + i });
  const stats = Core.getStats(s);
  const ms = performance.now() - t0;
  eq(stats.matchedRows, 1700);
  eq(stats.total, 5000);
  assert(ms < 1500, '核心记录 2000 次耗时过长: ' + ms.toFixed(0) + 'ms');
  console.log('    （5000 行台账 / 2000 次扫码核心处理耗时 ' + ms.toFixed(1) + ' ms）');
});

if (!process.exitCode) console.log('\n全部核心测试通过：' + passed + ' 项\n');
