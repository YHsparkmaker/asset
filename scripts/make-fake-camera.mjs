/*
 * 生成用于 Chrome 模拟摄像头（--use-file-for-fake-video-capture）的 Y4M 视频：
 * 22 帧条码（约 0.73s）→ 44 帧空白（约 1.47s）→ 22 帧条码 → 44 帧空白，循环播放。
 * 条码为 Code 128 的 1003050268，条纹像素宽度提取自 samples/generated-barcode.png。
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const RUNS = [
  [0, 94], [1, 11], [0, 5], [1, 5], [0, 11], [1, 16], [0, 10], [1, 11], [0, 11], [1, 5],
  [0, 16], [1, 5], [0, 11], [1, 5], [0, 11], [1, 5], [0, 11], [1, 10], [0, 16], [1, 6],
  [0, 16], [1, 5], [0, 11], [1, 10], [0, 11], [1, 10], [0, 11], [1, 11], [0, 10], [1, 11],
  [0, 5], [1, 6], [0, 21], [1, 5], [0, 11], [1, 10], [0, 6], [1, 5], [0, 11], [1, 10],
  [0, 22], [1, 5], [0, 5], [1, 11], [0, 16], [1, 16], [0, 5], [1, 5], [0, 6], [1, 10], [0, 95]
];

function makeBarcodeFrame(width, height) {
  const y = new Uint8Array(width * height).fill(228);
  const fillRect = (x0, y0, w, h, val) => {
    for (let yy = y0; yy < y0 + h; yy++) {
      if (yy < 0 || yy >= height) continue;
      for (let xx = x0; xx < x0 + w; xx++) {
        if (xx >= 0 && xx < width) y[yy * width + xx] = val;
      }
    }
  };
  // 浅色标签卡片
  fillRect(60, 108, 520, 252, 252);
  fillRect(60, 108, 520, 2, 196); fillRect(60, 358, 520, 2, 196);
  fillRect(60, 108, 2, 252, 196); fillRect(578, 108, 2, 252, 196);
  const src = [];
  for (const [bit, n] of RUNS) for (let i = 0; i < n; i++) src.push(bit);
  const srcW = src.length;
  const barcodeW = 440;
  const barcodeH = Math.round(barcodeW * 212 / srcW);
  const x0 = Math.round((width - barcodeW) / 2);
  const y0 = 170;
  for (let yy = 0; yy < barcodeH; yy++) {
    for (let xx = 0; xx < barcodeW; xx++) {
      const v = src[Math.min(srcW - 1, Math.floor(xx * srcW / barcodeW))];
      y[(y0 + yy) * width + x0 + xx] = v ? 18 : 252;
    }
  }
  return y;
}

export async function createFakeCameraY4M(outPath, options = {}) {
  const width = options.width || 640;
  const height = options.height || 480;
  const fps = 30;
  const barcodeFrame = makeBarcodeFrame(width, height);
  const blankFrame = new Uint8Array(width * height).fill(185);
  const chroma = new Uint8Array((width / 2) * (height / 2)).fill(128);
  const fd = fs.openSync(outPath, 'w');
  try {
    fs.writeSync(fd, Buffer.from(`YUV4MPEG2 W${width} H${height} F${fps}:1 Ip A1:1 C420jpeg\n`, 'ascii'));
    const frameHeader = Buffer.from('FRAME\n', 'ascii');
    const writeFrames = (buf, count) => {
      for (let i = 0; i < count; i++) {
        fs.writeSync(fd, frameHeader);
        fs.writeSync(fd, Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength));
        fs.writeSync(fd, Buffer.from(chroma.buffer, chroma.byteOffset, chroma.byteLength));
        fs.writeSync(fd, Buffer.from(chroma.buffer, chroma.byteOffset, chroma.byteLength));
      }
    };
    writeFrames(barcodeFrame, 22);
    writeFrames(blankFrame, 44);
    writeFrames(barcodeFrame, 22);
    writeFrames(blankFrame, 44);
  } finally {
    fs.closeSync(fd);
  }
  return outPath;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const out = process.argv[2] || 'samples/fake-camera-sequence.y4m';
  await createFakeCameraY4M(out);
  console.log('fake camera Y4M:', out, fs.statSync(out).size, 'bytes');
}
