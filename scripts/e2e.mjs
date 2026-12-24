import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { createFakeCameraY4M } from './make-fake-camera.mjs';

const require = createRequire(import.meta.url);
const XLSX = require('xlsx');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const shotDir = path.join(root, 'screenshots');
await fsp.mkdir(shotDir, { recursive: true });

function findBrowser() {
  const list = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe'
  ].filter(Boolean);
  for (const p of list) if (fs.existsSync(p)) return p;
  throw new Error('未找到 Chrome 或 Edge，可通过环境变量 CHROME_PATH 指定浏览器路径');
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '0.0.0.0', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}
async function waitForServer(port, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/healthz`);
      if (r.ok) return true;
    } catch (e) {}
    await new Promise(r => setTimeout(r, 100));
  }
  return false;
}
function lanAddress() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const n of nets[name] || []) if (n.family === 'IPv4' && !n.internal) return n.address;
  }
  return null;
}

let passed = 0;
const failures = [];
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }
function eq(a, b, msg) { if (a !== b) throw new Error((msg || 'not equal') + ': ' + JSON.stringify(a) + ' !== ' + JSON.stringify(b)); }
async function check(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  } catch (err) {
    failures.push({ name, err });
    console.error(`  ✗ ${name}\n    ${err && err.stack || err}`);
  }
}
function trackErrors(page) {
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console.error: ' + m.text()); });
  return errors;
}
async function waitPhotoIdle(page) {
  await page.waitForFunction(() => document.querySelector('#photoBusy').hidden && !document.querySelector('#btnPhoto').disabled, null, { timeout: 60000 });
}
async function uploadPhoto(page, file) {
  await page.locator('#photoInput').setInputFiles(file);
  await waitPhotoIdle(page);
  await page.waitForTimeout(80);
}

const browserPath = findBrowser();
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
// 启动本地“在线签发服务”供端到端测试（真实 RSA-2048 + X.509 + PKCS#7）
const signPort = await freePort();
const signOrigin = `http://127.0.0.1:${signPort}`;
const E2E_PASSCODE = 'e2e-sign-passcode-2026-xyz';
const signDataDir = path.join(os.tmpdir(), 'asset-sign-e2e-' + process.pid);
await fsp.rm(signDataDir, { recursive: true, force: true });
const signServer = spawn(process.execPath, [path.join(root, 'sign-service', 'server.mjs')], {
  cwd: root,
  env: { ...process.env, PORT: String(signPort), HOST: '127.0.0.1', DATA_DIR: signDataDir, SIGN_ORG: '星火智造', SIGN_CN: '星火智造', SIGN_PASSCODE: E2E_PASSCODE },
  stdio: ['ignore', 'pipe', 'pipe']
});
let signServerLog = '';
signServer.stdout.on('data', d => { signServerLog += d.toString(); });
signServer.stderr.on('data', d => { signServerLog += d.toString(); });
let signReady = false;
for (let i = 0; i < 100; i++) {
  try {
    const r = await fetch(signOrigin + '/api/health');
    if (r.ok) { const j = await r.json(); if (j.ok) { signReady = true; break; } }
  } catch (e) {}
  await new Promise(r => setTimeout(r, 100));
}
if (!signReady) { console.error('在线签发测试服务启动失败：\n' + signServerLog); signServer.kill(); process.exit(1); }
const server = spawn(process.execPath, [path.join(root, 'server.mjs')], {
  cwd: root, env: { ...process.env, PORT: String(port), HOST: '0.0.0.0', ASSET_SIGN_ORIGIN: signOrigin }, stdio: ['ignore', 'pipe', 'pipe']
});
let serverLog = '';
server.stdout.on('data', d => { serverLog += d.toString(); });
server.stderr.on('data', d => { serverLog += d.toString(); });
const ready = await waitForServer(port);
if (!ready) { console.error('本地服务启动失败：\n' + serverLog); server.kill(); process.exit(1); }
const y4m = path.join(os.tmpdir(), 'asset-check-fake-camera-' + process.pid + '.y4m');
let fakeVideoReady = false;
try { await createFakeCameraY4M(y4m); fakeVideoReady = true; } catch (e) { console.warn('生成模拟摄像头视频失败，将跳过实时连扫测试：' + e.message); }

console.log('\n资产盘点助手 · 浏览器端到端测试');
console.log('浏览器：' + browserPath + '  端口：' + port);

let browser;
try {
  await check('记录模式：未导入台账直接记录、累计、搜索、撤销/删除、导出、刷新保留，导入后切换核对模式', async () => {
    const recBrowser = await chromium.launch({ executablePath: browserPath, headless: true });
    const context = await recBrowser.newContext({ viewport: { width: 1280, height: 950 }, locale: 'zh-CN', acceptDownloads: true });
    const page = await context.newPage();
    const errors = trackErrors(page);
    await page.goto(base, { waitUntil: 'networkidle' });
    assert(await page.locator('#emptyState').isVisible(), '应显示记录模式说明条');
    assert((await page.locator('#emptyState').innerText()).includes('记录模式'), '应明确提示记录模式');
    assert(await page.locator('#workspace').isVisible(), '记录模式下工作区应直接可用');
    eq(await page.evaluate(() => window.__assetApp.getState().ledger), null, '默认不应载入示例台账');

    await page.locator('#btnManual').click();
    eq(await page.locator('#btnManualSubmit').innerText(), '立即记录', '记录模式手动输入按钮应为“立即记录”');
    await page.locator('#manualInput').fill('1003050268\nBAD-001\n 1003050268 ');
    await page.locator('#manualForm button[type=submit]').click();
    await page.waitForTimeout(200);
    eq(await page.locator('#resultCard').getAttribute('data-state'), 'duplicate');
    eq(await page.locator('#resultCode').innerText(), '1003050268');
    eq(await page.locator('#resultKicker').innerText(), '重复扫描 · 已记录过');
    eq(await page.locator('#ledgerList .ledger-row').count(), 2, '应记录 2 个不重复编号');
    eq(await page.locator('#recordBannerMeta').innerText(), '已记录 2 个编号 · 共 3 次扫描');
    eq(await page.evaluate(() => window.__assetApp.getState().scans['1003050268'].count), 2);
    assert(await page.locator('#statsPanel').isHidden(), '记录模式不应显示台账核对统计');
    assert(await page.locator('#btnExport').isEnabled(), '有记录后应允许导出');

    await page.locator('#searchInput').fill('BAD-001');
    await page.waitForTimeout(80);
    eq(await page.locator('#ledgerList .ledger-row').count(), 1, '记录清单应支持按编号搜索');
    await page.locator('#btnClearSearch').click();
    eq(await page.locator('#ledgerList .ledger-row').count(), 2);

    await page.locator('#ledgerList [data-delete-code="BAD-001"]').click();
    await page.waitForTimeout(120);
    eq(await page.locator('#ledgerList .ledger-row').count(), 1, '应可删除单条记录');
    await page.locator('#btnUndo').click();
    await page.waitForTimeout(120);
    eq(await page.locator('#ledgerList .ledger-row').count(), 2, '删除后应可撤销恢复');

    await page.locator('#btnExport').click();
    await page.locator('#exportModal').waitFor({ state: 'visible' });
    eq(await page.locator('#exportTitle').innerText(), '导出扫码记录');
    assert((await page.locator('#exportStats').innerText()).includes('已记录编号'));
    const [xlsxDl] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#btnExportXlsx').click()
    ]);
    assert(xlsxDl.suggestedFilename().startsWith('资产扫码记录_') && xlsxDl.suggestedFilename().endsWith('.xlsx'), '应下载记录模式 Excel');
    await page.locator('#btnExport').click();
    await page.locator('#exportModal').waitFor({ state: 'visible' });
    const [csvDl] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#btnExportUnknownCsv').click()
    ]);
    assert(csvDl.suggestedFilename().startsWith('资产扫码记录_') && csvDl.suggestedFilename().endsWith('.csv'), '应下载记录模式 CSV');

    await page.waitForTimeout(350);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForFunction(() => !document.querySelector('#workspace').hidden);
    assert(await page.locator('#emptyState').isVisible(), '刷新后无台账应仍在记录模式');
    eq(await page.locator('#recordBannerMeta').innerText(), '已记录 2 个编号 · 共 3 次扫描', '刷新后记录应保留');
    eq(await page.locator('#ledgerList .ledger-row').count(), 2);
    eq(await page.evaluate(() => window.__assetApp.getState().ledger), null);

    await page.locator('#ledgerFile').setInputFiles(path.join(root, 'examples', '示例学校资产台账.xlsx'));
    await page.locator('#importModal').waitFor({ state: 'visible' });
    assert((await page.locator('#importNote').innerText()).includes('记录模式'), '有记录模式下导入应提示将切换并清空记录');
    await page.locator('#btnConfirmImport').click();
    await page.locator('#confirmModal').waitFor({ state: 'visible' });
    assert((await page.locator('#confirmTitle').innerText()).includes('切换核对模式'));
    await page.locator('#btnConfirmOk').click();
    await page.waitForTimeout(350);
    assert(await page.locator('#emptyState').isHidden(), '导入台账后应退出记录模式说明');
    assert(await page.locator('#statsPanel').isVisible(), '导入台账后应显示核对统计');
    eq(await page.locator('#statTotal').innerText(), '15');
    const st = await page.evaluate(() => ({ ledger: !!window.__assetApp.getState().ledger, scans: Object.keys(window.__assetApp.getState().scans).length }));
    eq(st.ledger, true, '导入后应进入核对模式');
    eq(st.scans, 0);
    eq(errors.length, 0, '记录模式不应有 JS 错误：' + errors.join(' | '));
    await context.close();
    await recBrowser.close();
  });

  await check('导入预设：高一/高二/高三责任书可搜索并选择全部区域或单个班级/办公室，载入后进入核对模式', async () => {
    const presetBrowser = await chromium.launch({ executablePath: browserPath, headless: true });
    const context = await presetBrowser.newContext({ viewport: { width: 1280, height: 950 }, locale: 'zh-CN' });
    const page = await context.newPage();
    const errors = trackErrors(page);
    await page.goto(base, { waitUntil: 'networkidle' });
    await page.locator('#btnPreset').click();
    await page.locator('#presetModal').waitFor({ state: 'visible' });
    eq(await page.locator('#presetList .preset-card').count(), 3, '应列出高一、高二、高三三个预设');
    const cardsText = await page.locator('#presetList').innerText();
    assert(cardsText.includes('高一责任书 12.21') && cardsText.includes('高二责任书 12.21') && cardsText.includes('高三责任书 12.21'), '应列出高一、高二与高三责任书预设');
    eq(await page.locator('#presetSearchMeta').innerText(), '共 3 个预设');
    // 首次打开默认选中第一个（高一）
    assert((await page.locator('#presetList .preset-card.is-active').innerText()).includes('高一责任书 12.21'), '首次打开默认选中高一责任书');
    const scopeCount = await page.locator('#presetScope option').count();
    eq(scopeCount, 34, '高一范围下拉应为全部区域 + 33 个班级/办公室/仓库');
    eq(await page.locator('#presetScope').inputValue(), '__all__');
    const g1Hint = await page.locator('#presetHint').innerText();
    assert(g1Hint.includes('33 个区域') && g1Hint.includes('3,079 条资产'), '高一全部区域提示应显示 33 个区域与 3,079 条资产：' + g1Hint);
    assert((await page.locator('#presetPreviewMeta').innerText()).includes('3,079'), '高一预览应显示总数');
    eq(await page.locator('#presetPreview tbody tr').count(), 5, '预览应显示前 5 条');
    assert((await page.locator('#presetPreview').innerText()).includes('责任区域'), '预览应包含责任区域列');

    // 切到高二预设
    await page.locator('#presetList [data-preset-id="gaoer-responsibility-20261221"]').click();
    await page.waitForTimeout(100);
    assert((await page.locator('#presetList .preset-card.is-active').innerText()).includes('高二责任书 12.21'));
    eq(await page.locator('#presetScope option').count(), 39, '高二范围下拉应为全部区域 + 38 个班级/办公室/仓库');
    eq(await page.locator('#presetScope').inputValue(), '__all__');
    const allHint = await page.locator('#presetHint').innerText();
    assert(allHint.includes('38 个区域') && allHint.includes('2,980 条资产'), '高二全部区域提示应显示 38 个区域与 2,980 条资产：' + allHint);
    assert((await page.locator('#presetPreviewMeta').innerText()).includes('2,980'), '高二预览应显示总数');

    await page.locator('#presetScope').selectOption('教学楼401-402高二1班');
    await page.waitForTimeout(100);
    const oneHint = await page.locator('#presetHint').innerText();
    assert(oneHint.includes('132 条资产'), '单个区域应显示 132 条资产：' + oneHint);
    assert((await page.locator('#presetPreviewMeta').innerText()).includes('132'), '单区域预览应显示 132 条');

    await page.locator('#btnConfirmPreset').click();
    await page.waitForTimeout(400);
    assert(await page.locator('#presetModal').isHidden(), '确认后应关闭预设弹窗');
    assert(await page.locator('#emptyState').isHidden(), '载入预设后应退出记录模式说明');
    assert(await page.locator('#statsPanel').isVisible(), '载入预设后应显示核对统计');
    eq(await page.locator('#statTotal').innerText(), '132');
    const metaText = await page.locator('#ledgerMeta').innerText();
    assert(metaText.includes('高二责任书 12.21') && metaText.includes('教学楼401-402高二1班'), '台账信息应包含预设与所选区域：' + metaText);
    const ledgerInfo = await page.evaluate(() => {
      const l = window.__assetApp.getState().ledger;
      return { rows: l.rows.length, areaCol: l.mapping.location, headers: l.headers.slice(), firstCode: l.rows[0].code, firstArea: l.rows[0].cells[l.mapping.location], presetId: l.presetId };
    });
    eq(ledgerInfo.rows, 132);
    eq(ledgerInfo.areaCol, 8);
    eq(ledgerInfo.headers[8], '责任区域');
    eq(ledgerInfo.firstCode, '101003120200101147');
    eq(ledgerInfo.firstArea, '教学楼401-402高二1班');
    eq(ledgerInfo.presetId, 'gaoer-responsibility-20261221');

    // 顶部“导入台账” → 选择内置预设 → 全部区域
    await page.locator('#btnImport').click();
    await page.locator('#importSourceModal').waitFor({ state: 'visible' });
    await page.locator('#btnImportPresetEntry').click();
    await page.locator('#presetModal').waitFor({ state: 'visible' });
    assert((await page.locator('#presetList .preset-card.is-active').innerText()).includes('高二责任书 12.21'), '再次打开应记住上次选中的高二预设');
    await page.locator('#presetScope').selectOption('__all__');
    await page.waitForTimeout(100);
    await page.locator('#btnConfirmPreset').click();
    await page.waitForTimeout(500);
    eq(await page.locator('#statTotal').innerText(), '2,980');
    assert((await page.locator('#ledgerMeta').innerText()).includes('全部区域'));
    const allInfo = await page.evaluate(() => {
      const l = window.__assetApp.getState().ledger;
      const areas = new Set(l.rows.map(r => r.cells[l.mapping.location]));
      const probe = l.rows.find(r => r.code === '101003120104700189');
      return { rows: l.rows.length, areaCount: areas.size, probeArea: probe ? probe.cells[l.mapping.location] : '' };
    });
    eq(allInfo.rows, 2980);
    eq(allInfo.areaCount, 38);
    eq(allInfo.probeArea, '教学楼403高二办公室1');

    // 预设搜索：按年级搜索自动切到高三，可整份导入
    await page.locator('#btnImport').click();
    await page.locator('#importSourceModal').waitFor({ state: 'visible' });
    await page.locator('#btnImportPresetEntry').click();
    await page.locator('#presetModal').waitFor({ state: 'visible' });
    await page.locator('#presetSearch').fill('高三');
    await page.waitForTimeout(120);
    eq(await page.locator('#presetList .preset-card').count(), 1, '搜索“高三”应只剩高三预设');
    assert((await page.locator('#presetList .preset-card').innerText()).includes('高三责任书 12.21'));
    eq(await page.locator('#presetSearchMeta').innerText(), '匹配 1 / 3 个预设');
    eq(await page.locator('#presetScope').inputValue(), '__all__');
    eq(await page.locator('#presetScope option').count(), 40, '高三预设应为全部区域 + 39 个名称含“高三”的区域');
    const g3Hint = await page.locator('#presetHint').innerText();
    assert(g3Hint.includes('49 个区域') && g3Hint.includes('3,756 条资产'), '高三全部区域提示应显示 49 个区域与 3,756 条资产：' + g3Hint);
    assert((await page.locator('#presetPreviewMeta').innerText()).includes('3,756'), '高三预览应显示 3,756 条');

    // 多关键词：年级 + 区域类型，只保留匹配的区域且不提供“全部区域”
    await page.locator('#presetSearch').fill('高三 办公室');
    await page.waitForTimeout(120);
    eq(await page.locator('#presetScope option').count(), 10, '应匹配高三 10 个办公室');
    eq(await page.locator('#presetScope').inputValue(), '教学楼103高三办公室1');
    eq(await page.locator('#presetScopeTag').innerText(), '匹配 10 项');
    const officeHint = await page.locator('#presetHint').innerText();
    assert(officeHint.includes('教学楼103高三办公室1') && officeHint.includes('30 条资产'), '搜索后应默认选中首个匹配区域并预览：' + officeHint);
    assert((await page.locator('#presetPreviewMeta').innerText()).includes('30'), '办公室预览应为 30 条');

    // 无匹配：提示空状态并禁用载入
    await page.locator('#presetSearch').fill('不存在的关键词xyz');
    await page.waitForTimeout(120);
    eq(await page.locator('#presetList .preset-card').count(), 0);
    assert((await page.locator('#presetList .preset-empty').innerText()).includes('没有找到匹配'), '无匹配时应显示空状态');
    eq(await page.locator('#btnConfirmPreset').isDisabled(), true, '无匹配时载入按钮应禁用');
    assert((await page.locator('#presetHint').innerText()).includes('没有找到'), '无匹配时提示应说明');

    // 清空搜索：恢复全部预设，保持之前选中的高三
    await page.locator('#btnClearPresetSearch').click();
    await page.waitForTimeout(120);
    eq(await page.locator('#presetList .preset-card').count(), 3, '清空搜索应恢复三个预设');
    assert((await page.locator('#presetList .preset-card.is-active').innerText()).includes('高三责任书 12.21'), '清空搜索应保持高三选中');
    eq(await page.locator('#presetScope option').count(), 50, '高三未搜索时应为全部区域 + 49 个区域');
    eq(await page.locator('#presetScope').inputValue(), '__all__');
    eq(await page.locator('#presetSearchMeta').innerText(), '共 3 个预设');
    assert((await page.locator('#btnClearPresetSearch').isHidden()), '清空后清除按钮应隐藏');

    // 选中单个高三班级/办公室并载入
    await page.locator('#presetScope').selectOption('教学楼103高三办公室1');
    await page.waitForTimeout(100);
    await page.locator('#btnConfirmPreset').click();
    await page.waitForTimeout(500);
    eq(await page.locator('#statTotal').innerText(), '30');
    const g3Meta = await page.locator('#ledgerMeta').innerText();
    assert(g3Meta.includes('高三责任书 12.21') && g3Meta.includes('教学楼103高三办公室1'), '台账信息应包含高三预设与所选区域：' + g3Meta);
    const g3Info = await page.evaluate(() => {
      const l = window.__assetApp.getState().ledger;
      return { rows: l.rows.length, firstCode: l.rows[0].code, area: l.rows[0].cells[l.mapping.location], presetId: l.presetId };
    });
    eq(g3Info.rows, 30);
    eq(g3Info.firstCode, '101003120104700072');
    eq(g3Info.area, '教学楼103高三办公室1');
    eq(g3Info.presetId, 'gaosan-responsibility-20261221');

    // 预设搜索高一的单个区域并直接载入
    await page.locator('#btnImport').click();
    await page.locator('#importSourceModal').waitFor({ state: 'visible' });
    await page.locator('#btnImportPresetEntry').click();
    await page.locator('#presetModal').waitFor({ state: 'visible' });
    await page.locator('#presetSearch').fill('高一 会议室');
    await page.waitForTimeout(120);
    eq(await page.locator('#presetList .preset-card').count(), 1, '搜索“高一 会议室”应只剩高一预设');
    assert((await page.locator('#presetList .preset-card').innerText()).includes('高一责任书 12.21'));
    eq(await page.locator('#presetScope option').count(), 1, '应只匹配高一会议室');
    eq(await page.locator('#presetScope').inputValue(), '教学楼324高一会议室');
    eq(await page.locator('#presetScopeTag').innerText(), '匹配 1 项');
    assert((await page.locator('#presetHint').innerText()).includes('12 条资产'), '高一会议室应为 12 条资产');
    await page.locator('#btnConfirmPreset').click();
    await page.waitForTimeout(500);
    eq(await page.locator('#statTotal').innerText(), '12');
    const g1Meta = await page.locator('#ledgerMeta').innerText();
    assert(g1Meta.includes('高一责任书 12.21') && g1Meta.includes('教学楼324高一会议室'), '台账信息应包含高一预设与会议室：' + g1Meta);
    const g1Info = await page.evaluate(() => {
      const l = window.__assetApp.getState().ledger;
      return { rows: l.rows.length, firstCode: l.rows[0].code, area: l.rows[0].cells[l.mapping.location], presetId: l.presetId };
    });
    eq(g1Info.rows, 12);
    eq(g1Info.firstCode, '101003120202000171');
    eq(g1Info.area, '教学楼324高一会议室');
    eq(g1Info.presetId, 'gaoyi-responsibility-20261221');
    eq(errors.length, 0, '导入预设不应有 JS 错误：' + errors.join(' | '));
    await context.close();
    await presetBrowser.close();
  });

  // 1. 桌面端主流程
  function readAuditSummaryFromPdf(pdfBytes) {
    const text = pdfBytes.toString('latin1');
    const m = text.match(/\/AuditSummary\s*<([0-9a-fA-F]+)>/);
    assert(m, 'PDF 应包含 AuditSummary 元数据');
    const raw = Buffer.from(m[1], 'hex');
    assert(raw.length > 2 && raw[0] === 0xfe && raw[1] === 0xff, 'AuditSummary 应为 UTF-16BE BOM');
    const body = Buffer.from(raw.subarray(2));
    body.swap16();
    return JSON.parse(body.toString('utf16le'));
  }

  await check('在线签发防篡改 PDF：未完成核对按异常列示可签发 → 全部核对后再签发 → 验签有效 → 篡改后失败', async () => {
    const signBrowser = await chromium.launch({ executablePath: browserPath, headless: true });
    const context = await signBrowser.newContext({ viewport: { width: 1280, height: 980 }, locale: 'zh-CN', acceptDownloads: true });
    const page = await context.newPage();
    const errors = trackErrors(page);
    await page.goto(base, { waitUntil: 'networkidle' });
    await page.locator('#ledgerFile').setInputFiles(path.join(root, 'examples', '示例台账_带标题行.csv'));
    await page.locator('#importModal').waitFor({ state: 'visible' });
    await page.locator('#btnConfirmImport').click();
    await page.locator('#workspace').waitFor({ state: 'visible' });
    eq(await page.locator('#statTotal').innerText(), '5');
    // 签发接口必须鉴权：无授权码 / 错误授权码均 401；根证书与签发信息可公开读取（仅验签用）
    const dummyDigest = Buffer.alloc(32, 7).toString('base64');
    const unauthRes = await fetch(base + '/api/sign', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ digest: dummyDigest, issuedAt: Date.now() })
    });
    eq(unauthRes.status, 401, '未带签发授权码应被拒绝');
    const unauthJson = await unauthRes.json();
    eq(unauthJson.ok, false); assert(String(unauthJson.message).includes('授权码'), '应提示授权码错误：' + JSON.stringify(unauthJson));
    assert(!unauthJson.cms && !unauthJson.cmsLength, '未授权响应不得包含签名数据');
    const wrongAuthRes = await fetch(base + '/api/sign', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Sign-Passcode': 'wrong-passcode' },
      body: JSON.stringify({ digest: dummyDigest, issuedAt: Date.now() })
    });
    eq(wrongAuthRes.status, 401, '错误签发授权码应被拒绝');
    await wrongAuthRes.text();
    const publicInfo = await (await fetch(base + '/api/signing-info')).json();
    eq(publicInfo.passcodeRequired, true, '应声明签发需要授权码');
    eq(publicInfo.signingEnabled, true, '测试服务应已配置签发授权码');
    eq(publicInfo.version, '1.2.0');
    const publicCert = await fetch(base + '/api/signing-cert');
    eq(publicCert.status, 200, '根证书应可公开下载用于验签'); eq(publicCert.headers.get('content-type'), 'application/pkix-cert');
    await publicCert.arrayBuffer();

    // 1) 一条都没核对时：签发入口可用；弹窗把 5 条未核对列为异常情况
    await page.locator('#btnExport').click();
    await page.locator('#exportModal').waitFor({ state: 'visible' });
    assert(await page.locator('#btnExportSignedPdf').isVisible(), '核对模式下应显示签发 PDF 入口');
    eq(await page.locator('#btnExportSignedPdf').isDisabled(), false, '未全部核对完成也可签发');
    const hint0 = await page.locator('#exportSignHint').innerText();
    assert(hint0.includes('未完成核对也可签发') && hint0.includes('5 条未核对') && hint0.includes('异常情况'), '应提示未核对资产按异常情况列示：' + hint0);
    await page.locator('#btnExportSignedPdf').click();
    await page.locator('#signModal').waitFor({ state: 'visible' });
    await page.waitForFunction(() => {
      var box = document.querySelector('#signServiceBox');
      return box.classList.contains('is-ok') || box.classList.contains('is-error');
    }, null, { timeout: 15000 });
    assert(await page.locator('#signServiceBox').evaluate(el => el.classList.contains('is-ok')), '在线签发服务应可用：' + await page.locator('#signServiceText').innerText());
    const svcText = await page.locator('#signServiceText').innerText();
    assert(svcText.includes('星火智造') && svcText.includes('在线签发服务'), '应显示在线签发主体：' + svcText);
    const signInfo0 = await page.evaluate(() => window.AssetPdfSign.getSigningInfo());
    assert(signInfo0.subject.org === '星火智造' && signInfo0.subject.cn === '星火智造', '签名证书主体应为星火智造');
    assert(signInfo0.rootSubject && signInfo0.rootSubject.cn === '星火智造 电子签章根证书' && signInfo0.chain === true, '应返回根证书信息：' + JSON.stringify(signInfo0.rootSubject));
    assert(svcText.includes('星火智造 电子签章根证书') && svcText.includes('根证书 SHA-256'), '签发弹窗应显示根证书与指纹：' + svcText);
    eq(await page.locator('#signPasscode').inputValue(), '', '打开签发弹窗时授权码输入框应为空');
    const sum0 = (await page.locator('#signSummary').innerText()).replace(/\s+/g, ' ');
    assert(sum0.includes('0 / 5') && sum0.includes('未核对 5 条（按异常情况列示）'), '未核对应显示为异常：' + sum0);
    assert(sum0.includes('异常情况 5 项') && sum0.includes('未核对 5 条 · 未登记条码 0 种'), '异常情况应包含未核对资产：' + sum0);
    await page.locator('#signModal .modal-foot [data-close]').click();
    await page.locator('#signModal').waitFor({ state: 'hidden' });
    // 下载根证书：DER 指纹应与在线服务返回的根证书指纹一致（供 Acrobat 信任后显示签名有效）
    const [dlCert] = await Promise.all([
      page.waitForEvent('download', { timeout: 20000 }),
      page.locator('#btnDownloadCert').click()
    ]);
    eq(dlCert.suggestedFilename(), '星火智造_电子签章根证书.cer');
    const rootCertPath = path.join(os.tmpdir(), 'asset-root-cert-' + process.pid + '.cer');
    await dlCert.saveAs(rootCertPath);
    const rootCertBytes = await fsp.readFile(rootCertPath);
    eq(rootCertBytes.subarray(0, 2).toString('hex'), '3082', '根证书应为 DER X.509');
    const rootFp = crypto.createHash('sha256').update(rootCertBytes).digest('hex').toUpperCase();
    eq(rootFp, signInfo0.rootCertFingerprint, '下载的根证书指纹应与在线服务一致');

    // 2) 拍照识别 monitor 两次：首次核对 + 重复扫描；手动输入两个台账编号 + 一个未登记编号
    await uploadPhoto(page, path.join(root, 'samples', 'monitor.jpg'));
    await uploadPhoto(page, path.join(root, 'samples', 'monitor.jpg'));
    eq(await page.locator('#resultCard').getAttribute('data-state'), 'duplicate');
    await page.locator('#btnManual').click();
    await page.locator('#manualInput').fill('1003047181\n1003050269\nBAD-2026-001');
    await page.locator('#manualForm button[type=submit]').click();
    await page.waitForTimeout(220);

    // 3) 中途部分核对：已核对 3、未核对 2（按异常列示）、未登记条码 1 → 异常情况 3 项，可正常签发
    eq(await page.locator('#statMatched').innerText(), '3');
    eq(await page.locator('#statUnmatched').innerText(), '2');
    eq(await page.locator('#statUnknown').innerText(), '1');
    await page.locator('#btnExport').click();
    await page.locator('#exportModal').waitFor({ state: 'visible' });
    eq(await page.locator('#btnExportSignedPdf').isDisabled(), false, '部分完成核对也可签发');
    const hintPartial = await page.locator('#exportSignHint').innerText();
    assert(hintPartial.includes('未完成核对也可签发') && hintPartial.includes('2 条未核对') && hintPartial.includes('按异常情况列示'), '应提示剩余未核对按异常列示：' + hintPartial);
    await page.locator('#btnExportSignedPdf').click();
    await page.locator('#signModal').waitFor({ state: 'visible' });
    await page.waitForFunction(() => document.querySelector('#signServiceBox').classList.contains('is-ok'), null, { timeout: 15000 });
    const sumPartial = (await page.locator('#signSummary').innerText()).replace(/\s+/g, ' ');
    assert(sumPartial.includes('3 / 5') && sumPartial.includes('未核对 2 条（按异常情况列示）'), '部分核对预览应显示未核对按异常列示：' + sumPartial);
    assert(sumPartial.includes('异常情况 3 项') && sumPartial.includes('未核对 2 条 · 未登记条码 1 种（扫 1 次）'), '部分核对预览应统计异常情况：' + sumPartial);

    // 经办人为空时提示
    await page.locator('#signOperator').fill('');
    await page.locator('#btnIssueSignedPdf').click();
    await page.waitForTimeout(160);
    assert((await page.locator('#signNote').innerText()).includes('经办人'), '未填经办人应提示');
    await page.locator('#signOperator').fill('张老师');
    // 未填授权码：前端直接拦截并说明公钥证书不能用于签发
    await page.locator('#btnIssueSignedPdf').click();
    await page.waitForTimeout(140);
    const emptyAuthNote = await page.locator('#signNote').innerText();
    assert(emptyAuthNote.includes('签发授权码') && emptyAuthNote.includes('公钥证书') && emptyAuthNote.includes('不能用于签发'), '未填授权码应提示且说明证书只能验签：' + emptyAuthNote);
    // 错误授权码：服务器 401 拒绝，不产生下载
    await page.locator('#signPasscode').fill('wrong-passcode-123');
    await page.locator('#btnIssueSignedPdf').click();
    await page.waitForFunction(() => /授权码错误|未授权/.test(document.querySelector('#signNote').innerText), null, { timeout: 8000 });
    const wrongAuthNote = await page.locator('#signNote').innerText();
    assert(wrongAuthNote.includes('授权码错误或未授权'), '错误授权码应由服务端拒绝：' + wrongAuthNote);
    assert(await page.locator('#signModal').isVisible(), '授权失败后签发弹窗应保留');
    // 正确授权码：成功签发
    await page.locator('#signPasscode').fill(E2E_PASSCODE);
    await page.screenshot({ path: path.join(shotDir, 'sign-modal.png') });
    const [dlPartial] = await Promise.all([
      page.waitForEvent('download', { timeout: 45000 }),
      page.locator('#btnIssueSignedPdf').click()
    ]);
    assert(/^资产核对完成证明_\d{8}_\d{4}\.pdf$/.test(dlPartial.suggestedFilename()), '文件名格式应正确：' + dlPartial.suggestedFilename());
    const partialPath = path.join(os.tmpdir(), 'asset-signed-partial-' + process.pid + '.pdf');
    await dlPartial.saveAs(partialPath);
    const partialBytes = await fsp.readFile(partialPath);
    assert(partialBytes.length > 30000, '部分核对 PDF 应包含完整页面图像，实际大小：' + partialBytes.length);
    eq(partialBytes.subarray(0, 8).toString('latin1'), '%PDF-1.7');
    const partialText = partialBytes.toString('latin1');
    assert(partialText.includes('/SubFilter /adbe.pkcs7.detached') && partialText.includes('/AuditSummary'), '部分核对 PDF 应带签名域与审计元数据');
    const partialMeta = readAuditSummaryFromPdf(partialBytes);
    eq(partialMeta.result.completed, false, '部分核对的证明应标记未全部完成');
    eq(partialMeta.result.matchedRows, 3); eq(partialMeta.result.unmatchedRows, 2); eq(partialMeta.result.completionPct, 60);
    eq(partialMeta.anomalies.totalCount, 3); eq(partialMeta.anomalies.uncheckedCount, 2); eq(partialMeta.anomalies.uncheckedCodes, 2);
    eq(partialMeta.anomalies.codeCount, 1); eq(partialMeta.anomalies.scanCount, 1);
    eq(partialMeta.anomalies.uncheckedList.map(x => x.code).join(','), '1003050270,1003050271');
    eq(partialMeta.anomalies.list[0].code, 'BAD-2026-001');
    eq(partialMeta.operator, '张老师');
    await page.locator('#signModal').waitFor({ state: 'hidden' });

    // 页脚“验证签发 PDF”上传部分核对证明：验签有效并列出未核对异常与统计
    await page.locator('#verifyPdfInput').setInputFiles(partialPath);
    await page.locator('#verifyModal').waitFor({ state: 'visible' });
    await page.waitForFunction(() => document.querySelector('#verifyBody').innerText.includes('数字签名有效'), null, { timeout: 12000 });
    const okPartialRaw = await page.locator('#verifyBody').innerText();
    const okPartial = okPartialRaw.replace(/\s+/g, ' ');
    assert(okPartialRaw.includes('数字签名有效') && okPartialRaw.includes('文件未被篡改'), '部分核对 PDF 验签应有效：' + okPartialRaw.slice(0, 160));
    assert(okPartial.includes('签发主体 星火智造 签发时间') && okPartial.includes('张老师'), '验签结果应显示签发主体与经办人：' + okPartial);
    assert(okPartial.includes('星火智造 电子签章根证书') && okPartial.includes('证书链签名校验通过') && okPartial.includes('根证书 SHA-256 指纹') && okPartial.includes('下载签发证书'), '验签结果应显示证书链与 Acrobat 信任指引：' + okPartial);
    assert(okPartial.includes('已核对 3 条 / 共 5 条 · 未核对 2 条（按异常情况列示）'), '验签结果应显示核对结果与未核对异常：' + okPartial);
    assert(okPartial.includes('异常情况 共 3 项：未核对（未登记）资产 2 条 + 未登记条码 1 种'), '验签结果应显示异常情况合计：' + okPartial);
    assert(okPartial.includes('未核对（未登记）资产 2 条（前 2 条：1003050270、1003050271）'), '验签结果应列出未核对资产编号：' + okPartial);
    assert(okPartial.includes('未登记条码 1 种 · 共扫到 1 次；重复识别 1 次'), '验签结果应显示未登记条码统计：' + okPartial);
    assert(okPartial.includes('手动输入 2 个编号 / 2 次') && okPartial.includes('手工标记 0 个编号') && okPartial.includes('扫码识别（连扫 0 次 / 拍照 2 次） 1 个编号'), '验签结果应显示来源统计：' + okPartial);
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(shotDir, 'verify-partial.png') });
    await page.locator('#verifyModal .modal-foot [data-close]').click();

    // 篡改元数据（改一个字符）：部分核对证明验签也必须失败；原文件复验仍有效
    const tampered = Buffer.from(partialBytes);
    const idx = tampered.indexOf(Buffer.from('/AuditId ('));
    assert(idx > 0, '应能定位 PDF 元数据');
    const pos = idx + '/AuditId ('.length + 3;
    tampered[pos] = tampered[pos] === 0x30 ? 0x31 : 0x30;
    const tamperPath = path.join(os.tmpdir(), 'asset-tampered-' + process.pid + '.pdf');
    await fsp.writeFile(tamperPath, tampered);
    await page.locator('#verifyPdfInput').setInputFiles(tamperPath);
    await page.waitForFunction(() => document.querySelector('#verifyBody').innerText.includes('验证失败'), null, { timeout: 12000 });
    const badText = await page.locator('#verifyBody').innerText();
    assert(badText.includes('验证失败') && badText.includes('不匹配'), '篡改 PDF 后验签应失败并提示摘要不匹配：' + badText.slice(0, 200));
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(shotDir, 'verify-tampered.png') });
    await page.locator('#verifyPdfInput').setInputFiles(partialPath);
    await page.waitForFunction(() => document.querySelector('#verifyBody').innerText.includes('数字签名有效'), null, { timeout: 12000 });
    await page.locator('#verifyModal .modal-foot [data-close]').click();

    // 4) 继续手工标记剩余两行完成核对：5/5，异常情况只剩 1 种未登记条码
    await page.locator('#ledgerList [data-toggle-code="1003050270"]').click();
    await page.waitForTimeout(120);
    await page.locator('#ledgerList [data-toggle-code="1003050271"]').click();
    await page.waitForTimeout(140);
    eq(await page.locator('#statMatched').innerText(), '5');
    eq(await page.locator('#statUnmatched').innerText(), '0');
    eq(await page.locator('#statUnknown').innerText(), '1');
    await page.locator('#btnExport').click();
    await page.locator('#exportModal').waitFor({ state: 'visible' });
    eq(await page.locator('#btnExportSignedPdf').isDisabled(), false, '全部核对完成后可签发');
    assert((await page.locator('#exportSignHint').innerText()).includes('全部已核对'), '应提示全部已核对');
    await page.locator('#btnExportSignedPdf').click();
    await page.locator('#signModal').waitFor({ state: 'visible' });
    await page.waitForFunction(() => document.querySelector('#signServiceBox').classList.contains('is-ok'), null, { timeout: 15000 });
    const sumFull = (await page.locator('#signSummary').innerText()).replace(/\s+/g, ' ');
    assert(sumFull.includes('5 / 5') && sumFull.includes('全部核对完成 · 未核对 0 条'), '全部核对预览应显示 5/5：' + sumFull);
    assert(sumFull.includes('异常情况 1 项') && sumFull.includes('未核对 0 条 · 未登记条码 1 种'), '全部核对后异常情况应只剩未登记条码：' + sumFull);
    if (!(await page.locator('#signOperator').inputValue())) await page.locator('#signOperator').fill('张老师');
    eq(await page.locator('#signPasscode').inputValue(), '', '重新打开签发弹窗时不应保留上次的授权码');
    await page.locator('#signPasscode').fill(E2E_PASSCODE);
    const [dlFull] = await Promise.all([
      page.waitForEvent('download', { timeout: 45000 }),
      page.locator('#btnIssueSignedPdf').click()
    ]);
    const fullPath = path.join(os.tmpdir(), 'asset-signed-full-' + process.pid + '.pdf');
    await dlFull.saveAs(fullPath);
    const fullBytes = await fsp.readFile(fullPath);
    assert(fullBytes.length > 30000, '完整 PDF 应包含图像，实际大小：' + fullBytes.length);
    const fullMeta = readAuditSummaryFromPdf(fullBytes);
    eq(fullMeta.result.completed, true); eq(fullMeta.result.matchedRows, 5); eq(fullMeta.result.unmatchedRows, 0); eq(fullMeta.result.completionPct, 100);
    eq(fullMeta.anomalies.totalCount, 1); eq(fullMeta.anomalies.uncheckedCount, 0); eq(fullMeta.anomalies.uncheckedList.length, 0);
    eq(fullMeta.anomalies.codeCount, 1); eq(fullMeta.anomalies.scanCount, 1); eq(fullMeta.duplicateEvents, 1);
    eq(fullMeta.sources.manualCodes, 2); eq(fullMeta.sources.manualEvents, 2); eq(fullMeta.sources.toggleCodes, 2); eq(fullMeta.sources.toggleEvents, 2);
    eq(fullMeta.sources.scanCodes, 1); eq(fullMeta.sources.scanEvents, 2); eq(fullMeta.sources.cameraEvents, 0); eq(fullMeta.sources.photoEvents, 2);
    await page.locator('#signModal').waitFor({ state: 'hidden' });

    await page.locator('#verifyPdfInput').setInputFiles(fullPath);
    await page.locator('#verifyModal').waitFor({ state: 'visible' });
    await page.waitForFunction(() => document.querySelector('#verifyBody').innerText.includes('数字签名有效'), null, { timeout: 12000 });
    const okFullRaw = await page.locator('#verifyBody').innerText();
    const okFull = okFullRaw.replace(/\s+/g, ' ');
    assert(okFullRaw.includes('数字签名有效') && okFullRaw.includes('文件未被篡改'), '完整 PDF 验签应有效：' + okFullRaw.slice(0, 160));
    assert(okFull.includes('签发主体 星火智造 签发时间') && okFull.includes('张老师'), '完整 PDF 验签应显示签发主体与经办人：' + okFull);
    assert(okFull.includes('星火智造 电子签章根证书') && okFull.includes('证书链签名校验通过') && okFull.includes('根证书 SHA-256 指纹'), '完整 PDF 验签应显示证书链：' + okFull);
    assert(okFull.includes('已核对 5 条 / 共 5 条 · 未核对 0 条（全部核对完成）'), '完整 PDF 验签应显示 5/5：' + okFull);
    assert(okFull.includes('异常情况 共 1 项：未核对（未登记）资产 0 条 + 未登记条码 1 种'), '完整 PDF 验签应显示异常情况：' + okFull);
    assert(okFull.includes('未登记条码 1 种 · 共扫到 1 次；重复识别 1 次'), '完整 PDF 验签应显示未登记条码统计：' + okFull);
    assert(okFull.includes('手动输入 2 个编号 / 2 次') && okFull.includes('手工标记 2 个编号') && okFull.includes('扫码识别（连扫 0 次 / 拍照 2 次） 1 个编号'), '完整 PDF 验签应显示来源统计：' + okFull);
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(shotDir, 'verify-valid.png') });
    await page.locator('#verifyModal .modal-foot [data-close]').click();

    const unexpectedErrors = errors.filter(e => !/401 \(Unauthorized\)/.test(e));
    eq(unexpectedErrors.length, 0, '在线签发 / 验签不应有未预期 JS 错误：' + unexpectedErrors.join(' | '));
    assert(errors.every(e => /401 \(Unauthorized\)/.test(e)), '唯一允许的浏览器网络错误是故意用错授权码触发的 401：' + errors.join(' | '));
    await context.close();
    await signBrowser.close();
    await fsp.rm(partialPath, { force: true }).catch(() => {});
    await fsp.rm(fullPath, { force: true }).catch(() => {});
    await fsp.rm(tamperPath, { force: true }).catch(() => {});
    await fsp.rm(rootCertPath, { force: true }).catch(() => {});
  });

  await check('桌面端：Excel 导入 → 两张标签照片识别 → 重复扫描 → 手工/撤销 → 导出 → 刷新持久化 → 替换与重置', async () => {
    browser = await chromium.launch({ executablePath: browserPath, headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 1100 }, locale: 'zh-CN', acceptDownloads: true });
    const page = await context.newPage();
    const errors = trackErrors(page);
    await page.goto(base, { waitUntil: 'networkidle' });
    eq(await page.title(), '资产盘点助手 · 扫码核对固定资产');
    assert(await page.locator('#emptyState').isVisible(), '首次打开应显示引导页');
    assert(await page.locator('#workspace').isVisible(), '未导入台账时应直接进入记录模式工作区');
    assert((await page.locator('#emptyState').innerText()).includes('记录模式'), '首次打开应提示当前为记录模式');
    eq(await page.locator('#btnDemo').count(), 0, '不应默认载入或展示示例台账');
    eq(await page.evaluate(() => window.__assetApp.getState().ledger), null, '未导入台账时 state.ledger 应为空');
    assert(await page.locator('#btnExport').isDisabled(), '未导入台账时导出按钮应禁用');
    await page.screenshot({ path: path.join(shotDir, 'desktop-empty.png'), fullPage: true });

    // Excel 导入
    await page.locator('#ledgerFile').setInputFiles(path.join(root, 'examples', '示例学校资产台账.xlsx'));
    await page.locator('#importModal').waitFor({ state: 'visible' });
    eq(await page.locator('#importHeaderRow').inputValue(), '2', '带标题行的表格应自动跳到第 3 行作为表头');
    eq(await page.locator('#importCodeCol').inputValue(), '0');
    eq(await page.locator('#importNameCol').inputValue(), '1');
    eq(await page.locator('#importLocationCol').inputValue(), '4');
    assert((await page.locator('#importHint').innerText()).includes('15 行有编号'), '导入预览应显示 15 行有效编号');
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(shotDir, 'desktop-import-modal.png') });
    await page.locator('#btnConfirmImport').click();
    await page.locator('#workspace').waitFor({ state: 'visible' });
    eq(await page.locator('#statTotal').innerText(), '15');
    assert((await page.locator('#ledgerMeta').innerText()).includes('示例学校资产台账.xlsx'));

    // 照片识别：第一张整图识别，第二张倾斜标签做纠偏
    await uploadPhoto(page, path.join(root, 'samples', 'monitor.jpg'));
    eq(await page.locator('#resultCard').getAttribute('data-state'), 'match');
    eq(await page.locator('#resultCode').innerText(), '1003050268');
    const perf1 = await page.locator('#scanPerf').innerText();
    assert(perf1.includes('照片识别') && perf1.includes('秒'), '应显示照片识别耗时：' + perf1);
    eq(await page.locator('#statMatched').innerText(), '1');

    await uploadPhoto(page, path.join(root, 'samples', 'switch.jpg'));
    eq(await page.locator('#resultCard').getAttribute('data-state'), 'match');
    eq(await page.locator('#resultCode').innerText(), '1003047181');
    const perf2 = await page.locator('#scanPerf').innerText();
    assert(perf2.includes('5°纠偏'), '倾斜标签应通过纠偏识别：' + perf2);
    eq(await page.locator('#statMatched').innerText(), '2');
    eq(await page.locator('#statUnknown').innerText(), '0');

    // 重复扫描：不重复计数
    await uploadPhoto(page, path.join(root, 'samples', 'monitor.jpg'));
    eq(await page.locator('#resultCard').getAttribute('data-state'), 'duplicate');
    assert((await page.locator('#resultMeta').innerText()).includes('第 2 次'), '重复扫描应显示次数');
    eq(await page.locator('#statMatched').innerText(), '2');
    assert(await page.evaluate(() => window.__assetApp.getState().scans['1003050268'].count === 2), '扫码次数应为 2');
    await page.waitForTimeout(2700);
    await page.screenshot({ path: path.join(shotDir, 'desktop-workspace.png'), fullPage: true });

    // 手工输入 + 撤销
    await page.locator('#btnManual').click();
    await page.locator('#manualInput').fill('9999000011');
    await page.locator('#manualForm button[type=submit]').click();
    await page.waitForTimeout(150);
    eq(await page.locator('#resultCard').getAttribute('data-state'), 'unknown');
    eq(await page.locator('#statUnknown').innerText(), '1');
    await page.locator('#btnUndo').click();
    await page.waitForTimeout(100);
    eq(await page.locator('#statUnknown').innerText(), '0');
    eq(await page.locator('#statMatched').innerText(), '2');
    await page.locator('#btnManual').click();
    await page.locator('#manualInput').fill('9999000011\n1003050271');
    await page.locator('#manualForm button[type=submit]').click();
    await page.waitForTimeout(150);
    eq(await page.locator('#statMatched').innerText(), '3');
    eq(await page.locator('#statUnknown').innerText(), '1');
    await page.locator('#btnUndo').click();
    await page.waitForTimeout(100);
    eq(await page.locator('#statMatched').innerText(), '2');
    eq(await page.locator('#statUnknown').innerText(), '1');

    // 搜索 / 筛选 / 单行手工标记
    await page.locator('#searchInput').fill('交换机');
    await page.waitForTimeout(100);
    eq(await page.locator('#ledgerList .ledger-row').count(), 1);
    await page.locator('#btnClearSearch').click();
    await page.locator('#filterChips [data-filter=checked]').click();
    eq(await page.locator('#ledgerList .ledger-row').count(), 2);
    await page.locator('#filterChips [data-filter=unchecked]').click();
    eq(await page.locator('#ledgerList .ledger-row').count(), 13);
    await page.locator('#filterChips [data-filter=all]').click();
    const toggleBtn = page.locator('#ledgerList .ledger-row', { hasText: '1003050269' }).locator('[data-toggle-code]');
    await toggleBtn.click();
    await page.waitForTimeout(100);
    eq(await page.locator('#statMatched').innerText(), '3');
    await page.locator('#ledgerList .ledger-row', { hasText: '1003050269' }).locator('[data-toggle-code]').click();
    await page.waitForTimeout(100);
    eq(await page.locator('#statMatched').innerText(), '2');

    // 导出 Excel 并读回校验
    await page.locator('#btnExport').click();
    await page.locator('#exportModal').waitFor({ state: 'visible' });
    await page.waitForTimeout(260);
    await page.screenshot({ path: path.join(shotDir, 'desktop-export-modal.png') });
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#btnExportXlsx').click()]);
    const exportPath = path.join(os.tmpdir(), 'asset-check-e2e-' + Date.now() + '.xlsx');
    await download.saveAs(exportPath);
    assert(/^资产核对结果_\d{8}_\d{4}\.xlsx$/.test(download.suggestedFilename()), '导出文件名格式：' + download.suggestedFilename());
    const wb = XLSX.readFile(exportPath);
    eq(wb.SheetNames.join(','), '核对汇总,台账核对结果,未核对清单,异常条码');
    const fullSheet = XLSX.utils.sheet_to_json(wb.Sheets['台账核对结果'], { header: 1 });
    eq(fullSheet.length, 16, '导出台账应为表头 + 15 行');
    const rMonitor = fullSheet.find(r => r[0] === '1003050268');
    const rSwitch = fullSheet.find(r => r[0] === '1003047181');
    const rUnchecked = fullSheet.find(r => r[0] === '1003050269');
    const cStatus = fullSheet[0].indexOf('核对状态');
    const cCount = fullSheet[0].indexOf('扫码次数');
    assert(cStatus >= 7 && cCount >= 7, '导出列应包含系统核对状态和扫码次数：' + fullSheet[0].join('|'));
    eq(rMonitor[cStatus], '已核对'); eq(Number(rMonitor[cCount]), 2);
    eq(rSwitch[cStatus], '已核对');
    eq(rUnchecked[cStatus], '未核对');
    const unknownSheet = XLSX.utils.sheet_to_json(wb.Sheets['异常条码'], { header: 1 });
    eq(unknownSheet.length, 2);
    eq(String(unknownSheet[1][0]), '9999000011');
    const unmatchedSheet = XLSX.utils.sheet_to_json(wb.Sheets['未核对清单'], { header: 1 });
    eq(unmatchedSheet.length, 1 + 13, '未核对清单应为表头 + 13 行');
    await fsp.rm(exportPath, { force: true });

    // 异常 CSV 导出
    await page.locator('#btnExport').click();
    await page.locator('#exportModal').waitFor({ state: 'visible' });
    const [csvDownload] = await Promise.all([page.waitForEvent('download'), page.locator('#btnExportUnknownCsv').click()]);
    const csvPath = path.join(os.tmpdir(), 'asset-check-e2e-' + Date.now() + '.csv');
    await csvDownload.saveAs(csvPath);
    const csv = await fsp.readFile(csvPath, 'utf8');
    assert(csv.charCodeAt(0) === 0xfeff, '异常 CSV 应包含 BOM');
    assert(csv.includes('9999000011'), '异常 CSV 应包含未匹配编号');
    await fsp.rm(csvPath, { force: true });

    // 异常弹窗
    await page.locator('#statUnknownBtn').click();
    await page.locator('#unknownModal').waitFor({ state: 'visible' });
    eq(await page.locator('#unknownList .unknown-item').count(), 1);
    await page.waitForTimeout(260);
    await page.screenshot({ path: path.join(shotDir, 'desktop-unknown-modal.png') });
    await page.locator('#unknownModal .modal-foot [data-close]').click();

    // 刷新后仍保留
    await page.waitForTimeout(350);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForFunction(() => !document.querySelector('#workspace').hidden, null, { timeout: 10000 });
    eq(await page.locator('#statTotal').innerText(), '15');
    eq(await page.locator('#statMatched').innerText(), '2');
    eq(await page.locator('#statUnknown').innerText(), '1');
    await page.locator('#filterChips [data-filter=checked]').click();
    eq(await page.locator('#ledgerList .ledger-row').count(), 2, '刷新后列表应显示已核对的 2 行');
    await page.locator('#filterChips [data-filter=all]').click();

    // 导入 CSV：有记录时先确认；取消不丢数据，确认后替换
    await page.locator('#ledgerFile').setInputFiles(path.join(root, 'examples', '示例台账_带标题行.csv'));
    await page.locator('#importModal').waitFor({ state: 'visible' });
    assert((await page.locator('#importHint').innerText()).includes('5 行有编号'), 'CSV 应解析出 5 行');
    assert((await page.locator('#importNote').innerText()).includes('清空'), '已有记录时导入应提示会清空记录');
    await page.locator('#btnConfirmImport').click();
    await page.locator('#confirmModal').waitFor({ state: 'visible' });
    await page.locator('#btnConfirmCancel').click();
    await page.waitForTimeout(120);
    eq(await page.locator('#statTotal').innerText(), '15', '取消替换后应保留原台账');
    await page.locator('#ledgerFile').setInputFiles(path.join(root, 'examples', '示例台账_带标题行.csv'));
    await page.locator('#importModal').waitFor({ state: 'visible' });
    await page.locator('#btnConfirmImport').click();
    await page.locator('#confirmModal').waitFor({ state: 'visible' });
    await page.locator('#btnConfirmOk').click();
    await page.waitForTimeout(350);
    eq(await page.locator('#statTotal').innerText(), '5');
    eq(await page.locator('#statMatched').innerText(), '0');
    assert((await page.locator('#ledgerMeta').innerText()).includes('示例台账_带标题行.csv'));

    // 清空核对记录（保留台账）
    await page.locator('#ledgerList .ledger-row').first().locator('[data-toggle-code]').click();
    await page.waitForTimeout(100);
    eq(await page.locator('#statMatched').innerText(), '1');
    await page.locator('#btnReset').click();
    await page.locator('#confirmModal').waitFor({ state: 'visible' });
    await page.locator('#btnConfirmOk').click();
    await page.waitForTimeout(200);
    eq(await page.locator('#statTotal').innerText(), '5');
    eq(await page.locator('#statMatched').innerText(), '0');
    eq(errors.length, 0, '页面不应有 JS 错误：' + errors.join(' | '));
    await context.close();
  });

  // 2. 单文件离线版（file://）
  await check('离线单文件：file:// 直接打开，内置引擎识别两张标签照片', async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'zh-CN' });
    const page = await context.newPage();
    const errors = trackErrors(page);
    await page.goto(pathToFileURL(path.join(root, '资产盘点助手.html')).href, { waitUntil: 'load' });
    assert(await page.locator('#emptyState').isVisible(), '离线文件应能正常渲染引导页');
    assert(await page.evaluate(() => Array.isArray(window.ASSET_IMPORT_PRESETS) && window.ASSET_IMPORT_PRESETS.length === 3 && window.ASSET_IMPORT_PRESETS[0].sheets.length === 33 && window.ASSET_IMPORT_PRESETS[1].sheets.length === 38 && window.ASSET_IMPORT_PRESETS[2].sheets.length === 49), '离线单文件应内嵌高一、高二、高三导入预设');
    await page.locator('#btnPreset').click();
    await page.locator('#presetModal').waitFor({ state: 'visible' });
    eq(await page.locator('#presetScope option').count(), 34, '离线单文件默认高一预设应可选择全部或 33 个区域');
    await page.locator('#presetModal .modal-head [data-close="presetModal"]').click();
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(shotDir, 'mobile-empty.png'), fullPage: true });
    await page.waitForFunction(() => /就绪|失败/.test(document.querySelector('#engineBadgeText').textContent), null, { timeout: 30000 });
    assert((await page.locator('#engineBadgeText').innerText()).includes('就绪'), '离线单文件应成功加载内联解码 Worker');
    await uploadPhoto(page, path.join(root, 'samples', 'switch.jpg'));
    eq(await page.locator('#resultCard').getAttribute('data-state'), 'match');
    eq(await page.locator('#resultCode').innerText(), '1003047181');
    await uploadPhoto(page, path.join(root, 'samples', 'monitor.jpg'));
    eq(await page.locator('#resultCode').innerText(), '1003050268');
    eq(await page.locator('#ledgerList .ledger-row').count(), 2, '记录模式应列出 2 个已记录编号');
    eq(await page.evaluate(() => window.__assetApp.getState().ledger), null, '离线记录模式不应载入示例台账');
    const overflow = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
    eq(overflow.sw, overflow.iw, '手机宽度下不应出现横向滚动');
    await page.waitForTimeout(2700);
    await page.screenshot({ path: path.join(shotDir, 'mobile-workspace.png'), fullPage: true });
    eq(errors.length, 0, '离线页面不应有 JS 错误：' + errors.join(' | '));
    await context.close();
  });

  // 3. 局域网 HTTP 手机访问（无 getUserMedia 权限时改用拍照）
  const lanIp = lanAddress();
  if (lanIp) {
    await check('手机经局域网 HTTP 访问：禁用实时连扫、明确提示，拍照识别仍可用', async () => {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'zh-CN' });
      const page = await context.newPage();
      const errors = trackErrors(page);
      let reachable = false;
      try {
        const resp = await page.goto(`http://${lanIp}:${port}`, { waitUntil: 'networkidle', timeout: 8000 });
        reachable = !!(resp && resp.ok);
      } catch (e) {}
      if (!reachable) { console.log('    （当前网络环境无法通过局域网 IP 回环访问，跳过）'); await context.close(); return; }
      await page.waitForTimeout(200);
      assert(await page.evaluate(() => window.isSecureContext === false), '局域网 HTTP 应为非安全上下文');
      assert(await page.locator('#btnCamera').isDisabled(), '非 HTTPS 下实时连扫按钮应禁用');
      assert(await page.locator('#insecureTip').isVisible(), '应显示 HTTP 拍照提示');
      await uploadPhoto(page, path.join(root, 'samples', 'switch.jpg'));
      eq(await page.locator('#resultCard').getAttribute('data-state'), 'match');
      eq(await page.locator('#resultCode').innerText(), '1003047181');
      const overflow = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
      eq(overflow.sw, overflow.iw, '手机宽度下不应出现横向滚动');
      eq(errors.length, 0, '局域网页面不应有 JS 错误：' + errors.join(' | '));
      await context.close();
    });
  }

  // 3.5 PWA 离线缓存：Service Worker 生效后断网刷新仍可扫码
  await check('PWA 离线：Service Worker 缓存生效后断网刷新，仍能导入示例并识别标签照片', async () => {
    const context = await browser.newContext({ viewport: { width: 1200, height: 900 }, locale: 'zh-CN' });
    const page = await context.newPage();
    const errors = trackErrors(page);
    await page.goto(base, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => !!(navigator.serviceWorker && navigator.serviceWorker.controller), null, { timeout: 15000 });
    await context.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 15000 });
    assert(await page.locator('#emptyState').isVisible(), '断网刷新后应仍能从缓存打开应用');
    assert(await page.evaluate(() => !!(window.ASSET_IMPORT_PRESETS && window.ASSET_IMPORT_PRESETS.length === 3 && window.ASSET_IMPORT_PRESETS[0] && window.ASSET_IMPORT_PRESETS[0].sheets.length === 33 && window.ASSET_IMPORT_PRESETS[1] && window.ASSET_IMPORT_PRESETS[1].sheets.length === 38 && window.ASSET_IMPORT_PRESETS[2] && window.ASSET_IMPORT_PRESETS[2].sheets.length === 49)), '断网状态下应能从缓存加载高一、高二、高三导入预设');
    await page.waitForFunction(() => /就绪|失败/.test(document.querySelector('#engineBadgeText').textContent), null, { timeout: 30000 });
    assert((await page.locator('#engineBadgeText').innerText()).includes('就绪'), '离线状态下 WASM 识别引擎应从缓存加载');
    await uploadPhoto(page, path.join(root, 'samples', 'monitor.jpg'));
    eq(await page.locator('#resultCard').getAttribute('data-state'), 'match');
    eq(await page.locator('#resultCode').innerText(), '1003050268');
    eq(errors.length, 0, '离线页面不应有 JS 错误：' + errors.join(' | '));
    await context.setOffline(false);
    await context.close();
  });

  // 4. 实时连扫：WASM 路径（真实 fake webcam 视频流）
  if (fakeVideoReady) {
    await check('实时连扫（WASM）：自动开启摄像头 → 识别 → 同一标签持续停留只记一次 → 移开再扫提示重复', async () => {
      const liveBrowser = await chromium.launch({ executablePath: browserPath, headless: true, args: [
        '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--use-file-for-fake-video-capture=' + y4m, '--autoplay-policy=no-user-gesture-required'
      ] });
      try {
        const context = await liveBrowser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN', permissions: ['camera'] });
        const page = await context.newPage();
        const errors = trackErrors(page);
        await page.goto(base, { waitUntil: 'networkidle' });
        await page.waitForFunction(() => document.querySelector('#engineBadgeText').textContent.includes('就绪'));
        const t0 = Date.now();
        await page.locator('#btnCamera').click();
        await page.waitForFunction(() => !document.querySelector('#livePill').hidden, null, { timeout: 15000 });
        await page.waitForFunction(() => (window.__assetApp.getState()?.scans?.['1003050268']?.count || 0) >= 1, null, { timeout: 15000 });
        const firstMs = Date.now() - t0;
        const firstPerf = await page.locator('#scanPerf').innerText();
        assert(/WASM识别|系统识别/.test(await page.locator('#engineBadgeText').innerText()), '实时连扫应进入识别模式');
        assert(firstPerf.includes('解码'), '应显示实时解码耗时：' + firstPerf);
        await page.waitForTimeout(550);
        eq(await page.evaluate(() => window.__assetApp.getState().scans['1003050268'].count), 1, '同一标签持续停留时不应重复计数');
        await page.waitForFunction(() => (window.__assetApp.getState()?.scans?.['1003050268']?.count || 0) >= 2, null, { timeout: 12000 });
        eq(await page.locator('#resultCard').getAttribute('data-state'), 'duplicate');
        eq(await page.evaluate(() => window.__assetApp.getState().scans['1003050268'].count), 2, '记录模式重复扫描只累计次数');
        eq(await page.evaluate(() => Object.keys(window.__assetApp.getState().scans).length), 1, '持续连扫不应新增重复编号');
        await page.screenshot({ path: path.join(shotDir, 'desktop-live-camera.png') });
        await page.locator('#btnCamera').click();
        await page.waitForTimeout(250);
        eq(await page.locator('#btnCameraText').innerText(), '开启摄像头连扫');
        assert(await page.locator('#insecureTip').isHidden(), 'localhost 不应显示 HTTP 限制提示');
        console.log(`    （首次识别 ${firstMs}ms；${firstPerf}）`);
        eq(errors.length, 0, '实时连扫不应有 JS 错误：' + errors.join(' | '));
      } finally { await liveBrowser.close(); }
    });

    // 5. 实时连扫：系统 BarcodeDetector 路径（用桩模拟 Android Chrome 的原生识别器）
    await check('实时连扫（系统识别）：优先使用 BarcodeDetector，持续停留去重、移开后重复', async () => {
      const liveBrowser = await chromium.launch({ executablePath: browserPath, headless: true, args: [
        '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--use-file-for-fake-video-capture=' + y4m, '--autoplay-policy=no-user-gesture-required'
      ] });
      try {
        const context = await liveBrowser.newContext({ viewport: { width: 1200, height: 900 }, locale: 'zh-CN', permissions: ['camera'] });
        await context.addInitScript(() => {
          class FakeBarcodeDetector {
            static getSupportedFormats() { return Promise.resolve(['code_128', 'qr_code']); }
            constructor(opts) { window.__fakeOpts = opts; window.__fakeCalls = 0; }
            async detect() {
              window.__fakeCalls++;
              const c = window.__fakeCalls;
              await new Promise(r => setTimeout(r, 8));
              if (c <= 18 || (c >= 75 && c <= 95)) return [{ rawValue: '1003050268', format: 'code_128' }];
              return [];
            }
          }
          window.BarcodeDetector = FakeBarcodeDetector;
        });
        const page = await context.newPage();
        const errors = trackErrors(page);
        await page.goto(base, { waitUntil: 'networkidle' });
        await page.locator('#btnCamera').click();
        await page.waitForFunction(() => (window.__assetApp.getState()?.scans?.['1003050268']?.count || 0) >= 1, null, { timeout: 10000 });
        assert((await page.locator('#engineBadgeText').innerText()).includes('系统识别'), '应优先使用系统识别');
        assert((await page.locator('#scanPerf').innerText()).includes('系统识别'), '性能条应显示系统识别');
        await page.waitForTimeout(220);
        eq(await page.evaluate(() => window.__assetApp.getState().scans['1003050268'].count), 1, '持续停留去重');
        await page.waitForFunction(() => (window.__assetApp.getState()?.scans?.['1003050268']?.count || 0) >= 2, null, { timeout: 10000 });
        eq(await page.locator('#resultCard').getAttribute('data-state'), 'duplicate');
        await page.locator('#btnCamera').click();
        await page.waitForTimeout(150);
        eq(errors.length, 0, '系统识别路径不应有 JS 错误：' + errors.join(' | '));
      } finally { await liveBrowser.close(); }
    });
  } else {
    console.log('  - 未找到 fake-camera Y4M，跳过实时连扫测试');
  }
} finally {
  if (browser) await browser.close().catch(() => {});
  server.kill();
  signServer.kill();
  await fsp.rm(signDataDir, { recursive: true, force: true }).catch(() => {});
  await fsp.rm(y4m, { force: true }).catch(() => {});
}

if (failures.length) {
  console.error(`\n端到端测试失败 ${failures.length} 项，通过 ${passed} 项。\n`);
  process.exit(1);
} else {
  console.log(`\n浏览器端到端测试全部通过：${passed} 项\n`);
  process.exit(0);
}
