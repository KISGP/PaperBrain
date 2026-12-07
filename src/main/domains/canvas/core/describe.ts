/**
 * @description 画布场景摘要：元素清单（id/类型/位置/大小/文字）、连接关系与分组，按空间位置排序。
 * 供 agent 编辑前了解画布现状。核心算法抽取自 yctimlin/mcp_excalidraw（MIT License）。
 */

import { type ServerElement } from '@main/domains/canvas/types'

/**
 * @description 生成画布的结构化文本描述。
 * @param allElements 场景元素（真实 Excalidraw 元素即可；绑定标签文字建议先由调用方。
 *   以 label 形式回填到形状上，否则形状文字不可见）。
 * @returns Markdown 形式的场景描述文本。
 */
export function describeScene(allElements: ServerElement[]): string {
  if (allElements.length === 0) {
    return '画布为空，暂无元素。'
  }

  // 按类型计数
  const typeCounts: Record<string, number> = {}
  for (const el of allElements) {
    typeCounts[el.type] = (typeCounts[el.type] || 0) + 1
  }

  // 场景包围盒
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const el of allElements) {
    minX = Math.min(minX, el.x)
    minY = Math.min(minY, el.y)
    maxX = Math.max(maxX, el.x + (el.width || 0))
    maxY = Math.max(maxY, el.y + (el.height || 0))
  }

  // 元素按上到下、左到右排序（50px 行带）
  const sorted = [...allElements].sort((a, b) => {
    const rowDiff = Math.floor(a.y / 50) - Math.floor(b.y / 50)
    return rowDiff !== 0
      ? rowDiff
      : a.x - b.x
  })

  const elementDescs: string[] = []
  for (const el of sorted) {
    const parts: string[] = []
    parts.push(`[${el.id}] ${el.type}`)
    parts.push(`位置 (${Math.round(el.x)}, ${Math.round(el.y)})`)
    if (el.width || el.height) {
      parts.push(`尺寸 ${Math.round(el.width || 0)}x${Math.round(el.height || 0)}`)
    }
    if (el.text)
      parts.push(`文字: "${el.text}"`)
    if (el.label?.text)
      parts.push(`标签: "${el.label.text}"`)
    if (el.backgroundColor && el.backgroundColor !== 'transparent') {
      parts.push(`填充: ${el.backgroundColor}`)
    }
    if (el.strokeColor && el.strokeColor !== '#000000') {
      parts.push(`描边: ${el.strokeColor}`)
    }
    if (el.locked)
      parts.push('（已锁定）')
    if (el.groupIds && el.groupIds.length > 0) {
      parts.push(`分组: [${el.groupIds.join(', ')}]`)
    }
    elementDescs.push(`  ${parts.join(' | ')}`)
  }

  // 连接关系（箭头绑定）
  const arrows = allElements.filter(el => el.type === 'arrow')
  const connectionDescs: string[] = []
  for (const arrow of arrows) {
    const arrowAny = arrow as ServerElement & {
      startBinding?: { elementId?: string } | null
      endBinding?: { elementId?: string } | null
    }
    if (arrowAny.startBinding?.elementId || arrowAny.endBinding?.elementId) {
      const from = arrowAny.startBinding?.elementId || '?'
      const to = arrowAny.endBinding?.elementId || '?'
      connectionDescs.push(`  ${from} --> ${to}（箭头: ${arrow.id}）`)
    }
  }

  const lines: string[] = []
  lines.push(`## 画布描述`)
  lines.push(`元素总数: ${allElements.length}`)
  lines.push(`类型: ${Object.entries(typeCounts).map(([t, c]) => `${t}(${c})`).join(', ')}`)
  lines.push(
    `包围盒: (${Math.round(minX)}, ${Math.round(minY)}) 到 (${Math.round(maxX)}, ${Math.round(maxY)}) = ${Math.round(maxX - minX)}x${Math.round(maxY - minY)}`,
  )
  lines.push('')
  lines.push('### 元素（上到下、左到右）:')
  lines.push(...elementDescs)

  if (connectionDescs.length > 0) {
    lines.push('')
    lines.push('### 连接:')
    lines.push(...connectionDescs)
  }

  // 分组
  const groupedElements = allElements.filter(el => el.groupIds && el.groupIds.length > 0)
  if (groupedElements.length > 0) {
    const groupMap: Record<string, string[]> = {}
    for (const el of groupedElements) {
      for (const gid of el.groupIds || []) {
        if (!groupMap[gid])
          groupMap[gid] = []
        groupMap[gid].push(el.id)
      }
    }
    lines.push('')
    lines.push('### 分组:')
    for (const [gid, ids] of Object.entries(groupMap)) {
      lines.push(`  分组 ${gid}: [${ids.join(', ')}]`)
    }
  }

  return lines.join('\n')
}
