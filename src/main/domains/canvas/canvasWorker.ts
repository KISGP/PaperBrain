import { readFileSync, writeFileSync } from 'node:fs'
import { describeScene } from '@main/domains/canvas/core/describe'
import { expandElementsForExport } from '@main/domains/canvas/core/expandElements'
import { prepareElement, prepareElementUpdate } from '@main/domains/canvas/core/normalize'
import { type ExcalidrawBoundElement, type ServerElement } from '@main/domains/canvas/types'
import { fileVersion } from '@main/infra/files/version'
import { serveWorker } from '@main/infra/serialWorker'
import { type CanvasApplyOps } from './service'

/**
 * @description 解析后的场景。
 */
interface ParsedScene {
  elements: ServerElement[]
  appState: Record<string, unknown>
  files: Record<string, unknown>
}

/**
 * @description 场景文本解析：JSON 损坏或结构缺失时抛错——拒绝把损坏内容当空场景，
 * 否则后续写回会把原文件覆盖为近乎空的画布（内容不可恢复，与阅读窗编辑器的拒开守卫同一立场）。
 */
function parseScene(text: string): ParsedScene {
  let parsed: { elements?: unknown, appState?: Record<string, unknown>, files?: Record<string, unknown> }
  try {
    parsed = JSON.parse(text) as typeof parsed
  }
  catch (e) {
    throw new Error(`画布文件损坏，拒绝读取以防止覆盖原内容: ${(e as Error).message}`)
  }
  if (!parsed || !Array.isArray(parsed.elements)) {
    throw new Error('画布文件结构异常（缺少 elements 数组），拒绝读取以防止覆盖原内容')
  }
  return {
    elements: parsed.elements as ServerElement[],
    appState: parsed.appState ?? {},
    files: parsed.files ?? {},
  }
}

/**
 * @description 序列化落盘场景（保持编辑器写盘同构：type/version/source + elements/appState/files）。
 */
function serializeScene(scene: Omit<ParsedScene, 'elements'> & { elements: unknown[] }): string {
  return JSON.stringify({
    type: 'excalidraw',
    version: 2,
    source: 'PaperBrain',
    elements: scene.elements,
    appState: scene.appState,
    files: scene.files,
  })
}

/**
 * @description 形状上绑定标签的文字回填（describe/query 用；真实场景的标签文字挂在独立文本元素上）。
 */
function labelOf(el: ServerElement, byId: Map<string, ServerElement>): string | undefined {
  const ref = (el.boundElements)?.find(b => b.type === 'text')
  if (!ref)
    return undefined
  const child = byId.get(ref.id)
  return child && child.type === 'text'
    ? child.text
    : undefined
}

export type CanvasAction
  = | { kind: 'describe' }
    | { kind: 'get', id: string }
    | { kind: 'query', filter: { type?: string, bbox?: number[] } }
    | { kind: 'apply', ops: CanvasApplyOps }
    | { kind: 'duplicate', ids: string[] }

export interface CanvasJob {
  path: string
  fileName: string
  temporary: string
  action: CanvasAction
}

let cached: { path: string, version: string, scene: ParsedScene } | undefined

serveWorker(({ path, fileName, temporary, action }: CanvasJob) => {
  const version = fileVersion(path)
  const scene = cached?.path === path && cached.version === version
    ? cached.scene
    : parseScene(readFileSync(path, 'utf8'))
  // 写操作可能原地修改绑定关系，即使操作失败也不能复用该场景。
  cached = action.kind === 'apply' || action.kind === 'duplicate'
    ? undefined
    : { path, version, scene }
  const save = (elements: ServerElement[]) => {
    const expanded = expandElementsForExport(elements, { deterministic: true })
    writeFileSync(temporary, serializeScene({ ...scene, elements: expanded }), { flag: 'wx' })
  }
  const text = perform(scene, fileName, action, save)
  return { text, version }
})

/**
 * @description 查询场景或按顺序修改元素并暂存完整结果。
 */
function perform(scene: ParsedScene, fileName: string, action: CanvasAction, save: (elements: ServerElement[]) => void): string {
  switch (action.kind) {
    case 'describe': {
      const byId = new Map(scene.elements.map(e => [e.id, e]))
      const enriched = scene.elements.map((e) => {
        const label = labelOf(e, byId)
        return label
          ? ({
              ...e,
              label: { text: label },
            })
          : e
      })
      return describeScene(enriched)
    }
    case 'apply': {
      const { ops } = action
      const elements = [...scene.elements]
      const byId = new Map(elements.map(e => [e.id, e]))
      const createdIds: string[] = []
      const updatedIds: string[] = []
      const deletedIds: string[] = []

      // create：规范化后追加（label 由展开阶段生成绑定文本）
      for (const input of ops.create ?? []) {
        const el = prepareElement(input)
        elements.push(el)
        byId.set(el.id, el)
        createdIds.push(el.id)
      }

      // update：字段补丁；形状 text 直接同步到绑定标签（展开的 hasBoundText 跳过路径不会重写标签）
      for (const op of ops.update ?? []) {
        const target = byId.get(op.id)
        if (!target)
          throw new Error(`元素不存在: ${op.id}`)
        const set = { ...op.set }
        const hasBoundText = (target.boundElements as readonly ExcalidrawBoundElement[] | null)?.some(b => b.type === 'text')
        if (set.text !== undefined && target.type !== 'text' && hasBoundText) {
          const ref = (target.boundElements as readonly ExcalidrawBoundElement[]).find(b => b.type === 'text')
          const child = ref
            ? byId.get(ref.id)
            : undefined
          if (child && child.type === 'text') {
            byId.set(child.id, {
              ...child,
              text: String(set.text),
              originalText: String(set.text),
              updatedAt: new Date().toISOString(),
            })
            for (let i = 0; i < elements.length; i++) {
              if (elements[i].id === child.id)
                elements[i] = byId.get(child.id)!
            }
          }
          delete set.text
        }
        const patch = prepareElementUpdate(op.id, set, target.type)
        const merged = {
          ...target,
          ...patch,
        }
        byId.set(op.id, merged)
        for (let i = 0; i < elements.length; i++) {
          if (elements[i].id === op.id)
            elements[i] = merged
        }
        updatedIds.push(op.id)
      }

      // delete：级联绑定箭头与标签文字，并清幸存元素上指向被删元素的 boundElements 引用
      const deletedSet = new Set<string>(ops.delete ?? [])
      if (deletedSet.size > 0) {
        for (const el of elements) {
          const sb = el.startBinding as { elementId?: string } | null | undefined
          const eb = el.endBinding as { elementId?: string } | null | undefined
          if ((el.type === 'arrow' || el.type === 'line') && ((sb?.elementId && deletedSet.has(sb.elementId)) || (eb?.elementId && deletedSet.has(eb.elementId)))) {
            deletedSet.add(el.id)
          }
          if (el.type === 'text' && el.containerId && deletedSet.has(el.containerId)) {
            deletedSet.add(el.id)
          }
        }
        for (const el of elements) {
          if (deletedSet.has(el.id) || !el.boundElements)
            continue
          const refs = (el.boundElements).filter(b => !deletedSet.has(b.id))
          el.boundElements = refs.length ? refs : null
        }
        for (let i = elements.length - 1; i >= 0; i--) {
          if (deletedSet.has(elements[i].id)) {
            deletedIds.push(elements[i].id)
            byId.delete(elements[i].id)
            elements.splice(i, 1)
          }
        }
      }

      if (!createdIds.length && !updatedIds.length && !deletedIds.length) {
        throw new Error('ops 为空：需要 create/update/delete 至少一项')
      }

      save(elements)
      const parts: string[] = []
      if (createdIds.length)
        parts.push(`新建 ${createdIds.length} 个元素（id: ${createdIds.join(', ')}）`)
      if (updatedIds.length)
        parts.push(`修改 ${updatedIds.length} 个元素（id: ${updatedIds.join(', ')}）`)
      if (deletedIds.length)
        parts.push(`删除 ${deletedIds.length} 个元素`)
      parts.push(`画布「${fileName}」现有 ${elements.length} 个元素`)
      return parts.join('；')
    }
    case 'get': {
      const { id } = action
      const byId = new Map(scene.elements.map(e => [e.id, e]))
      const el = byId.get(id)
      if (!el)
        throw new Error(`元素不存在: ${id}`)
      const label = labelOf(el, byId)
      return JSON.stringify(label
        ? {
            ...el,
            label: { text: label },
          }
        : el)
    }
    case 'query': {
      const { filter } = action
      const byId = new Map(scene.elements.map(e => [e.id, e]))
      const bbox = filter.bbox
      if (bbox && (!Array.isArray(bbox) || bbox.length !== 4 || bbox.some(n => typeof n !== 'number' || Number.isNaN(n)))) {
        throw new Error('bbox 必须为 [x0, y0, x1, y1] 数字数组')
      }
      const hits = scene.elements.filter((el) => {
        if (filter.type && el.type !== filter.type)
          return false
        if (bbox) {
          const w = el.width || 0
          const h = el.height || 0
          if (el.x + w < bbox[0] || el.x > bbox[2] || el.y + h < bbox[1] || el.y > bbox[3])
            return false
        }
        return true
      })
      const brief = hits.map(el => ({
        id: el.id,
        type: el.type,
        x: el.x,
        y: el.y,
        width: el.width,
        height: el.height,
        text: el.type === 'text'
          ? el.text
          : labelOf(el, byId),
      }))
      return JSON.stringify({ total: scene.elements.length, matched: brief.length, elements: brief })
    }
    case 'duplicate': {
      const { ids } = action
      const byId = new Map(scene.elements.map(e => [e.id, e]))
      const OFFSET = 16
      const newIds: string[] = []
      const clones: ServerElement[] = []
      for (const id of ids) {
        const src = byId.get(id)
        if (!src)
          throw new Error(`元素不存在: ${id}`)
        const newId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
        const clone = {
          ...src,
          id: newId,
          x: src.x + OFFSET,
          y: src.y + OFFSET,
          seed: undefined,
          versionNonce: undefined,
        } as ServerElement
        if (clone.type === 'arrow' || clone.type === 'line') {
          clone.startBinding = null
          clone.endBinding = null
        }
        // 绑定标签文字一并复制（新 id、容器指向副本）；指向原件的箭头引用不随副本带走，
        // 展开阶段按副本绑定（已断开）重扫，不会误挂
        if (clone.boundElements) {
          const textRefs: ExcalidrawBoundElement[] = []
          for (const b of clone.boundElements) {
            if (b.type !== 'text')
              continue
            const child = byId.get(b.id)
            const childNewId = `${newId}-label`
            if (child && child.type === 'text') {
              clones.push({
                ...child,
                id: childNewId,
                x: child.x + OFFSET,
                y: child.y + OFFSET,
                containerId: newId,
                seed: undefined,
                versionNonce: undefined,
              })
            }
            textRefs.push({ type: 'text', id: childNewId })
          }
          clone.boundElements = textRefs.length ? textRefs : null
        }
        clones.push(clone)
        newIds.push(newId)
      }
      save([
        ...scene.elements,
        ...clones,
      ])
      return `已复制 ${newIds.length} 个元素，副本 id: ${newIds.join(', ')}`
    }
  }
}
