/**
 * @description 提取管线的 PNG 编码（worker 与主进程共享）：RGBA 原始位图 → PNG（filter None + zlib deflate，零额外依赖）。
 */

import { deflateSync } from 'node:zlib'

// CRC-32 查表（IEEE 802.3 反射多项式 0xEDB88320）
const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) {
      c = c & 1
        ? 0xEDB88320 ^ (c >>> 1)
        : c >>> 1
    }
    t[n] = c >>> 0
  }
  return t
})()

/**
 * @description PNG 块：长度 + 类型 + 数据 + CRC。
 */
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const typeBuf = Buffer.from(type, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])))
  return Buffer.concat([len, typeBuf, data, crc])
}

/**
 * @description CRC-32 校验值（块 CRC 字段用）。
 */
function crc32(buf: Buffer): number {
  let c = 0xFFFFFFFF
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8)
  return (c ^ 0xFFFFFFFF) >>> 0
}

/**
 * @description pdfium 位图（BGRx）→ RGBA。
 */
export function bgrxToRgba(buf: Uint8Array): Uint8Array {
  const out = new Uint8Array(buf.length)
  for (let i = 0; i < buf.length; i += 4) {
    out[i] = buf[i + 2]
    out[i + 1] = buf[i + 1]
    out[i + 2] = buf[i]
    out[i + 3] = 255
  }
  return out
}

/**
 * @description RGBA 位图编码为 PNG（8bit RGBA、逐行 filter None）。
 */
export function encodePng(rgba: Uint8Array, width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // color type: RGBA
  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0 // filter: None
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1)
  }
  return Buffer.concat([
    Buffer.from([
      0x89,
      0x50,
      0x4E,
      0x47,
      0x0D,
      0x0A,
      0x1A,
      0x0A,
    ]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
