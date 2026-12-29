import { readFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { fileVersion } from '@main/infra/files/version'
import { serveWorker } from '@main/infra/serialWorker'
import { type LatexSynctexPoint } from '@shared/types'

/** 1bp 对应的 TeX 缩放点数（1pt = 72/72.27bp，1pt = 65536sp）。 */
const SP_PER_BP = 65536 * 72.27 / 72

/** 包含判定容差（bp）：换算舍入与零尺寸目标边界上的点击不因浮点误差漏判。 */
const CONTAIN_EPSILON_BP = 1e-6

/** 点位判定半径（bp）：x/g/$ 字符点与 k 字距无高度信息，以固定半径矩形参与包含判定。 */
const POINT_TOLERANCE_BP = 2

/**
 * @description 反查命中的源码位置。
 */
export interface SynctexSourceHit {
  tag: number
  line: number
  column: number
}

export type SynctexJob
  = | { path: string, pageNumber: number, x: number, y: number }
    | { path: string, root: string, stagingRoot?: string, fileName: string, lineNumber: number }
export interface SynctexQueryOutcome {
  point?: LatexSynctexPoint
  hit: SynctexSourceHit | null
  rawPath?: string
  missing?: boolean
}

// 解析后的页内判定目标：bp 坐标、y 轴向下；列号只有盒记录可能携带，其余为 0。
interface ParsedSynctexTarget {
  tag: number
  line: number
  column: number
  x0: number
  y0: number
  x1: number
  y1: number
}

// 盒记录开头：`[` vbox、`(` hbox、`v` 虚空 vbox、`h` 虚空 hbox，形如
// `(tag,line[,column]:h,v:width,height,depth`，v 可为压缩写法 `=`（沿用上一个完整点）。
const BOX_RECORD = /^[[(vh](-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(?:,(\d+(?:\.\d+)?))?:(-?\d+(?:\.\d+)?),(=|-?\d+(?:\.\d+)?):(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/
// rule 矩形记录 `r`，形状与盒记录一致。
const RULE_RECORD = /^r(\d+),(\d+)(?:,(\d+(?:\.\d+)?))?:(-?\d+(?:\.\d+)?),(=|-?\d+(?:\.\d+)?):(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/
// 字距记录 `k`：`ktag,line[,column]:h,v:width`，width 可为负。
const KERN_RECORD = /^k(\d+),(\d+)(?:,(\d+(?:\.\d+)?))?:(-?\d+(?:\.\d+)?),(=|-?\d+(?:\.\d+)?):(-?\d+(?:\.\d+)?)/
// 点位记录 `x`（字符）、`g`（空隙）、`$`（数学）：`tag,line[,column]:h,v`。
const POINT_RECORD = /^[xg$](\d+),(\d+)(?:,(\d+(?:\.\d+)?))?:(-?\d+(?:\.\d+)?),(=|-?\d+(?:\.\d+)?)/
const SHEET_START = /^\{(\d+)$/
const SHEET_END = /^\}\d+$/
const INPUT_RECORD = /^Input:(\d+):(.*)$/

/**
 * @description 每个编译版本只解压一次，按页建立坐标索引，压缩纵坐标仅在本页继承。
 */
function indexSynctex(data: Buffer) {
  const text = gunzipSync(data).toString('utf8')
  const inputPaths = new Map<number, string>()
  const pages = new Map<number, ParsedSynctexTarget[]>()
  let records: ParsedSynctexTarget[] | undefined
  let unit = 1
  let magnification = 1000
  let xOffsetBp = 0
  let yOffsetBp = 0
  let lastFullV: number | null = null
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line)
      continue
    const sheetStart = SHEET_START.exec(line)
    if (sheetStart) {
      records = []
      pages.set(Number(sheetStart[1]), records)
      lastFullV = null
      continue
    }
    const sheetEnd = SHEET_END.exec(line)
    if (sheetEnd) {
      records = undefined
      continue
    }
    const inputMatch = INPUT_RECORD.exec(line)
    if (inputMatch) {
      inputPaths.set(Number(inputMatch[1]), inputMatch[2])
      continue
    }
    if (line.startsWith('Magnification:')) {
      magnification = Number(line.slice('Magnification:'.length))
      continue
    }
    if (line.startsWith('Unit:')) {
      unit = Number(line.slice('Unit:'.length))
      continue
    }
    if (line.startsWith('X Offset:')) {
      xOffsetBp = (Number(line.slice('X Offset:'.length)) * unit * magnification) / 1000 / SP_PER_BP
      continue
    }
    if (line.startsWith('Y Offset:')) {
      yOffsetBp = (Number(line.slice('Y Offset:'.length)) * unit * magnification) / 1000 / SP_PER_BP
      continue
    }
    if (line.startsWith('Postamble'))
      break
    if (!records || line.startsWith('!'))
      continue
    const factor = unit > 0 && magnification > 0
      ? (unit * magnification) / 1000
      : 1
    const bp = (raw: number): number => (raw * factor) / SP_PER_BP
    let match = BOX_RECORD.exec(line)
    if (!match) {
      match = RULE_RECORD.exec(line)
    }
    if (match) {
      const tag = Number(match[1])
      const lineNo = Number(match[2])
      if (!Number.isSafeInteger(tag) || !Number.isSafeInteger(lineNo))
        continue
      let vRaw: number
      if (match[5] === '=') {
        if (lastFullV === null)
          continue
        vRaw = lastFullV
      }
      else {
        vRaw = Number(match[5])
        lastFullV = vRaw
      }
      const x = bp(Number(match[4])) + xOffsetBp
      const y = bp(vRaw) + yOffsetBp
      records.push({
        tag,
        line: lineNo,
        column: Number(match[3] ?? 0),
        x0: x,
        x1: x + bp(Number(match[6])),
        y0: y - bp(Number(match[7])),
        y1: y + bp(Number(match[8])),
      })
      continue
    }
    match = KERN_RECORD.exec(line)
    if (match) {
      const tag = Number(match[1])
      const lineNo = Number(match[2])
      if (!Number.isSafeInteger(tag) || !Number.isSafeInteger(lineNo))
        continue
      let vRaw: number
      if (match[5] === '=') {
        if (lastFullV === null)
          continue
        vRaw = lastFullV
      }
      else {
        vRaw = Number(match[5])
        lastFullV = vRaw
      }
      const x = bp(Number(match[4])) + xOffsetBp
      const y = bp(vRaw) + yOffsetBp
      const widthBp = bp(Number(match[6]))
      records.push({
        tag,
        line: lineNo,
        column: Number(match[3] ?? 0),
        x0: x + Math.min(widthBp, 0),
        x1: x + Math.max(widthBp, 0),
        y0: y - POINT_TOLERANCE_BP,
        y1: y + POINT_TOLERANCE_BP,
      })
      continue
    }
    match = POINT_RECORD.exec(line)
    if (match) {
      const tag = Number(match[1])
      const lineNo = Number(match[2])
      if (!Number.isSafeInteger(tag) || !Number.isSafeInteger(lineNo))
        continue
      let vRaw: number
      if (match[5] === '=') {
        if (lastFullV === null)
          continue
        vRaw = lastFullV
      }
      else {
        vRaw = Number(match[5])
        lastFullV = vRaw
      }
      const x = bp(Number(match[4])) + xOffsetBp
      const y = bp(vRaw) + yOffsetBp
      records.push({
        tag,
        line: lineNo,
        column: Number(match[3] ?? 0),
        x0: x - POINT_TOLERANCE_BP,
        x1: x + POINT_TOLERANCE_BP,
        y0: y - POINT_TOLERANCE_BP,
        y1: y + POINT_TOLERANCE_BP,
      })
    }
  }
  return { inputPaths, pages }
}

let cached: { path: string, version: string, index: ReturnType<typeof indexSynctex> } | undefined

serveWorker((job: SynctexJob): SynctexQueryOutcome => {
  const { path } = job
  let version: string
  try {
    version = fileVersion(path)
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return { hit: null, missing: true }
    throw error
  }
  if (cached?.path !== path || cached.version !== version) {
    cached = {
      path,
      version,
      index: indexSynctex(readFileSync(path)),
    }
  }
  if ('lineNumber' in job) {
    const tags = new Set<number>()
    const source = resolve(job.root, job.fileName)
    const staged = job.stagingRoot && resolve(job.stagingRoot, job.fileName)
    for (const [tag, raw] of cached.index.inputPaths) {
      const input = resolve(job.root, raw.replaceAll('\\', '/'))
      if (!relative(source, input) || (staged && !relative(staged, input)))
        tags.add(tag)
    }
    let distance = Infinity
    let point: LatexSynctexPoint | undefined
    for (const [pageNumber, targets] of cached.index.pages) {
      for (const record of targets) {
        if (!tags.has(record.tag) || record.line < 1 || !Number.isFinite(record.y0) || !Number.isFinite(record.x0))
          continue
        const delta = Math.abs(record.line - job.lineNumber)
        if (delta >= distance)
          continue
        distance = delta
        point = { pageNumber, x: record.x0, y: record.y0 }
        if (!delta)
          return { hit: null, point }
      }
    }
    return { hit: null, point }
  }
  const { pageNumber, x, y } = job
  const records = cached.index.pages.get(pageNumber) ?? []
  let best: { record: ParsedSynctexTarget, area: number } | null = null
  for (const record of records) {
    if (
      x < record.x0 - CONTAIN_EPSILON_BP
      || x > record.x1 + CONTAIN_EPSILON_BP
      || y < record.y0 - CONTAIN_EPSILON_BP
      || y > record.y1 + CONTAIN_EPSILON_BP
    ) {
      continue
    }
    const area = (record.x1 - record.x0) * (record.y1 - record.y0)
    if (!best || area < best.area)
      best = { record, area }
  }
  return {
    hit: best
      ? {
          tag: best.record.tag,
          line: best.record.line,
          column: best.record.column,
        }
      : null,
    rawPath: best
      ? cached.index.inputPaths.get(best.record.tag)
      : undefined,
  }
})
