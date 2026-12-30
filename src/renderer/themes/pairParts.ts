/**
 * @description 配对同名部件。类名在模块初始化时生成，根节点决定生效的变体，切换主题无需重建组件。
 */
export function pairParts<K extends string>(
  classic: Record<K, string>,
  glass: Record<K, string>,
): Record<K, string> {
  const parts = {} as Record<K, string>
  for (const key in classic)
    parts[key] = `${classic[key]} ${glass[key]}`
  return parts
}
