/**
 * @description 元素入参规范化：agent 友好写法（形状带 text、箭头带 start/endElementId）转服务侧元素格式。
 * 核心算法抽取自 yctimlin/mcp_excalidraw（MIT License）；路径净化相关逻辑不适用本项目附件寻址，已去除。
 */

import type { ServerElement } from '@main/domains/canvas/types'
import { generateId, normalizeFontFamily } from '@main/domains/canvas/types'

/**
 * @description 归一点集为 Excalidraw 期望的 [x, y] 数组格式。
 */
export function normalizePoints(points: Array<{ x: number, y: number } | [number, number]>): [number, number][] {
  return points.map((p) => {
    if (Array.isArray(p))
      return p
    return [p.x, p.y] as [number, number]
  })
}

/**
 * @description 把元素上的直接 text 属性转成 label 格式（独立文本元素保持直接 text）。
 */
function convertTextToLabel(element: ServerElement): ServerElement {
  const { text, ...rest } = element
  if (text) {
    // 独立文本元素保持 text 直挂
    if (element.type === 'text') {
      return element
    }
    // 其余形状（rectangle/ellipse/diamond/箭头）转 label，展开时生成绑定文本
    return {
      ...rest,
      label: { text },
    }
  }
  return element
}

/**
 * @description create 输入的元素骨架（type/x/y 必带，其余字段透传）。
 */
export interface ElementInput {
  id?: string
  type: string
  points?: Array<{ x: number, y: number } | [number, number]>
  startElementId?: string
  endElementId?: string
  fontFamily?: string | number
  [key: string]: unknown
}

/**
 * @description 创建前的元素规范化：id 生成、箭头绑定 id 转 start/end、fontFamily 归一、
 * 绑定箭头缺省 points、簿记时间戳与版本、text 转 label。
 */
export function prepareElement(elementData: ElementInput): ServerElement {
  const { startElementId, endElementId, id: customId, ...elementProps } = elementData
  const id = customId || generateId()
  const element: ServerElement = {
    id,
    ...elementProps,
    points: elementProps.points
      ? normalizePoints(elementProps.points)
      : undefined,
    // 绑定 id 转服务侧 start/end 格式
    ...(startElementId
      ? {
          start: { id: startElementId },
        }
      : {}),
    ...(endElementId
      ? {
          end: { id: endElementId },
        }
      : {}),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    version: 1,
  } as ServerElement

  if (element.fontFamily !== undefined) {
    element.fontFamily = normalizeFontFamily(element.fontFamily)
  }

  // 绑定箭头未给 points 时给默认两点段（展开按绑定形状定位语义，坐标由模型给 x/y）
  if ((startElementId || endElementId) && !elementProps.points) {
    (element as unknown as Record<string, unknown>).points = [
      [0, 0],
      [100, 0],
    ]
  }

  return convertTextToLabel(element)
}

/**
 * @description 更新载荷规范化：points 归一、fontFamily 归一、updatedAt、text 转 label。
 * @param id 目标元素 id。
 * @param updates 字段补丁（x/y/width/height/颜色/text/points 等）。
 * @param knownType 目标元素实际类型；text 转 label 仅在已知为非文本元素时执行。
 *   （独立文本元素的 text 转 label 会导致更新静默失效）。
 */
export function prepareElementUpdate(
  id: string,
  updates: Record<string, unknown>,
  knownType?: string,
): Partial<ServerElement> & { id: string } {
  const { points: rawPoints, ...rest } = updates as {
    points?: Array<{ x: number, y: number } | [number, number]>
    [key: string]: unknown
  }

  const updatePayload: Partial<ServerElement> & { id: string } = {
    id,
    ...rest,
    points: rawPoints
      ? normalizePoints(rawPoints)
      : undefined,
    updatedAt: new Date().toISOString(),
  }

  if (updatePayload.fontFamily !== undefined) {
    updatePayload.fontFamily = normalizeFontFamily(updatePayload.fontFamily)
  }

  const effectiveType = (updates.type as string | undefined) ?? knownType
  if (updatePayload.text !== undefined && effectiveType && effectiveType !== 'text') {
    const { text, ...withoutText } = updatePayload
    return {
      ...withoutText,
      label: { text },
    }
  }

  return updatePayload
}
