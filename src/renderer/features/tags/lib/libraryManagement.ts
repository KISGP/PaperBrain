import { buildTagIndex, tagPathIn } from '@shared/lib/paperOrder'
import { type Tag } from '@shared/types'

/**
 * @description 标签改名目标解析结果：与主进程 renameTag 的路径语义一一对应，供对话框实时提示与按钮门控。
 */
type RenameResolution
  = | { kind: 'same' }
    | { kind: 'invalid', msg: string }
    | { kind: 'rename' }
    | { kind: 'merge', twin: Tag, cross: boolean }
    | { kind: 'move-rename', parentPath: string, leaf: string }

/**
 * @description 主进程错误转人话文案：主进程业务错误已是中文，透传；其余（技术串）换通用兜底。
 */
export function errMsg(e: unknown, fallback: string): string {
  const msg = String((e as Error)?.message || e)
  return /[\u4E00-\u9FA5]/.test(msg)
    ? msg
    : fallback
}

/**
 * @description 解析标签改名目标（与主进程 renameTag 的路径语义一致的渲染层镜像），供对话框实时提示与按钮门控。
 * 同名判定折大小写（与主进程一致）。
 */
export function resolveRenameTarget(tags: Tag[], tag: Tag, input: string): RenameResolution {
  const raw = input.trim()
  if (!raw)
    return { kind: 'invalid', msg: '名称不能为空' }
  const isPath = raw.includes('/')
  const segs = raw.split('/').map(s => s.trim()).filter(Boolean)
  if (segs.length === 0)
    return { kind: 'invalid', msg: '名称不能为空' }
  const byId = new Map(tags.map(t => [t.id, t] as const))
  const kidsOf = new Map<string, Tag[]>()
  const roots: Tag[] = []
  for (const t of tags) {
    const p = t.parentId && byId.get(t.parentId)
      ? t.parentId
      : null
    if (p) {
      const list = kidsOf.get(p)
      if (list)
        list.push(t)
      else kidsOf.set(p, [t])
    }
    else {
      roots.push(t)
    }
  }
  const siblingsUnder = (parent: string | null): Tag[] => parent === null
    ? roots
    : kidsOf.get(parent) ?? []
  let parent: string | null = tag.parentId ?? null
  /** 已解析前缀的段名（末段之前），缺链提示拼最终父路径用 */
  const resolved: string[] = []
  /** 首个缺失段起的剩余链段：目标父必然是新建链，末段不可能命中既有 twin */
  let missingSegs: string[] = []
  if (isPath) {
    // 沿已存在的最长前缀解析；缺失段由主进程自动创建，不再视为无效
    parent = null
    const chain = segs.slice(0, -1)
    let i = 0
    for (const seg of chain) {
      const node: Tag | undefined = siblingsUnder(parent).find(t => t.name.toLowerCase() === seg.toLowerCase())
      if (!node)
        break
      resolved.push(node.name)
      parent = node.id
      i++
    }
    missingSegs = chain.slice(i)
  }
  const leaf = segs.at(-1)
  if (!leaf)
    return { kind: 'invalid', msg: '名称不能为空' }
  const descendants = new Set<string>()
  const walk = (id: string): void => {
    for (const c of kidsOf.get(id) ?? []) {
      descendants.add(c.id)
      walk(c.id)
    }
  }
  walk(tag.id)
  if (parent !== null && (parent === tag.id || descendants.has(parent)))
    return { kind: 'invalid', msg: '不能移动或并入自身及其子级' }
  // 与主进程一致按精确比对判无操作：仅大小写差异是合法改名；链有缺失段时目标父是新建链，必非原位
  if (missingSegs.length === 0 && parent === (tag.parentId ?? null) && leaf === tag.name)
    return { kind: 'same' }
  const twin = missingSegs.length === 0
    ? siblingsUnder(parent).find(t => t.name.toLowerCase() === leaf.toLowerCase() && t.id !== tag.id)
    : undefined
  if (twin)
    return { kind: 'merge', twin, cross: isPath }
  if (isPath) {
    const idx = buildTagIndex(tags)
    return {
      kind: 'move-rename',
      parentPath: missingSegs.length > 0
        ? resolved.concat(missingSegs).join(' / ')
        : parent === null
          ? '顶级'
          : tagPathIn(idx, parent),
      leaf,
    }
  }
  return { kind: 'rename' }
}

/**
 * @description 计算标签子树规模（含自身）。
 */
export function subtreeSize(tags: Tag[], id: string): number {
  return subtreeTotal(tags, [id])
}

/**
 * @description 判断给定标签的子树（含自身）中是否有标签命中 ids。
 */
export function branchContains(tags: Tag[], rootId: string, ids: ReadonlySet<string>): boolean {
  const parentOf = new Map(tags.map(t => [t.id, t.parentId ?? null] as const))
  return [...ids].some((id) => {
    // 步数封顶为标签总数：父链成环时仍然终止
    for (let cursor: string | null | undefined = id, step = 0; cursor && step <= tags.length; step++) {
      if (cursor === rootId)
        return true
      cursor = parentOf.get(cursor) ?? null
    }
    return false
  })
}

/**
 * @description 计算多个标签子树的总规模（跨根去重，含自身）。
 */
export function subtreeTotal(tags: Tag[], ids: string[]): number {
  const seen = new Set<string>()
  const count = (tid: string): number => {
    if (seen.has(tid))
      return 0
    seen.add(tid)
    let n = 1
    for (const t of tags) {
      if (t.parentId === tid)
        n += count(t.id)
    }
    return n
  }
  return ids.reduce((sum, id) => sum + count(id), 0)
}
