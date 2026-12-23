/*
 * 条码解码 Worker。
 * 多文件版通过 vendor/zxing_reader.js + vendor/zxing_reader.wasm 加载；
 * 单文件离线版由 build 脚本把 zxing_reader.js 与 base64 形式的 wasm 一起内联。
 */
/* global ZXingWASM */
if (typeof ZXingWASM === 'undefined') {
  importScripts('vendor/zxing_reader.js');
}

var readyPromise = null;
var READER_FORMATS = [
  'Code128', 'Code39', 'Code93', 'Codabar', 'ITF',
  'EAN13', 'EAN8', 'UPCA', 'UPCE', 'QRCode'
];

function base64ToBytes(b64) {
  var binary = atob(b64);
  var len = binary.length;
  var bytes = new Uint8Array(len);
  for (var i = 0; i < len; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function ensureReady(cfg) {
  if (readyPromise) return readyPromise;
  cfg = cfg || {};
  var overrides;
  if (cfg.wasmBase64) {
    overrides = { wasmBinary: base64ToBytes(cfg.wasmBase64) };
  } else {
    var wasmUrl = cfg.wasmUrl || new URL('vendor/zxing_reader.wasm', self.location.href).href;
    overrides = { locateFile: function () { return wasmUrl; } };
  }
  readyPromise = ZXingWASM.prepareZXingModule({ overrides: overrides, fireImmediately: true }).then(function () {
    return true;
  });
  return readyPromise;
}

self.onmessage = async function (event) {
  var msg = event.data || {};
  var id = msg.id;
  try {
    if (msg.type === 'init') {
      await ensureReady(msg);
      self.postMessage({ id: id, type: 'ready', formats: READER_FORMATS });
      return;
    }
    if (msg.type !== 'decode') return;
    await ensureReady(msg);
    var width = msg.width | 0;
    var height = msg.height | 0;
    var buffer = msg.buffer;
    if (!buffer || !width || !height) throw new Error('无效的图像数据');
    var pixels = new Uint8ClampedArray(buffer);
    var imageData = { data: pixels, width: width, height: height };
    var opts = Object.assign({
      formats: READER_FORMATS,
      tryHarder: false,
      tryRotate: false,
      tryInvert: false,
      tryDownscale: false,
      tryDenoise: false,
      maxNumberOfSymbols: 4,
      minLineCount: 2
    }, msg.options || {});
    opts.formats = READER_FORMATS;
    var t0 = performance.now();
    var results = await ZXingWASM.readBarcodes(imageData, opts);
    var hits = [];
    for (var i = 0; i < results.length; i++) {
      var r = results[i];
      if (!r || !r.text || r.isValid === false || r.error) continue;
      // 保留前导 0，不做 Number 转换；只去掉控制字符和首尾空白。
      var text = String(r.text).replace(/[\u0000-\u001f\u007f]/g, '').trim();
      if (!text) continue;
      hits.push({
        text: text,
        format: r.format || '',
        isValid: r.isValid !== false,
        rotation: r.rotation || 0,
        lineCount: r.lineCount || 0
      });
    }
    self.postMessage({
      id: id,
      type: 'result',
      hits: hits,
      elapsedMs: performance.now() - t0
    });
  } catch (err) {
    self.postMessage({
      id: id,
      type: 'error',
      error: (err && err.message) ? err.message : String(err)
    });
  }
};
