import { isUtf8 } from 'node:buffer'
import { hashContent } from '@main/domains/latex/overleafFiles'

const SOURCE_PATH = /\.(?:tex|bib|sty|cls|ltx|md|txt)$/i
const MAX_SOURCE = 512 * 1024
const MAX_PROJECT = 8 * 1024 * 1024

/**
 * @description 仅收集可无损往返的 UTF-8 论文源文件，超限时继续采用逐文件冲突裁决。
 */
export class OverleafSources {
  readonly texts = new Map<string, string>()
  private size = 0

  /**
   * @description 通过内容摘要复用两端相同的文本。
   */
  add(path: string, hash: string, bytes: Buffer): void {
    if (!SOURCE_PATH.test(path) || this.texts.has(hash)
      || bytes.length > MAX_SOURCE || this.size + bytes.length > MAX_PROJECT
      || bytes.includes(0) || !isUtf8(bytes)) {
      return
    }
    this.texts.set(hash, bytes.toString('utf8'))
    this.size += bytes.length
  }
}

/**
 * @description 只保留当前基线实际引用的源文件，避免将未确认或未同步的内容写入设备库。
 */
export function encodeBaseline(hashes: Record<string, string>, texts: Map<string, string>): string {
  const entries = Object.create(null) as Record<string, string | { hash: string, text: string }>
  let remaining = MAX_PROJECT
  for (const [path, hash] of Object.entries(hashes)) {
    const text = texts.get(hash)
    const size = text === undefined
      ? Infinity
      : Buffer.byteLength(text)
    if (text !== undefined && size <= remaining && size <= MAX_SOURCE && SOURCE_PATH.test(path)) {
      entries[path] = { hash, text }
      remaining -= size
    }
    else {
      entries[path] = hash
    }
  }
  return JSON.stringify(entries)
}

/**
 * @description 将一侧所有差异包在一个连续区间，重复行使插入或删除位置不唯一时放弃合并。
 */
function changedRange(base: string[], next: string[]) {
  let start = 0
  let suffix = 0
  const limit = Math.min(base.length, next.length)
  while (start < limit && base[start] === next[start])
    start++
  while (suffix < limit && base[base.length - suffix - 1] === next[next.length - suffix - 1])
    suffix++
  if (start + suffix > limit)
    return
  return {
    start,
    end: base.length - suffix,
    lines: next.slice(start, next.length - suffix),
  }
}

/**
 * @description 只自动合并两侧独立的纯插入。替换或删除须预览确认，双侧删行或结果为空时不提供合并。
 */
export function mergeSources(path: string, texts: Map<string, string>, baseHash: string, localHash: string, remoteHash: string) {
  if (!SOURCE_PATH.test(path))
    return
  const original = texts.get(baseHash)
  const local = texts.get(localHash)
  const remote = texts.get(remoteHash)
  if (!original || !local || !remote || hashContent(Buffer.from(original)) !== baseHash)
    return
  if ([original, local, remote].some(value => /\r(?!\n)/.test(value) || (value.includes('\r\n') && /(?<!\r)\n/.test(value))))
    return
  if ([original, local, remote].some(value => value.split('\n', 20_001).length > 20_000))
    return
  const base = original.split(/\r?\n/)
  const left = changedRange(base, local.split(/\r?\n/))
  const right = changedRange(base, remote.split(/\r?\n/))
  if (!left || !right)
    return
  const [first, last] = left.start < right.start
    ? [left, right]
    : [right, left]
  if (first.end > last.start || first.start === last.start
    || (first.end === last.start && last.start === last.end)) {
    return
  }
  const merged = [
    ...base.slice(0, first.start),
    ...first.lines,
    ...base.slice(first.end, last.start),
    ...last.lines,
    ...base.slice(last.end),
  ]
  if (left.end - left.start > left.lines.length && right.end - right.start > right.lines.length)
    return
  const text = merged.join(local.includes('\r\n')
    ? '\r\n'
    : '\n')
  if (!text.trim() || Buffer.byteLength(text) > MAX_SOURCE)
    return
  return {
    content: Buffer.from(text),
    automatic: left.start === left.end && right.start === right.end,
  }
}
