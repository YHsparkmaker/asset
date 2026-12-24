import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn as spawnChild } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
const SIGN_ORIGIN = (process.env.ASSET_SIGN_ORIGIN || '').replace(/\/+$/, '');
const OPEN_BROWSER = process.argv.includes('--open');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
};

function getLanAddresses() {
  const list = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) list.push({ name, address: net.address });
    }
  }
  return list;
}
const VIRTUAL_ADAPTER = /(vethernet|vmware|vmnet|virtualbox|vbox|hyper-v|wsl|docker|tailscale|zerotier|hamachi|loopback|\btun\d?\b|\btap\d?\b|utun|veth|^br-)/i;

const server = http.createServer(async (req, res) => {
  try {
    if (!req.url) { res.writeHead(400); res.end('Bad request'); return; }
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, app: 'asset-check-assistant', version: '1.0.0' }));
      return;
    }
    // 本地开发：把 /api/* 代理到在线签发服务（生产环境由 Nginx 代理到同一后端）
    if (SIGN_ORIGIN && url.pathname.startsWith('/api/')) {
      const target = new URL(url.pathname + url.search, SIGN_ORIGIN);
      const proxyHeaders = { 'x-real-ip': req.socket.remoteAddress || '' };
      if (req.headers['content-type']) proxyHeaders['content-type'] = req.headers['content-type'];
      if (req.headers['content-length']) proxyHeaders['content-length'] = req.headers['content-length'];
      if (req.headers['x-sign-passcode']) proxyHeaders['x-sign-passcode'] = req.headers['x-sign-passcode'];
      const upstream = http.request({
        protocol: target.protocol, hostname: target.hostname, port: target.port,
        method: req.method, path: target.pathname + target.search,
        headers: proxyHeaders
      }, (up) => {
        res.writeHead(up.statusCode || 502, up.headers);
        up.pipe(res);
      });
      upstream.on('error', () => {
        if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, message: '在线签发服务不可用' }));
      });
      req.pipe(upstream);
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }); res.end('Method Not Allowed'); return;
    }
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === '/') pathname = '/index.html';
    const target = path.resolve(ROOT, '.' + pathname);
    if (target !== ROOT && !target.startsWith(ROOT + path.sep)) {
      res.writeHead(403); res.end('Forbidden'); return;
    }
    let stat;
    try { stat = await fsp.stat(target); } catch { stat = null; }
    if (!stat || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }
    const ext = path.extname(target).toLowerCase();
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': ext === '.html' || path.basename(target) === 'sw.js' ? 'no-cache' : 'no-cache'
    };
    res.writeHead(200, headers);
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(target).pipe(res);
  } catch (err) {
    console.error('server error:', err);
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('500 Internal Server Error');
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`端口 ${PORT} 已被占用。请关闭占用该端口的程序，或用其他端口启动：`);
    console.error(`  PowerShell: $env:PORT=8090; npm start`);
    process.exit(1);
  }
  throw err;
});

server.listen(PORT, HOST, () => {
  const lan = getLanAddresses();
  const preferred = lan.filter(x => !VIRTUAL_ADAPTER.test(x.name));
  const others = lan.filter(x => VIRTUAL_ADAPTER.test(x.name));
  console.log('');
  console.log('  资产盘点助手 · 本地服务已启动');
  console.log('  ─────────────────────────────────────────────');
  console.log(`  电脑本机：  http://localhost:${PORT}`);
  const mainList = preferred.length ? preferred : others;
  for (const item of mainList) console.log(`  同一 Wi-Fi：http://${item.address}:${PORT}  （${item.name}）`);
  const extraList = preferred.length ? others : [];
  if (extraList.length) console.log(`  其他虚拟网卡（上面的地址打不开时再试）：${extraList.map(x => `http://${x.address}:${PORT}（${x.name}）`).join('  ')}`);
  console.log('');
  console.log('  手机使用：与电脑连接同一 Wi-Fi，打开上面的“同一 Wi-Fi”地址，');
  console.log('            点击“拍照识别”即可直接调用手机相机（无需 HTTPS）。');
  console.log('  实时连扫：仅 HTTPS 或电脑本机 localhost 可用；可将 public/ 部署到任意 HTTPS 静态托管。');
  console.log('  单文件版：直接双击项目根目录的“资产盘点助手.html”也可离线使用。');
  console.log('  按 Ctrl+C 停止服务。');
  console.log('');
  if (OPEN_BROWSER) {
    const url = `http://localhost:${PORT}`;
    try {
      if (process.platform === 'win32') spawnChild('cmd', ['/c', 'start', '', url], { stdio: 'ignore', detached: true }).unref();
      else if (process.platform === 'darwin') spawnChild('open', [url], { stdio: 'ignore', detached: true }).unref();
      else spawnChild('xdg-open', [url], { stdio: 'ignore', detached: true }).unref();
    } catch (e) { /* 打开浏览器失败不影响服务本身 */ }
  }
});
