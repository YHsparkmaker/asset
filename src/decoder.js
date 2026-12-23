(function (global) {
  'use strict';

  var Core = global.AssetCore;

  function DecoderClient() {
    this.worker = null;
    this.seq = 0;
    this.pending = new Map();
    this.readyPromise = null;
    this.workerUrl = null;
    this.lastInitConfig = null;
  }

  DecoderClient.prototype._spawn = function () {
    if (this.worker) return;
    var inlineSrc = document.getElementById('inline-worker-src');
    if (inlineSrc) {
      var blob = new Blob([inlineSrc.textContent], { type: 'text/javascript' });
      this.workerUrl = URL.createObjectURL(blob);
      this.worker = new Worker(this.workerUrl);
    } else {
      this.worker = new Worker('decoder-worker.js');
    }
    var self = this;
    this.worker.onmessage = function (ev) {
      var msg = ev.data || {};
      var pending = self.pending.get(msg.id);
      if (!pending) return;
      self.pending.delete(msg.id);
      if (msg.type === 'error') pending.reject(new Error(msg.error || '解码器异常'));
      else pending.resolve(msg);
    };
    this.worker.onerror = function (ev) {
      var err = new Error((ev && ev.message) || '解码线程加载失败');
      self.pending.forEach(function (p) { p.reject(err); });
      self.pending.clear();
      self.worker = null;
      self.readyPromise = null;
    };
  };

  DecoderClient.prototype.init = function () {
    if (this.readyPromise) return this.readyPromise;
    var self = this;
    this._spawn();
    this.readyPromise = new Promise(function (resolve, reject) {
      var id = ++self.seq;
      var timer = setTimeout(function () {
        if (self.pending.has(id)) {
          self.pending.delete(id);
          reject(new Error('识别引擎加载超时'));
        }
      }, 25000);
      self.pending.set(id, {
        resolve: function (msg) { clearTimeout(timer); resolve(msg); },
        reject: function (err) { clearTimeout(timer); reject(err); }
      });
      var cfg = {
        type: 'init',
        id: id,
        wasmBase64: global.__ZXING_WASM_BASE64__ || '',
        wasmUrl: new URL('vendor/zxing_reader.wasm', global.location.href).href
      };
      self.lastInitConfig = cfg;
      self.worker.postMessage(cfg);
    });
    this.readyPromise.catch(function () { self.readyPromise = null; });
    return this.readyPromise;
  };

  DecoderClient.prototype.decode = function (imageData, options) {
    var self = this;
    return this.init().then(function () {
      return new Promise(function (resolve, reject) {
        var id = ++self.seq;
        if (!self.worker) self._spawn();
        self.pending.set(id, { resolve: resolve, reject: reject });
        var buffer = imageData.data.buffer;
        try {
          self.worker.postMessage({
            id: id,
            type: 'decode',
            buffer: buffer,
            width: imageData.width,
            height: imageData.height,
            options: options || {}
          }, [buffer]);
        } catch (err) {
          self.pending.delete(id);
          reject(err);
        }
      });
    });
  };

  DecoderClient.prototype.terminate = function () {
    if (this.worker) this.worker.terminate();
    this.worker = null;
    this.readyPromise = null;
    this.pending.forEach(function (p) { p.reject(new Error('解码器已停止')); });
    this.pending.clear();
    if (this.workerUrl) { URL.revokeObjectURL(this.workerUrl); this.workerUrl = null; }
  };

  /* ---------- 照片解码：整图优先，困难照片再做多区域 × 多角度纠偏 ---------- */

  function loadBitmap(file) {
    if (typeof createImageBitmap === 'function') {
      return createImageBitmap(file).catch(function () { return loadWithImg(file); });
    }
    return loadWithImg(file);
  }

  function loadWithImg(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('无法读取这张图片，请换一张 JPG/PNG 照片')); };
      img.src = url;
    });
  }

  function makeCanvas(w, h) {
    var c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  }

  function drawScaled(source, sw, sh, maxSide) {
    var scale = Math.min(1, maxSide / Math.max(sw, sh));
    var w = Math.max(1, Math.round(sw * scale));
    var h = Math.max(1, Math.round(sh * scale));
    var c = makeCanvas(w, h);
    var ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, w, h);
    return c;
  }

  function rotateCanvas(src, angleCCW) {
    if (!angleCCW) return src;
    var rad = angleCCW * Math.PI / 180;
    var cos = Math.abs(Math.cos(rad));
    var sin = Math.abs(Math.sin(rad));
    var w = src.width, h = src.height;
    var out = makeCanvas(w * cos + h * sin, w * sin + h * cos);
    var ctx = out.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.translate(out.width / 2, out.height / 2);
    // canvas 的 y 轴向下；负角度表示视觉上的逆时针旋转。
    ctx.rotate(-rad);
    ctx.drawImage(src, -w / 2, -h / 2);
    return out;
  }

  function canvasImageData(canvas) {
    return canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height);
  }

  // 先试最可能包含标签的中央区域，再试四周；每个区域优先试 0°，然后按常见手机拍摄倾角往返尝试。
  var CROP_REGIONS = [
    { name: '中央区域', x: 0.12, y: 0.16, w: 0.76, h: 0.68, target: 1800 },
    { name: '中部横带', x: 0.04, y: 0.22, w: 0.92, h: 0.56, target: 1800 },
    { name: '中上区域', x: 0.08, y: 0.08, w: 0.84, h: 0.56, target: 1800 },
    { name: '中下区域', x: 0.08, y: 0.34, w: 0.84, h: 0.58, target: 1800 },
    { name: '左半区域', x: 0.02, y: 0.18, w: 0.56, h: 0.66, target: 1600 },
    { name: '右半区域', x: 0.42, y: 0.18, w: 0.56, h: 0.66, target: 1600 }
  ];

  // 先试 5° 是实测手机拍标签最常见的小倾角；0.5° 的细粒度保证斜拍标签不会差半度就失败。
  var ROTATION_ANGLES = [0, 5, -5, 4.5, -4.5, 6, -6, 3, -3, 1.5, -1.5, 7.5, -7.5, 9, -9, 10.5, -10.5];
  // 第一轮都失败后，只对最可能的两个区域做“对比度增强 + 更大角度（11°~15°）”的第二轮，兼顾准确率与耗时。
  var ENHANCE_ANGLES = [0, 5, -5, 4.5, -4.5, 3, -3, 6, -6, 7, -7, 8, -8, 9, -9, 10, -10, 11, -11, 12, -12, 13, -13, 14, -14, 15, -15];
  // 中央区域普通扫描失败后，立刻做一次小规模增强扫描，让暗光/轻微模糊的照片不必等完所有区域才被救回。
  var QUICK_ENHANCE_ANGLES = [0, 5, -5, 4.5, -4.5, 3, -3, 10, -10, 13, -13];

  // 对裁剪后的候选区域做灰度 + 对比度增强，暗光、模糊、反光照片的条码边缘会更清楚。
  // 用逐像素 LUT 实现，不依赖各浏览器对 Canvas filter 的支持。
  function enhanceImageData(imgData) {
    var lut = new Uint8ClampedArray(256);
    for (var v = 0; v < 256; v++) {
      var x = ((v - 128) * 1.65 + 128) * 1.12;
      lut[v] = x < 0 ? 0 : (x > 255 ? 255 : x);
    }
    var data = imgData.data;
    for (var i = 0; i < data.length; i += 4) {
      var luma = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
      var out = lut[luma];
      data[i] = out; data[i + 1] = out; data[i + 2] = out;
    }
    return imgData;
  }

  function maybeYield() {
    return new Promise(function (resolve) { setTimeout(resolve, 0); });
  }

  async function decodePhoto(file, client, hooks) {
    hooks = hooks || {};
    var progress = hooks.onProgress || function () {};
    var t0 = performance.now();
    var attempts = 0;
    var bitmap = await loadBitmap(file);
    var iw = bitmap.width || bitmap.naturalWidth;
    var ih = bitmap.height || bitmap.naturalHeight;
    if (!iw || !ih) throw new Error('图片尺寸无效');

    // 实测整图 2048px 对普通标签解码更稳；更大的手机原图先缩到 2048 再分析。
    var base = drawScaled(bitmap, iw, ih, 2048);

    function report(phase, detail, pct) {
      try { progress({ phase: phase, detail: detail, percent: pct, elapsedMs: performance.now() - t0 }); } catch (_) {}
    }

    function hitFrom(msg) {
      var hits = (msg && msg.hits) || [];
      if (!hits.length) return null;
      var best = hits[0];
      for (var i = 1; i < hits.length; i++) {
        if ((hits[i].lineCount || 0) > (best.lineCount || 0)) best = hits[i];
      }
      return best;
    }

    report('full', '正在分析整张照片…', 8);
    var imgData = canvasImageData(base);
    attempts++;
    var msg = await client.decode(imgData, {
      tryHarder: true, tryRotate: true, tryInvert: true, tryDownscale: true, tryDenoise: false, maxNumberOfSymbols: 4, minLineCount: 2
    });
    var hit = hitFrom(msg);
    if (hit) {
      return {
        ok: true, text: hit.text, format: hit.format, strategy: '整图识别', region: '整图',
        angle: 0, attempts: attempts, elapsedMs: performance.now() - t0
      };
    }

    // 照片较难时：按候选区域裁剪、放大（给小条码更多像素），再做小角度纠偏。
    var totalSteps = CROP_REGIONS.length * ROTATION_ANGLES.length + QUICK_ENHANCE_ANGLES.length + 2 * ENHANCE_ANGLES.length;
    var done = 0;
    var firstCrops = [];
    function makeEnhancedCanvas(src) {
      var out = makeCanvas(src.width, src.height);
      var ctx = out.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(src, 0, 0);
      var pixels = ctx.getImageData(0, 0, out.width, out.height);
      enhanceImageData(pixels);
      ctx.putImageData(pixels, 0, 0);
      return out;
    }
    function okResult(found, regionName, enhanced) {
      var strategy;
      if (found.angle) strategy = regionName + ' + ' + Math.abs(found.angle) + '°纠偏';
      else strategy = regionName + (enhanced ? '增强识别' : '放大识别');
      return {
        ok: true, text: found.text, format: found.format, strategy: strategy,
        region: regionName, angle: found.angle, attempts: attempts, elapsedMs: performance.now() - t0
      };
    }
    async function tryAngles(canvas, angles, regionName, mode) {
      for (var a = 0; a < angles.length; a++) {
        var angle = angles[a];
        done++;
        var pct = Math.min(97, 10 + Math.round(done / totalSteps * 87));
        if (mode === 'crop') {
          if (a === 0) report('crop', '正在检查' + regionName + '…', pct);
          else if (a % 2 === 1) report('rotate', '正在做倾斜校正（' + Math.abs(angle) + '°）…', pct);
        } else if (a === 0 || a % 3 === 0) {
          report('rotate', mode === 'quick' ? '正在尝试增强识别…' : '正在做增强识别与角度纠偏…', pct);
        }
        if (done % 2 === 0) await maybeYield();
        var rotated = rotateCanvas(canvas, angle);
        var pixels = canvasImageData(rotated);
        attempts++;
        var res = await client.decode(pixels, {
          tryHarder: true, tryRotate: false, tryInvert: false, tryDownscale: false, tryDenoise: false, maxNumberOfSymbols: 4, minLineCount: 2
        });
        var found = hitFrom(res);
        if (found) return { text: found.text, format: found.format, angle: angle };
      }
      return null;
    }
    for (var r = 0; r < CROP_REGIONS.length; r++) {
      var region = CROP_REGIONS[r];
      var sx = Math.max(0, Math.round(base.width * region.x));
      var sy = Math.max(0, Math.round(base.height * region.y));
      var sw = Math.min(base.width - sx, Math.round(base.width * region.w));
      var sh = Math.min(base.height - sy, Math.round(base.height * region.h));
      if (sw < 40 || sh < 30) {
        done += ROTATION_ANGLES.length + (r === 0 ? QUICK_ENHANCE_ANGLES.length : 0);
        continue;
      }
      var scale = region.target / Math.max(sw, sh);
      // 限制最大放大倍率，避免把小图块插值得过大反而变慢。
      scale = Math.min(scale, 2.6);
      var cropCanvas = makeCanvas(sw * scale, sh * scale);
      var cctx = cropCanvas.getContext('2d', { willReadFrequently: true });
      cctx.imageSmoothingEnabled = true;
      cctx.imageSmoothingQuality = 'high';
      cctx.drawImage(base, sx, sy, sw, sh, 0, 0, cropCanvas.width, cropCanvas.height);
      var cropEntry = { region: region, canvas: cropCanvas, enhanced: null };
      if (r < 2) firstCrops.push(cropEntry);

      var foundBasic = await tryAngles(cropCanvas, ROTATION_ANGLES, region.name, 'crop');
      if (foundBasic) return okResult(foundBasic, region.name, false);

      // 中央区域普通扫描失败后立即试一次增强扫描，照顾暗光、轻微模糊和较大倾斜的标签。
      if (r === 0) {
        cropEntry.enhanced = makeEnhancedCanvas(cropCanvas);
        var foundQuick = await tryAngles(cropEntry.enhanced, QUICK_ENHANCE_ANGLES, region.name, 'quick');
        if (foundQuick) return okResult(foundQuick, region.name, true);
      }
    }

    // 第二阶段：对最容易藏标签的两个区域做灰度/对比度增强，再扫 0°~15°；暗光、轻微模糊和大倾角都靠这一步兜底。
    for (var c = 0; c < firstCrops.length; c++) {
      var fc = firstCrops[c];
      if (!fc.enhanced) fc.enhanced = makeEnhancedCanvas(fc.canvas);
      var foundDeep = await tryAngles(fc.enhanced, ENHANCE_ANGLES, fc.region.name, 'enhance');
      if (foundDeep) return okResult(foundDeep, fc.region.name, true);
    }
    return {
      ok: false, error: 'no_barcode', attempts: attempts, elapsedMs: performance.now() - t0,
      message: '未识别到条码。请靠近标签、让条码在画面中更大更平，避开反光后再试。'
    };
  }

  global.BarcodeTools = {
    DecoderClient: DecoderClient,
    decodePhoto: decodePhoto,
    makeCanvas: makeCanvas,
    drawScaled: drawScaled,
    rotateCanvas: rotateCanvas,
    canvasImageData: canvasImageData,
    enhanceImageData: enhanceImageData
  };
})(typeof window !== 'undefined' ? window : globalThis);
