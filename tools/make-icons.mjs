/*
 * 生成扩展图标：暗底圆角方块 + 红色禁止符。
 * 用法：node tools/make-icons.mjs
 */
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, '..', 'icons');

/* ---------- 极简 PNG 编码器 ---------- */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const body = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

/* ---------- 画图 ---------- */

const BG = [15, 20, 25];
const RED = [255, 74, 88];
const WHITE = [255, 255, 255];

const mix = (a, b, t) => [
  Math.round(a[0] + (b[0] - a[0]) * t),
  Math.round(a[1] + (b[1] - a[1]) * t),
  Math.round(a[2] + (b[2] - a[2]) * t)
];

function roundedRectAlpha(x, y, size, radius) {
  const rx = Math.min(x, size - x);
  const ry = Math.min(y, size - y);
  if (rx >= radius || ry >= radius) return 1;
  const dx = radius - rx;
  const dy = radius - ry;
  return Math.hypot(dx, dy) <= radius ? 1 : 0;
}

function drawIcon(size) {
  const S = 4; // 超采样倍数
  const out = Buffer.alloc(size * size * 4);

  const cx = size / 2;
  const cy = size / 2;
  const outer = size * 0.315;
  const ring = Math.max(size * 0.052, 0.9);
  const radius = outer - ring / 2;

  // 禁止符的斜杠：从左上到右下，限制在圆内
  const diag = 0.7071;
  const half = outer - ring * 1.05;
  const ax = cx - half * diag;
  const ay = cy - half * diag;
  const bx = cx + half * diag;
  const by = cy + half * diag;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;

      for (let sy = 0; sy < S; sy += 1) {
        for (let sx = 0; sx < S; sx += 1) {
          const px = x + (sx + 0.5) / S;
          const py = y + (sy + 0.5) / S;

          const rectA = roundedRectAlpha(px, py, size, size * 0.22);
          if (!rectA) continue;

          let color = BG;
          const d = Math.hypot(px - cx, py - cy);

          if (d >= radius && d <= radius + ring) color = RED;
          else if (d < radius) {
            // 点到斜线段的距离
            const vx = bx - ax;
            const vy = by - ay;
            const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy)));
            const dist = Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
            if (dist <= ring * 0.95) color = WHITE;
            else if (d <= radius - ring * 0.95) color = mix(BG, RED, 0.12);
          }

          r += color[0];
          g += color[1];
          b += color[2];
          a += 255;
        }
      }

      const samples = S * S;
      const i = (y * size + x) * 4;
      const covered = a / 255;
      if (!covered) {
        out[i + 3] = 0;
        continue;
      }
      out[i] = Math.round(r / covered);
      out[i + 1] = Math.round(g / covered);
      out[i + 2] = Math.round(b / covered);
      out[i + 3] = Math.round((covered / samples) * 255);
    }
  }

  return encodePng(size, size, out);
}

mkdirSync(outDir, { recursive: true });
for (const size of [16, 32, 48, 128]) {
  const file = join(outDir, `icon${size}.png`);
  writeFileSync(file, drawIcon(size));
  console.log('wrote', file);
}
