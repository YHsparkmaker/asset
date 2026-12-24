import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const pub = path.join(root, 'public');

async function copy(from, to) {
  await fs.mkdir(path.dirname(to), { recursive: true });
  await fs.copyFile(from, to);
}
async function read(rel) {
  return fs.readFile(path.join(root, rel), 'utf8');
}
function inlineScript(code) {
  return code.replace(/<\/script/gi, '<\\/script');
}

console.log('1/4 复制解码器、表格库和应用源码到 public/ …');
await fs.mkdir(path.join(pub, 'vendor'), { recursive: true });
await copy(path.join(root, 'node_modules/xlsx/dist/xlsx.full.min.js'), path.join(pub, 'vendor/xlsx.full.min.js'));
await copy(path.join(root, 'node_modules/zxing-wasm/dist/iife/reader/index.js'), path.join(pub, 'vendor/zxing_reader.js'));
await copy(path.join(root, 'node_modules/zxing-wasm/dist/reader/zxing_reader.wasm'), path.join(pub, 'vendor/zxing_reader.wasm'));
for (const f of ['core.js', 'decoder.js', 'app.js', 'decoder-worker.js', 'report.js', 'pdf-sign.js']) {
  await copy(path.join(root, 'src', f), path.join(pub, f));
}

console.log('2/4 生成 Service Worker 与版本缓存 …');
const shellFiles = [
  'index.html', 'styles.css', 'app.js', 'core.js', 'decoder.js', 'decoder-worker.js',
  'presets-data.js',
  'report.js', 'pdf-sign.js',
  'vendor/xlsx.full.min.js', 'vendor/zxing_reader.js', 'vendor/zxing_reader.wasm',
  'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png'
];
const hash = crypto.createHash('sha256');
for (const rel of shellFiles) hash.update(await fs.readFile(path.join(pub, rel)));
hash.update(await read('src/sw.template.js'));
const buildHash = hash.digest('hex').slice(0, 12);
const sw = (await read('src/sw.template.js')).replaceAll('__BUILD_HASH__', buildHash);
await fs.writeFile(path.join(pub, 'sw.js'), sw, 'utf8');

console.log('3/4 构建单文件离线版 资产盘点助手.html …');
let html = await read('public/index.html');
const css = await read('public/styles.css');
const svgIcon = await read('public/icons/icon.svg');
const xlsx = await read('public/vendor/xlsx.full.min.js');
const coreJs = await read('public/core.js');
const decoderJs = await read('public/decoder.js');
const presetsJs = await read('public/presets-data.js');
const reportJs = await read('public/report.js');
const pdfSignJs = await read('public/pdf-sign.js');
const appJs = await read('public/app.js');
const workerVendor = await read('public/vendor/zxing_reader.js');
const workerBody = await read('src/decoder-worker.js');
const wasm = await fs.readFile(path.join(pub, 'vendor/zxing_reader.wasm'));
const wasmB64 = wasm.toString('base64');

html = html.replace(/[ \t]*<link rel="manifest"[^>]*>\r?\n/, () => '');
html = html.replace(/[ \t]*<link rel="stylesheet" href="styles.css">/, () => '<style>\n' + css + '\n</style>');
html = html.replace(/[ \t]*<link rel="icon"[^>]*>/, () => '  <link rel="icon" href="data:image/svg+xml;base64,' + Buffer.from(svgIcon, 'utf8').toString('base64') + '">');
html = html.replace(/[ \t]*<link rel="apple-touch-icon"[^>]*>\r?\n/, () => '');
const bootScript = '<script>window.__ASSET_SINGLE_FILE__=true;window.__ZXING_WASM_BASE64__="' + wasmB64 + '";</script>\n  <script>\n' + inlineScript(xlsx) + '\n  </script>';
html = html.replace('  <script src="vendor/xlsx.full.min.js"></script>', () => '  ' + bootScript);
html = html.replace('  <script src="core.js"></script>', () => '  <script>\n' + inlineScript(coreJs) + '\n  </script>');
html = html.replace('  <script src="decoder.js"></script>', () => '  <script>\n' + inlineScript(decoderJs) + '\n  </script>');
html = html.replace('  <script src="presets-data.js"></script>', () => '  <script>\n' + inlineScript(presetsJs) + '\n  </script>');
html = html.replace('  <script src="report.js"></script>', () => '  <script>\n' + inlineScript(reportJs) + '\n  </script>');
html = html.replace('  <script src="pdf-sign.js"></script>', () => '  <script>\n' + inlineScript(pdfSignJs) + '\n  </script>');
html = html.replace('  <script src="app.js"></script>', () => '  <script>\n' + inlineScript(appJs) + '\n  </script>');
const workerInline = '<script type="text/plain" id="inline-worker-src">\n' + inlineScript(workerVendor) + '\n' + inlineScript(workerBody) + '\n</script>\n';
const bodyClose = html.lastIndexOf('</body>');
if (bodyClose < 0) throw new Error('未找到 </body>，无法注入内联 Worker。');
html = html.slice(0, bodyClose) + workerInline + html.slice(bodyClose);
if (/\n  <script src="(vendor\/xlsx\.full\.min\.js|core\.js|decoder\.js|presets-data\.js|report\.js|pdf-sign\.js|app\.js)"><\/script>/.test(html)) {
  throw new Error('单文件内联脚本替换失败，请检查 index.html 中的 script 标签。');
}
await fs.mkdir(path.join(root, 'dist'), { recursive: true });
await fs.writeFile(path.join(root, '资产盘点助手.html'), html, 'utf8');
await fs.writeFile(path.join(root, 'dist', '资产盘点助手.html'), html, 'utf8');
const sizeMb = (Buffer.byteLength(html, 'utf8') / 1024 / 1024).toFixed(2);

console.log('4/4 完成：');
console.log('  public/          静态站点（可部署到任意 HTTPS 静态托管）');
console.log('  资产盘点助手.html  单文件离线版（' + sizeMb + ' MB），双击即可在电脑浏览器打开');
console.log('  dist/资产盘点助手.html  同上，供部署或拷贝到手机');
console.log('  build hash: ' + buildHash);
