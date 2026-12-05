import { gunzipSync } from 'node:zlib'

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

/**
 * @description 反查的完整结果：命中位置与 Input 标签到源文件路径的映射。
 */
export interface SynctexQueryOutcome {
  /** 包含查询点的最小目标对应位置；没有任何目标包含时为 null。 */
  hit: SynctexSourceHit | null
  /** preamble Input 记录建立的标签 → 文件路径映射。 */
  inputPaths: Map<number, string>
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
const SHEET_END = /^\}(\d+)$/
const INPUT_RECORD = /^Input:(\d+):(.*)$/

/**
 * @description 解析一页 synctex 内容并换算全部判定目标。
 * @param data synctex.gz 文件字节。
 * @param pageNumber 一基页码。
 * @returns Input 路径映射与页内目标（bp 坐标，y 轴向下）；坐标损坏时抛错。
 * @remarks 盒与 rule 的垂直矩形为 `[v−height, v+depth]`（y 轴向下、v 为基线，height
 *   向上延伸）；点位与字距以 POINT_TOLERANCE_BP 半径矩形参与判定；v 压缩写法 `=`
 *   沿用上一个完整点；页扫描到目标页 `}` 结束即停。
 */
function collectSynctexPageTargets(
  data: Buffer,
  pageNumber: number,
): { inputPaths: Map<number, string>, records: ParsedSynctexTarget[] } {
  const text = gunzipSync(data).toString('utf8')
  const inputPaths = new Map<number, string>()
  const records: ParsedSynctexTarget[] = []
  let unit = 1
  let magnification = 1000
  let xOffsetBp = 0
  let yOffsetBp = 0
  let currentSheet = 0
  let lastFullV: number | null = null
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line)
      continue
    const sheetStart = SHEET_START.exec(line)
    if (sheetStart) {
      currentSheet = Number(sheetStart[1])
      continue
    }
    const sheetEnd = SHEET_END.exec(line)
    if (sheetEnd) {
      // 目标页结束即可停止：synctex 按页顺序写出，后续页与本页无关
      if (Number(sheetEnd[1]) === pageNumber)
        break
      currentSheet = Number(sheetEnd[1])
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
    if (currentSheet !== pageNumber || line.startsWith('!'))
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
  return { inputPaths, records }
}

/**
 * @description 反查 PDF 页面上的一个点对应的源码位置。
 * @param data synctex.gz 文件字节。
 * @param pageNumber 一基页码。
 * @param x 页面左上原点的横坐标（PDF bp）。
 * @param y 页面左上原点的纵坐标（PDF bp）。
 * @returns 命中位置与 Input 路径映射；坐标损坏时抛错。
 * @remarks 参与判定的目标见 collectSynctexPageTargets；取面积最小的包含目标作为最深
 *   命中，点位面积小故优先于行盒，表达「点比行更精确」的层级。
 */
export function querySynctexSourceHit(
  data: Buffer,
  pageNumber: number,
  x: number,
  y: number,
): SynctexQueryOutcome {
  const { inputPaths, records } = collectSynctexPageTargets(data, pageNumber)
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
    inputPaths,
  }
}
