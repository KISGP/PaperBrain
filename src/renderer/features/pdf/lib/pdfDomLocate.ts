/**
 * @description 渲染进程文本层精确定位：agent 批注的 (锚点句, keyword) 在 textLayer DOM 上匹配并构造 Range，
 * 几何提取复用 buildSelectionQuads（与手选批注同源，像素级框住 keyword 词组）。
 * worker 的 locateKeyword 以 text item 为矩形单位（item 粒度=整行），只能到行级粗框，故 DOM 命中优先、worker 回退。
 */

import type { Rect } from '@renderer/lib/pageGeometry'
import { splitSentences } from '@renderer/features/pdf/lib/pdfSentenceSplit'
import { alignKeywordSpan, findOccurrences } from '@renderer/features/pdf/pdfWorker/pdfAnchorMatch'
import { buildSelectionQuads } from '@renderer/lib/pageGeometry'

/**
 * @description DOM 规范化文本流：norm 与 worker buildFlow 同规则（空白折叠、行间空格、行末连字接合），map 指向字符的宿主节点。
 */
interface DomFlow {
  norm: string
  map: Array<{ node: Text, offset: number }>
}

/**
 * @description 锚点 id 解析（与 worker 同正则）：单句 p3s2 或同页区间 p3s2-p3s4。
 */
function parseAnchor(anchorId: string): { sA: number, sB: number } | null {
  const m = /^p(\d+)s(\d+)(?:-p(\d+)s(\d+))?$/.exec(anchorId.replace(/[〔〕]/g, '').trim())
  if (!m)
    return null
  const sA = Number(m[2])
  const sB = m[4]
    ? Number(m[4])
    : sA
  if (m[3] && m[1] !== m[3])
    return null
  if (sB < sA)
    return null
  return { sA, sB }
}

/**
 * @description 收集文本层 DOM 的规范化文本流。行间判定与 worker buildFlow 同语义：
 *              中线 y 跳变（>0.5×行高）为换行，行末连字接合（去连字符并词）；行内间隙（>0.2×行高）补空格。
 * @remarks 一次批量读 span 矩形（读期间零样式写入，单次强制布局）；批注到达时事件驱动调用，成本毫秒级。
 */
function buildDomFlow(container: HTMLElement): DomFlow {
  const normChars: string[] = []
  const map: DomFlow['map'] = []
  // 文本节点 → 宿主 span 矩形（绝对定位的 text item 行盒）
  const nodes: Array<{ node: Text, box: { left: number, right: number, midY: number, h: number } }> = []
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const node = n as Text
    if (!node.data.length)
      continue
    const host = node.parentElement
    if (!host)
      continue
    const r = host.getBoundingClientRect()
    if (r.width === 0 && r.height === 0)
      continue
    nodes.push({
      node,
      box: {
        left: r.left,
        right: r.right,
        midY: r.top + r.height / 2,
        h: r.height,
      },
    })
  }
  const pushSpace = (node: Text, offset: number): void => {
    if (normChars.length === 0)
      return
    if (normChars[normChars.length - 1] === ' ')
      return
    normChars.push(' ')
    map.push({ node, offset })
  }
  let prevBox: (typeof nodes)[number]['box'] | null = null
  for (const { node, box } of nodes) {
    const text = node.data
    if (prevBox) {
      const lineH = Math.max(prevBox.h, box.h)
      const isNewLine = Math.abs(box.midY - prevBox.midY) > 0.5 * lineH
      const gap = box.left - prevBox.right
      if (isNewLine) {
        const tail = normChars[normChars.length - 1] ?? ''
        const head = text[0] ?? ''
        const hyphen = tail === '-' || tail === '‐' || tail === '–'
        if (hyphen && /[a-z]/.test(head)) {
          // 行末连字断词：去掉连字符并按同一个词接合（con- / straints → constraints）
          normChars.pop()
          map.pop()
        }
        else {
          pushSpace(node, 0)
        }
      }
      else if (gap > 0.2 * lineH) {
        pushSpace(node, 0)
      }
    }
    let prevSpace = normChars.length > 0 && normChars[normChars.length - 1] === ' '
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]
      if (/\s/.test(ch)) {
        if (prevSpace)
          continue
        normChars.push(' ')
        map.push({ node, offset: i })
        prevSpace = true
      }
      else {
        normChars.push(ch)
        map.push({ node, offset: i })
        prevSpace = false
      }
    }
    prevBox = box
  }
  return {
    norm: normChars.join(''),
    map,
  }
}

/**
 * @description 在文本层 DOM 流上解析「锚点句 + keyword」为精确 quads。
 * @returns found=false（文本层未渲染/锚点非法/keyword 不在句内）时调用方回退 worker 行级粗框。
 */
export function locateKeywordInDom(args: {
  wrap: HTMLElement
  container: HTMLElement
  anchorId: string
  keyword: string
}): { found: boolean, quads: Rect[], reason?: string } {
  const { wrap, container } = args
  if (!container.firstChild)
    return { found: false, quads: [] }
  const flow = buildDomFlow(container)
  const anchor = parseAnchor(args.anchorId)
  if (!anchor)
    return { found: false, quads: [], reason: `锚点 id 非法：${args.anchorId}` }
  const sents = splitSentences(flow.norm)
  if (anchor.sA < 1 || anchor.sB > sents.length) {
    return { found: false, quads: [], reason: `锚点句子越界（共 ${sents.length} 句）` }
  }
  const rangeFrom = sents[anchor.sA - 1].from
  const rangeTo = sents[anchor.sB - 1].to
  const kw = args.keyword.replace(/^〔[^〕]*〕/, '').replace(/\s+/g, ' ').trim()
  if (!kw)
    return { found: false, quads: [], reason: 'keyword 为空' }

  const sent = flow.norm.slice(rangeFrom, rangeTo + 1)
  let from = -1
  let to = -1
  const rel = sent.indexOf(kw)
  if (rel >= 0) {
    from = rangeFrom + rel
    to = from + kw.length - 1
  }
  else {
    const rel2 = sent.toLowerCase().indexOf(kw.toLowerCase())
    if (rel2 >= 0) {
      from = rangeFrom + rel2
      to = from + kw.length - 1
    }
    else {
      // 去空白兜底：句内建「去空白」序列与映射再搜
      const bareChars: string[] = []
      const bareMap: number[] = []
      for (let i = rangeFrom; i <= rangeTo; i++) {
        if (/\s/.test(flow.norm[i]))
          continue
        bareChars.push(flow.norm[i])
        bareMap.push(i)
      }
      const kwBare = kw.replace(/\s+/g, '')
      const bi = bareChars.join('').indexOf(kwBare)
      if (bi >= 0) {
        from = bareMap[bi]
        to = bareMap[bi + kwBare.length - 1]
      }
      else {
        // 三级兜底：再去连字符（容忍行末连字断词 con- / straints）
        const dhChars: string[] = []
        const dhMap: number[] = []
        for (let i = rangeFrom; i <= rangeTo; i++) {
          const c = flow.norm[i]
          if (/\s/.test(c) || c === '-' || c === '‐' || c === '–')
            continue
          dhChars.push(c)
          dhMap.push(i)
        }
        const kwDh = kw.replace(/[\s\-‐–]/g, '')
        const di = dhChars.join('').indexOf(kwDh)
        if (di < 0)
          return { found: false, quads: [], reason: `keyword 不在该句内：${args.keyword}` }
        from = dhMap[di]
        to = dhMap[di + kwDh.length - 1]
      }
    }
  }
  // 词边界对齐：拉丁整词向两侧扩展，避免切在词中间
  const span = alignKeywordSpan(flow.norm, from, to, rangeFrom, rangeTo)
  if (span.to < span.from)
    return { found: false, quads: [], reason: 'keyword 未定位到文本片段' }
  const startPos = flow.map[span.from]
  const endPos = flow.map[span.to]
  if (!startPos || !endPos)
    return { found: false, quads: [], reason: 'keyword 未定位到文本片段' }
  const range = document.createRange()
  range.setStart(startPos.node, startPos.offset)
  range.setEnd(endPos.node, endPos.offset + 1)
  const wrapRect = wrap.getBoundingClientRect()
  const { quads } = buildSelectionQuads(range, container, wrapRect)
  if (!quads.length)
    return { found: false, quads: [], reason: 'keyword 未产生高亮区域' }
  return { found: true, quads }
}

/**
 * @description 查找浮条的 DOM 精确化：在文本层 DOM 流上按 worker 同规则匹配，逐命中构造 Range 取像素级 quads。
 * @returns null = 文本层未渲染（容器为空，调用侧沿用 worker 近似框）；数组按页内流序、逐命中一组 quads。
 * @remarks 与 worker findRange 的命中数可能不一致（旋转/零尺寸 span 不参与文本流），调用侧须数量对齐后才替换。
 */
export function findQuadsInDom(args: {
  wrap: HTMLElement
  container: HTMLElement
  query: string
  caseSensitive: boolean
}): Rect[][] | null {
  const { wrap, container } = args
  if (!container.firstChild)
    return null
  const q = args.query.replace(/\s+/g, ' ').trim()
  if (!q)
    return []
  const flow = buildDomFlow(container)
  const spans = findOccurrences(flow.norm, q, args.caseSensitive)
  const wrapRect = wrap.getBoundingClientRect()
  const out: Rect[][] = []
  for (const sp of spans) {
    const startPos = flow.map[sp.from]
    const endPos = flow.map[sp.to]
    if (!startPos || !endPos)
      continue
    const range = document.createRange()
    range.setStart(startPos.node, startPos.offset)
    range.setEnd(endPos.node, endPos.offset + 1)
    const { quads } = buildSelectionQuads(range, container, wrapRect)
    if (quads.length)
      out.push(quads)
  }
  return out
}
