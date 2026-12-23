/*
 * 标签照片识别准确率 / 耗时基准。
 * 输入：samples/monitor.jpg、samples/switch.jpg 以及 samples/variants/ 下的旋转、缩放、暗光、低对比、轻微模糊变体。
 * 运行：npm run bench（需要先 npm run build 或 npm run test:e2e 生成 public/）
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
function findBrowser() {
  const list = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].filter(Boolean);
  for (const p of list) if (fs.existsSync(p)) return p;
  throw new Error('未找到 Chrome / Edge，可通过环境变量 CHROME_PATH 指定');
}
function freePort() { return new Promise((resolve, reject) => { const s = net.createServer(); s.on('error', reject); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); }); }
async function waitForServer(port) { for (let i = 0; i < 60; i++) { try { const r = await fetch(`http://127.0.0.1:${port}/healthz`); if (r.ok) return true; } catch (e) {} await new Promise(r => setTimeout(r, 100)); } return false; }

if (!fs.existsSync(path.join(root, 'public', 'app.js'))) {
  console.error('请先运行：npm run build');
  process.exit(1);
}
const port = await freePort();
const server = spawn(process.execPath, [path.join(root, 'server.mjs')], { cwd: root, env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' }, stdio: 'ignore' });
if (!(await waitForServer(port))) { server.kill(); throw new Error('本地服务启动失败'); }

const files = ['samples/monitor.jpg', 'samples/switch.jpg'];
const variantDir = path.join(root, 'samples', 'variants');
if (fs.existsSync(variantDir)) {
  for (const f of fs.readdirSync(variantDir).filter(f => /\.(jpe?g|png)$/i.test(f)).sort()) files.push('samples/variants/' + f);
}

const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
const results = [];
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'zh-CN' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${port}`, { waitUntil: 'networkidle' });
  await page.locator('#btnDemo').click();
  await page.waitForFunction(() => document.querySelector('#engineBadgeText').textContent.includes('就绪'));
  for (const rel of files) {
    const expected = rel.includes('switch') ? '1003047181' : '1003050268';
    const kind = rel.includes('monitor') ? 'monitor' : 'switch';
    const variant = rel.startsWith('samples/variants/') ? path.basename(rel, path.extname(rel)).replace(kind + '_', '') : '原图';
    const t0 = Date.now();
    await page.locator('#photoInput').setInputFiles(path.join(root, rel));
    await page.waitForFunction(() => document.querySelector('#photoBusy').hidden && !document.querySelector('#btnPhoto').disabled, null, { timeout: 60000 });
    await page.waitForTimeout(50);
    const wallMs = Date.now() - t0;
    const state = await page.locator('#resultCard').getAttribute('data-state');
    const code = await page.locator('#resultCode').innerText();
    const perf = await page.locator('#scanPerf').innerText();
    const m = perf.match(/用时\s*([\d.]+)\s*秒/);
    const decodeMs = m ? Math.round(parseFloat(m[1]) * 1000) : wallMs;
    const ok = (state === 'match' || state === 'duplicate') && code === expected;
    results.push({ file: rel, label: kind + ' / ' + variant, expected, got: code, ok, state, decodeMs, wallMs, perf });
  }
  await context.close();
  if (errors.length) console.warn('页面错误：', errors);
} finally {
  await browser.close();
  server.kill();
}

const total = results.length;
const passed = results.filter(r => r.ok).length;
const okTimes = results.filter(r => r.ok).map(r => r.decodeMs).sort((a, b) => a - b);
const median = okTimes.length ? okTimes[Math.floor(okTimes.length / 2)] : 0;
const p90 = okTimes.length ? okTimes[Math.min(okTimes.length - 1, Math.ceil(okTimes.length * 0.9) - 1)] : 0;
console.log('\n照片识别基准（解码耗时，单位 ms；wall 为含界面操作的端到端耗时）');
console.log('图片'.padEnd(22) + '结果'.padEnd(6) + '解码ms'.padStart(8) + 'wall'.padStart(8) + '  策略');
for (const r of results) {
  console.log(r.label.padEnd(22) + (r.ok ? 'PASS' : 'FAIL').padEnd(6) + String(r.decodeMs).padStart(8) + String(r.wallMs).padStart(8) + '  ' + r.perf.replace(/^照片识别\s*·\s*/, ''));
}
console.log(`\n准确率：${passed}/${total}（${(passed / total * 100).toFixed(1)}%）；成功样本解码耗时中位数 ${median}ms，P90 ${p90}ms`);
const outDir = path.join(root, 'benchmarks');
await fsp.mkdir(outDir, { recursive: true });
const payload = { generatedAt: new Date().toISOString(), browser: findBrowser(), total, passed, accuracy: passed / total, medianDecodeMs: median, p90DecodeMs: p90, results };
await fsp.writeFile(path.join(outDir, 'photo-benchmark.json'), JSON.stringify(payload, null, 2), 'utf8');
console.log('结果已保存：benchmarks/photo-benchmark.json');
if (passed !== total) process.exit(1);
