import { createReadStream, createWriteStream } from 'node:fs'
import { type FileHandle, open } from 'node:fs/promises'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { crc32, createInflateRaw } from 'node:zlib'

/**
 * @description 定位读取 ZIP 记录，遇到截断立即拒绝。
 */
async function readAt(file: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length)
  let offset = 0
  while (offset < length) {
    const { bytesRead } = await file.read(buffer, offset, length - offset, position + offset)
    if (!bytesRead)
      throw new Error('Tectonic ZIP 内容不完整')
    offset += bytesRead
  }
  return buffer
}

/**
 * @description 从尾部定位中央目录，仅读取目录项和目标文件头，拒绝重复目标。
 */
async function findExecutable(file: FileHandle, signal: AbortSignal) {
  const { size } = await file.stat()
  const start = Math.max(0, size - 65_557)
  const tail = await readAt(file, start, size - start)
  let end = tail.length - 22
  while (end >= 0 && (tail.readUInt32LE(end) !== 0x06054B50 || end + 22 + tail.readUInt16LE(end + 20) !== tail.length))
    end--
  if (end < 0)
    throw new Error('Tectonic 下载文件不是有效 ZIP')
  const entries = tail.readUInt16LE(end + 10)
  const directory = tail.readUInt32LE(end + 16)
  let offset = directory
  let result
  for (let index = 0; index < entries; index++) {
    signal.throwIfAborted()
    const header = await readAt(file, offset, 46)
    if (header.readUInt32LE(0) !== 0x02014B50)
      throw new Error('Tectonic ZIP 目录损坏')
    const length = header.readUInt16LE(28)
    const name = await readAt(file, offset + 46, length)
    offset += 46 + length + header.readUInt16LE(30) + header.readUInt16LE(32)
    if (offset > start + end)
      throw new Error('Tectonic ZIP 目录损坏')
    if (name.toString('utf8').replaceAll('\\', '/').split('/').at(-1) !== 'tectonic.exe')
      continue
    if (result)
      throw new Error('Tectonic ZIP 中包含多个可执行文件')
    const method = header.readUInt16LE(10)
    if (method !== 0 && method !== 8)
      throw new Error(`Tectonic ZIP 使用不支持的压缩方式：${method}`)
    const local = header.readUInt32LE(42)
    const record = await readAt(file, local, 30)
    if (record.readUInt32LE(0) !== 0x04034B50 || record.readUInt16LE(8) !== method)
      throw new Error('Tectonic ZIP 文件头损坏')
    const data = local + 30 + record.readUInt16LE(26) + record.readUInt16LE(28)
    const compressed = header.readUInt32LE(20)
    if (!compressed || data + compressed > directory)
      throw new Error('Tectonic ZIP 内容不完整')
    result = {
      start: data,
      end: data + compressed - 1,
      method,
      size: header.readUInt32LE(24),
      crc: header.readUInt32LE(16),
    }
  }
  if (!result)
    throw new Error('Tectonic ZIP 中找不到 tectonic.exe')
  return result
}

/**
 * @description 将唯一的 Tectonic 可执行文件流式解压到暂存目录，验证长度与校验和后才允许执行。
 */
export async function extractExecutable(archive: string, staged: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  const file = await open(archive, 'r')
  const entry = await findExecutable(file, signal).finally(() => file.close())
  let written = 0
  let crc = 0
  const verify = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      written += chunk.length
      if (written > entry.size)
        return callback(new Error('Tectonic 可执行文件大小不匹配'))
      crc = crc32(chunk, crc)
      callback(null, chunk)
    },
  })
  const input = createReadStream(archive, { start: entry.start, end: entry.end })
  const output = createWriteStream(staged, { flags: 'wx' })
  if (entry.method === 8)
    await pipeline(input, createInflateRaw(), verify, output, { signal })
  else
    await pipeline(input, verify, output, { signal })
  if (written !== entry.size || crc !== entry.crc)
    throw new Error('Tectonic 可执行文件校验失败')
}
