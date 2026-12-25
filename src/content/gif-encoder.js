/*
 * 纯本地 GIF89a 编码器（无第三方依赖、无需后端、不上传媒体）。
 *
 * 流水线：
 *   1. Median-Cut 量化：从所有帧均匀采样像素，生成 255 色全局调色板，第 255 号留作透明色；
 *   2. 4x4 Bayer 有序抖动 + 15-bit RGB 查找缓存（32768 项）：每像素 O(1) 映射，帧间无噪点闪烁；
 *   3. 帧间差分优化：仅编码脏矩形区域，未变像素标为透明；完全相同的相邻帧自动合并延迟；
 *   4. 标准 GIF LZW 压缩（变长 9-12 bit、LSB-first、开放寻址哈希表、每块最多 255 字节）。
 */
(() => {
  'use strict';

  const XBLK = (globalThis.XBLK = globalThis.XBLK || {});

  const TRANSPARENT_INDEX = 255;
  const MAX_COLORS = 255; // 0..254 为可见色，255 留给帧间透明优化

  /* 4x4 Bayer 矩阵，归一化到 [-0.5, +0.5) 再乘以抖动幅度 */
  const BAYER_4X4 = [
    0, 8, 2, 10,
    12, 4, 14, 6,
    3, 11, 1, 9,
    15, 7, 13, 5
  ].map((v) => (v / 16 - 0.5) * 14);

  const clampByte = (v) => (v < 0 ? 0 : v > 255 ? 255 : v | 0);

  /* ---------------- 1. Median-Cut 调色板生成 ---------------- */

  function samplePixels(frames, maxSamples) {
    let totalPixels = 0;
    for (let f = 0; f < frames.length; f += 1) {
      totalPixels += frames[f].rgba.length >>> 2;
    }
    const stride = Math.max(1, Math.floor(totalPixels / maxSamples));
    const samples = [];
    for (let f = 0; f < frames.length; f += 1) {
      const rgba = frames[f].rgba;
      const count = rgba.length >>> 2;
      const offset = f % stride;
      for (let i = offset; i < count; i += stride) {
        const p = i << 2;
        if (rgba[p + 3] < 128) continue;
        samples.push((rgba[p] << 16) | (rgba[p + 1] << 8) | rgba[p + 2]);
      }
    }
    if (!samples.length) samples.push(0);
    return samples;
  }

  function makeBox(colors, start, end) {
    let rMin = 255, rMax = 0;
    let gMin = 255, gMax = 0;
    let bMin = 255, bMax = 0;
    for (let i = start; i < end; i += 1) {
      const c = colors[i];
      const r = (c >>> 16) & 255;
      const g = (c >>> 8) & 255;
      const b = c & 255;
      if (r < rMin) rMin = r;
      if (r > rMax) rMax = r;
      if (g < gMin) gMin = g;
      if (g > gMax) gMax = g;
      if (b < bMin) bMin = b;
      if (b > bMax) bMax = b;
    }
    const dr = rMax - rMin;
    const dg = gMax - gMin;
    const db = bMax - bMin;
    let channel = 0;
    let range = dr;
    if (dg >= range) { channel = 1; range = dg; }
    if (db > range) { channel = 2; range = db; }
    return { start, end, channel, range, count: end - start };
  }

  function buildPalette(frames) {
    const samples = samplePixels(frames, 24000);
    const colors = Uint32Array.from(samples);
    const boxes = [makeBox(colors, 0, colors.length)];

    while (boxes.length < MAX_COLORS) {
      /* 挑出范围 * 对数权重最大的可切分盒子 */
      let bestIdx = -1;
      let bestScore = 0;
      for (let i = 0; i < boxes.length; i += 1) {
        const b = boxes[i];
        if (b.count < 2 || b.range === 0) continue;
        const score = b.range * Math.log2(b.count + 1);
        if (score > bestScore) {
          bestScore = score;
          bestIdx = i;
        }
      }
      if (bestIdx === -1) break;

      const box = boxes[bestIdx];
      const shift = box.channel === 0 ? 16 : box.channel === 1 ? 8 : 0;

      /* 桶排序该区间（0..255），O(n) 比 Array.sort 快得多 */
      const hist = new Int32Array(256);
      for (let i = box.start; i < box.end; i += 1) {
        hist[(colors[i] >>> shift) & 255] += 1;
      }
      const offsets = new Int32Array(256);
      let acc = 0;
      for (let v = 0; v < 256; v += 1) {
        offsets[v] = acc;
        acc += hist[v];
      }
      const tmp = new Uint32Array(box.count);
      for (let i = box.start; i < box.end; i += 1) {
        const c = colors[i];
        const bucket = (c >>> shift) & 255;
        tmp[offsets[bucket]++] = c;
      }
      colors.set(tmp, box.start);

      const mid = box.start + (box.count >>> 1);
      boxes.splice(bestIdx, 1, makeBox(colors, box.start, mid), makeBox(colors, mid, box.end));
    }

    /* 256 色调色板（每色 3 字节 RGB），第 255 槽位留给透明色 */
    const palette = new Uint8Array(256 * 3);
    const usedCount = Math.min(boxes.length, MAX_COLORS);
    for (let i = 0; i < usedCount; i += 1) {
      const b = boxes[i];
      let sr = 0, sg = 0, sb = 0;
      for (let j = b.start; j < b.end; j += 1) {
        const c = colors[j];
        sr += (c >>> 16) & 255;
        sg += (c >>> 8) & 255;
        sb += c & 255;
      }
      const n = Math.max(1, b.count);
      palette[i * 3] = Math.round(sr / n);
      palette[i * 3 + 1] = Math.round(sg / n);
      palette[i * 3 + 2] = Math.round(sb / n);
    }
    return { palette, usedCount };
  }

  /* ---------------- 2. 像素量化 + 15-bit 查找缓存 ---------------- */

  function createMapper(palette, usedCount) {
    /* 0 表示未缓存，缓存值 = paletteIndex + 1 */
    const lut = new Uint16Array(32768);

    function nearest(r, g, b) {
      const key = ((r >>> 3) << 10) | ((g >>> 3) << 5) | (b >>> 3);
      const cached = lut[key];
      if (cached) return cached - 1;

      /* 用人眼加权欧氏距离（绿色权重更高）找最接近色 */
      let best = 0;
      let bestDist = Infinity;
      for (let i = 0; i < usedCount; i += 1) {
        const p = i * 3;
        const dr = r - palette[p];
        const dg = g - palette[p + 1];
        const db = b - palette[p + 2];
        const dist = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
        if (dist < bestDist) {
          bestDist = dist;
          best = i;
          if (dist === 0) break;
        }
      }
      lut[key] = best + 1;
      return best;
    }

    return function mapFrame(rgba, width, height) {
      const out = new Uint8Array(width * height);
      let idx = 0;
      for (let y = 0; y < height; y += 1) {
        const row = (y & 3) << 2;
        for (let x = 0; x < width; x += 1) {
          const p = idx << 2;
          const d = BAYER_4X4[row | (x & 3)];
          const r = clampByte(rgba[p] + d);
          const g = clampByte(rgba[p + 1] + d);
          const b = clampByte(rgba[p + 2] + d);
          out[idx] = nearest(r, g, b);
          idx += 1;
        }
      }
      return out;
    };
  }

  /* ---------------- 3. 动态字节流 + LZW 编码 ---------------- */

  function ByteWriter(initialSize) {
    this.buf = new Uint8Array(initialSize || 65536);
    this.pos = 0;
  }

  ByteWriter.prototype.ensure = function (extra) {
    if (this.pos + extra <= this.buf.length) return;
    let nextLen = this.buf.length * 2;
    while (nextLen < this.pos + extra) nextLen *= 2;
    const next = new Uint8Array(nextLen);
    next.set(this.buf.subarray(0, this.pos));
    this.buf = next;
  };

  ByteWriter.prototype.byte = function (b) {
    this.ensure(1);
    this.buf[this.pos++] = b & 255;
  };

  ByteWriter.prototype.u16 = function (v) {
    this.ensure(2);
    this.buf[this.pos++] = v & 255;
    this.buf[this.pos++] = (v >>> 8) & 255;
  };

  ByteWriter.prototype.bytes = function (arr) {
    this.ensure(arr.length);
    this.buf.set(arr, this.pos);
    this.pos += arr.length;
  };

  ByteWriter.prototype.toUint8Array = function () {
    return this.buf.slice(0, this.pos);
  };

  /* 哈希表大小 5003（质数，> 4096 保持低冲突） */
  const HASH_SIZE = 5003;

  function writeLzwData(out, pixels, minCodeSize) {
    const clearCode = 1 << minCodeSize;
    const eoiCode = clearCode + 1;

    out.byte(minCodeSize);

    const hashKeys = new Int32Array(HASH_SIZE);
    const hashVals = new Int16Array(HASH_SIZE);
    hashKeys.fill(-1);

    const block = new Uint8Array(256);
    let blockLen = 0;

    let bitBuf = 0;
    let bitCount = 0;
    let codeSize = minCodeSize + 1;
    let nextCode = eoiCode + 1;
    let maxCode = 1 << codeSize;

    const flushBlock = () => {
      if (!blockLen) return;
      out.byte(blockLen);
      out.ensure(blockLen);
      out.buf.set(block.subarray(0, blockLen), out.pos);
      out.pos += blockLen;
      blockLen = 0;
    };

    const emitCode = (code) => {
      bitBuf |= code << bitCount;
      bitCount += codeSize;
      while (bitCount >= 8) {
        block[blockLen++] = bitBuf & 255;
        bitBuf >>>= 8;
        bitCount -= 8;
        if (blockLen === 255) flushBlock();
      }
    };

    const resetTable = () => {
      hashKeys.fill(-1);
      nextCode = eoiCode + 1;
      codeSize = minCodeSize + 1;
      maxCode = 1 << codeSize;
    };

    emitCode(clearCode);

    if (pixels.length > 0) {
      let prefix = pixels[0];
      for (let i = 1; i < pixels.length; i += 1) {
        const k = pixels[i];
        const key = (prefix << 8) | k;
        let slot = ((k << 4) ^ prefix) % HASH_SIZE;
        if (slot < 0) slot += HASH_SIZE;

        let found = -1;
        while (hashKeys[slot] !== -1) {
          if (hashKeys[slot] === key) {
            found = hashVals[slot];
            break;
          }
          slot += 1;
          if (slot >= HASH_SIZE) slot = 0;
        }

        if (found !== -1) {
          prefix = found;
        } else {
          emitCode(prefix);
          if (nextCode < 4096) {
            hashKeys[slot] = key;
            hashVals[slot] = nextCode;
            if (nextCode === maxCode && codeSize < 12) {
              codeSize += 1;
              maxCode = 1 << codeSize;
            }
            nextCode += 1;
          } else {
            emitCode(clearCode);
            resetTable();
          }
          prefix = k;
        }
      }
      emitCode(prefix);
      if (nextCode === maxCode && codeSize < 12) {
        codeSize += 1;
        maxCode = 1 << codeSize;
      }
    }

    emitCode(eoiCode);
    if (bitCount > 0) {
      block[blockLen++] = bitBuf & 255;
      bitBuf = 0;
      bitCount = 0;
    }
    flushBlock();
    out.byte(0); // Sub-block terminator
  }

  /* ---------------- 4. 帧间裁剪 + 整包输出 ---------------- */

  function writeGce(out, delayCs, transparent) {
    /* 浏览器会把 delay < 2（20ms）钳位到 100ms，所以最低给 2 */
    const delay = Math.max(2, Math.min(65535, Math.round(delayCs)));
    out.bytes([
      0x21, 0xf9, 0x04,
      transparent ? 0x05 : 0x04, // disposal=1 (keep), transparent flag
      delay & 255, (delay >>> 8) & 255,
      transparent ? TRANSPARENT_INDEX : 0,
      0x00
    ]);
  }

  function writeImage(out, left, top, width, height, pixels) {
    out.byte(0x2c);
    out.u16(left);
    out.u16(top);
    out.u16(width);
    out.u16(height);
    out.byte(0x00); // 无本地调色板、非隔行
    writeLzwData(out, pixels, 8);
  }

  const nextTick = () => new Promise((resolve) => setTimeout(resolve, 0));

  /**
   * 将一组 RGBA 帧编码为标准循环 GIF89a 字节。
   * @param {Array<{rgba: Uint8ClampedArray|Uint8Array, delayMs: number}>} frames
   * @param {number} width
   * @param {number} height
   * @param {{loop?: number, onProgress?: (ratio: number) => void}} [options]
   * @returns {Promise<Uint8Array>}
   */
  async function encode(frames, width, height, options) {
    if (!Array.isArray(frames) || !frames.length) {
      throw new Error('没有可编码的帧');
    }
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    const opts = options || {};
    const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
    const loop = Number.isInteger(opts.loop) && opts.loop >= 0 ? opts.loop : 0;

    if (onProgress) onProgress(0.05);
    const { palette, usedCount } = buildPalette(frames);
    const mapFrame = createMapper(palette, usedCount);
    await nextTick();

    /* 先全部量化并合并完全相同的连续帧 */
    const mapped = [];
    for (let i = 0; i < frames.length; i += 1) {
      const indices = mapFrame(frames[i].rgba, w, h);
      const delayCs = Math.max(2, Math.round((frames[i].delayMs || 67) / 10));
      mapped.push({ indices, delayCs });
      if (onProgress) onProgress(0.05 + 0.45 * ((i + 1) / frames.length));
      if ((i & 3) === 3) await nextTick();
    }

    /* 压缩为「需写入的帧列表」：计算每帧脏矩形并把完全静止帧的延迟合并到前一帧 */
    const plan = [];
    let prev = null;
    for (let i = 0; i < mapped.length; i += 1) {
      const cur = mapped[i];
      if (!prev) {
        plan.push({
          left: 0,
          top: 0,
          width: w,
          height: h,
          pixels: cur.indices,
          delayCs: cur.delayCs,
          transparent: false
        });
        prev = cur.indices;
        continue;
      }

      let minX = w, minY = h, maxX = -1, maxY = -1;
      let idx = 0;
      for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
          if (cur.indices[idx] !== prev[idx]) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
          idx += 1;
        }
      }

      if (maxX < minX) {
        /* 和上一帧完全一致：直接延长上一帧显示时间 */
        plan[plan.length - 1].delayCs += cur.delayCs;
        continue;
      }

      const dw = maxX - minX + 1;
      const dh = maxY - minY + 1;
      const patch = new Uint8Array(dw * dh);
      let dst = 0;
      for (let y = minY; y <= maxY; y += 1) {
        const rowOff = y * w;
        for (let x = minX; x <= maxX; x += 1) {
          const p = rowOff + x;
          patch[dst++] = cur.indices[p] === prev[p] ? TRANSPARENT_INDEX : cur.indices[p];
        }
      }

      plan.push({
        left: minX,
        top: minY,
        width: dw,
        height: dh,
        pixels: patch,
        delayCs: cur.delayCs,
        transparent: true
      });
      prev = cur.indices;
    }

    const out = new ByteWriter(Math.max(65536, w * h * 2));

    /* Header: GIF89a */
    out.bytes([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);

    /* Logical Screen Descriptor: GCT=1, colorRes=7, sort=0, size=7 (256 colors) */
    out.u16(w);
    out.u16(h);
    out.byte(0xf7);
    out.byte(0x00);
    out.byte(0x00);

    /* Global Color Table (768 bytes) */
    out.bytes(palette);

    /* NETSCAPE2.0 循环扩展（多帧才写） */
    if (plan.length > 1) {
      out.bytes([
        0x21, 0xff, 0x0b,
        0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30,
        0x03, 0x01,
        loop & 255, (loop >>> 8) & 255,
        0x00
      ]);
    }

    /* 写入每一帧 */
    for (let i = 0; i < plan.length; i += 1) {
      const f = plan[i];
      writeGce(out, f.delayCs, f.transparent);
      writeImage(out, f.left, f.top, f.width, f.height, f.pixels);
      if (onProgress) onProgress(0.5 + 0.5 * ((i + 1) / plan.length));
      if ((i & 3) === 3) await nextTick();
    }

    /* Trailer */
    out.byte(0x3b);
    return out.toUint8Array();
  }

  XBLK.gifEncoder = { encode };
})();
