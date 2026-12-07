/**
 * @description 标签树结构工具：父子索引与子树展开（主进程标签筛选与渲染层标签树共用）。
 */

import { type Tag } from '@shared/types'

/**
 * @description 同级标签排序：sortOrder 升序，同序按名称；缺省 sortOrder 视为 0。
 * @param a 标签 A。
 * @param b 标签 B。
 * @returns 排序比较值。
 */
function sortTagSiblings(a: Tag, b: Tag): number {
  return (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name, 'zh')
}

/**
 * @description 构建父子索引：roots 为顶级标签（已排序），children 为每个父下的子标签列表（已排序）。
 * @param tags 全量标签字典。
 * @returns 顶级列表与父 id → 子列表映射；悬挂父引用降级为顶级。
 */
export function tagChildrenIndex(tags: Tag[]): {
  roots: Tag[]
  children: Map<string, Tag[]>
} {
  const byId = new Map(tags.map(t => [t.id, t] as const))
  const children = new Map<string, Tag[]>()
  const roots: Tag[] = []
  for (const t of tags) {
    const parent = t.parentId && byId.has(t.parentId)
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
  roots.sort(sortTagSiblings)
  for (const list of children.values()) list.sort(sortTagSiblings)
  return { roots, children }
}

/**
 * @description 取某标签的整棵子树 id 集合（含自身）。
 * @param tags 全量标签字典。
 * @param rootId 子树根标签 id。
 * @returns 子树内全部标签 id。
 * @remarks 父链成环时按已访问集合截断。
 */
export function tagSubtreeIds(tags: Tag[], rootId: string): Set<string> {
  const { children } = tagChildrenIndex(tags)
  const out = new Set<string>()
  const stack = [rootId]
  while (stack.length > 0) {
    const id = stack.pop()!
    if (out.has(id))
      continue
    out.add(id)
    for (const c of children.get(id) ?? []) stack.push(c.id)
  }
  return out
}
