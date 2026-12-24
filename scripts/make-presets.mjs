/*
 * 从责任书工作簿生成内置导入预设（public/presets-data.js）。
 * 用法：node scripts/make-presets.mjs <工作簿路径> [<工作簿路径> ...]
 * 约定：文件名形如 “高一责任书12.21.xls”“高二责任书12.21(1).xls”“高三责任书12.21.xls”；
 *       每个工作表第 1 行为标题、第 2 行为表头（含“资产编码”），表尾为签字栏和说明。
 * 传入顺序即预设展示顺序；重复传入同一文件只会生成一次。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const XLSX = require('xlsx');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const sources = process.argv.slice(2);
if (!sources.length) {
  console.error('用法：node scripts/make-presets.mjs <工作簿路径> [<工作簿路径> ...]');
  process.exit(2);
}

const headers = ['序号', '资产编码', '资产名称', '规格型号', '数量', '使用人', '资产状况', '备注'];
const GRADE_INFO = {
  '高一': { key: 'gaoyi', name: '高一年级' },
  '高二': { key: 'gaoer', name: '高二年级' },
  '高三': { key: 'gaosan', name: '高三年级' }
};

function describeSource(file) {
  const base = path.basename(file);
  const m = base.match(/^(高[一二三])责任书(\d{1,2})\.(\d{1,2})(?:\([^)]*\))?\.xlsx?$/i);
  if (!m) throw new Error(`无法从文件名识别预设信息：${base}（应形如“高二责任书12.21(1).xls”）`);
  const grade = m[1];
  const mm = String(Number(m[2])).padStart(2, '0');
  const dd = String(Number(m[3])).padStart(2, '0');
  const year = new Date().getFullYear();
  const info = GRADE_INFO[grade];
  return {
    id: `${info.key}-responsibility-${year}${mm}${dd}`,
    title: `${grade}责任书 ${Number(m[2])}.${Number(m[3])}`,
    grade,
    gradeName: info.name,
    dateText: `${year}-${mm}-${dd}`,
    sourceName: base,
    file
  };
}

function readPreset(file, meta) {
  const wb = XLSX.readFile(file);
  const sheets = [];
  let totalRows = 0;
  for (const name of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '', raw: false });
    const headerRow = rows.findIndex((r) => r.some((c) => String(c).replace(/\s+/g, '').includes('资产编码')));
    if (headerRow < 0) continue;
    if (rows.length <= headerRow + 1) continue;
    // 以工作簿实际表头顺序为准，兼容列顺序略有差异的工作表
    const actual = rows[headerRow].map((c) => String(c || '').trim());
    const col = (label) => actual.indexOf(label);
    const codeIdx = col('资产编码');
    if (codeIdx < 0) continue;
    const data = [];
    for (let i = headerRow + 1; i < rows.length; i++) {
      const r = rows[i] || [];
      const first = String(r[0] == null ? '' : r[0]).trim();
      if (/^(使用人签字|部门二级资产管理员|总务处资产管理员|注[：:])/.test(first)) break;
      const code = String(r[codeIdx] == null ? '' : r[codeIdx]).replace(/\s+/g, '').trim();
      if (!code) continue;
      data.push(headers.map((h) => {
        const idx = col(h);
        return idx >= 0 ? String(r[idx] == null ? '' : r[idx]).trim() : '';
      }));
    }
    if (!data.length) continue;
    sheets.push({ name, rows: data });
    totalRows += data.length;
  }
  if (!sheets.length) throw new Error(`${meta.sourceName} 中没有找到可导入的工作表`);
  return {
    id: meta.id,
    title: meta.title,
    description: `${meta.gradeName} ${sheets.length} 个区域资产责任书（${meta.dateText} 版），可按全部区域或单个班级/办公室导入核对`,
    sourceName: meta.sourceName,
    headers,
    sheets
  };
}

const GRADE_ORDER = { '高一': 1, '高二': 2, '高三': 3 };
const seen = new Set();
const metas = sources.map(describeSource).filter((meta) => {
  if (seen.has(meta.id)) return false;
  seen.add(meta.id);
  return true;
}).sort((a, b) => (GRADE_ORDER[a.grade] - GRADE_ORDER[b.grade]) || a.id.localeCompare(b.id));
const presets = metas.map((meta) => readPreset(meta.file, meta));

const out = '/* 自动生成：scripts/make-presets.mjs，请勿手改 */\nwindow.ASSET_IMPORT_PRESETS = ' + JSON.stringify(presets) + ';\n';
const target = path.join(root, 'public', 'presets-data.js');
await fs.writeFile(target, out, 'utf8');
for (const p of presets) {
  const rows = p.sheets.reduce((sum, s) => sum + s.rows.length, 0);
  console.log(`· ${p.title}（${p.id}）：${p.sheets.length} 个区域，${rows} 条资产`);
}
console.log(`已生成 ${path.relative(root, target)}：${presets.length} 个预设，${(Buffer.byteLength(out, 'utf8') / 1024).toFixed(1)} KB`);
