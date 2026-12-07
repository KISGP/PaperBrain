/**
 * @description 标签选择器共用工具：树形候选行构建、路径解析、斜杠路径建链（TagEditor 与 BatchBar 共用）。
 */

import { type Tag } from '@shared/types'

/**
 * @description 树形候选行（DFS 顺序）；structural=仅作结构上下文展示的祖先行（自身已在排除集内，如论文已挂）。
 */
export interface TagRow {
  tag: Tag
  /** 树深度（顶级=0），缩进用 */
  depth: number
  /** 全路径显示串（祖先链名以 / 连接，与建链输入语法一致，含被排除的祖先段） */
  path: string
  structural: boolean
}

/**
 * @description 构建树形候选行（DFS 顺序，同级按字典序）：excludeIds 内的标签不作候选行，
 * 但存在候选后代时保留为结构祖先行（structural，供点击挂其子级时看清归属）；
 * 无任何候选的子树整枝剪掉。悬挂父引用降级为顶级；parent 链环上的节点不可达即不展示。
 */
export function buildTagRows(tags: Tag[], excludeIds?: Set<string>): TagRow[] {
  const excluded = excludeIds ?? new Set<string>()
  const byId = new Map(tags.map(t => [t.id, t] as const))
  const children = new Map<string, Tag[]>()
  const roots: Tag[] = []
  for (const t of tags) {
    const parent = t.parentId && byId.get(t.parentId)
      ? t.parentId
      : null
    if (parent) {
      const list = children.get(parent)
      if (list)
        list.push(t)
      else children.set(parent, [t])
    }
    else {
      roots.push(t)
    }
  }
  const byName = (a: Tag, b: Tag): number =>
    a.name.localeCompare(b.name, 'zh', { sensitivity: 'base' })
  for (const list of children.values()) list.sort(byName)
  roots.sort(byName)
  /** 该节点或其任意后代是否为候选（非排除） */
  const hasCandidate = (t: Tag): boolean => {
    if (!excluded.has(t.id))
      return true
    return (children.get(t.id) ?? []).some(hasCandidate)
  }
  const rows: TagRow[] = []
  const visit = (t: Tag, depth: number, prefix: string): void => {
    if (!hasCandidate(t))
      return
    const path = prefix
      ? `${prefix} / ${t.name}`
      : t.name
    rows.push({
      tag: t,
      depth,
      path,
      structural: excluded.has(t.id),
    })
    for (const c of children.get(t.id) ?? []) visit(c, depth + 1, path)
  }
  for (const r of roots) visit(r, 0, '')
  return rows
}

/**
 * @description 路径串按字典解析出叶标签（任一段不存在即 null）：段名 trim、空段忽略。
 * 段匹配 = 同父下同名（与 addTag 幂等规则一致），忽略大小写。
 */
export function resolveTagPath(tags: Tag[], path: string): Tag | null {
  const segs = path
    .split('/')
    .map(s => s.trim())
    .filter(Boolean)
  if (segs.length === 0)
    return null
  let parentId: string | null = null
  let cur: Tag | undefined
  for (const seg of segs) {
    cur = tags.find(t => t.name.toLowerCase() === seg.toLowerCase() && (t.parentId ?? null) === parentId)
    if (!cur)
      return null
    parentId = cur.id
  }
  return cur ?? null
}

/**
 * @description 斜杠路径逐级 find-or-create 标签链并返回叶标签（「CVPR/2026」建 CVPR 与其下 2026）：
 * addTag 同父下同名幂等，链上已有段直接复用；空段忽略、全空返回 null；
 * 建签不负责失效缓存，由调用方刷新字典载荷。
 */
export async function ensureTagChain(path: string): Promise<Tag | null> {
  const segs = path
    .split('/')
    .map(s => s.trim())
    .filter(Boolean)
  if (segs.length === 0)
    return null
  let parentId: string | null = null
  let leaf: Tag | null = null
  for (const seg of segs) {
    leaf = await window.api.addTag(seg, parentId)
    parentId = leaf.id
  }
  return leaf
}
