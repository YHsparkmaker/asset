/*
 * 从责任书工作簿生成内置导入预设（public/presets-data.js）。
 * 用法：node scripts/make-presets.mjs <工作簿路径>
 * 约定：每个工作表第 1 行为标题、第 2 行为表头（含“资产编码”），表尾为签字栏和说明。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const XLSX = require('xlsx');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const src = process.argv[2];
if (!src) {
  console.error('用法：node scripts/make-presets.mjs <工作簿路径>');
  process.exit(2);
}

const wb = XLSX.readFile(src);
const headers = ['序号', '资产编码', '资产名称', '规格型号', '数量', '使用人', '资产状况', '备注'];
const sheets = [];
let totalRows = 0;
for (const name of wb.SheetNames) {
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '', raw: false });
  let headerRow = rows.findIndex((r) => r.some((c) => String(c).replace(/\s+/g, '').includes('资产编码')));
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

const preset = {
  id: 'gaoer-responsibility-20261221',
  title: '高二责任书 12.21',
  description: '高二年级 38 个区域资产责任书（2026-12-21 版），可按全部区域或单个班级/办公室导入核对',
  sourceName: '高二责任书12.21(1).xls',
  headers,
  sheets
};
const out = '/* 自动生成：scripts/make-presets.mjs，请勿手改 */\nwindow.ASSET_IMPORT_PRESETS = ' + JSON.stringify([preset]) + ';\n';
const target = path.join(root, 'public', 'presets-data.js');
await fs.writeFile(target, out, 'utf8');
console.log(`已生成 ${path.relative(root, target)}：${sheets.length} 个工作表，${totalRows} 条资产，${(Buffer.byteLength(out, 'utf8') / 1024).toFixed(1)} KB`);
