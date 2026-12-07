/**
 * @description 论文窗口排序缓存的数据版本：只在影响排序、计数或字典的写路径上递增。
 */

let version = 0

/**
 * @description 当前数据版本（窗口排序缓存与渲染层失效判断的依据）。
 * @returns 单调递增的版本号。
 */
export function papersVersion(): number {
  return version
}

/**
 * @description 递增数据版本：论文排序字段、标签/分组挂载或字典（来源）变化时调用。
 * @remarks 阅读进度等不进排序列的写入不递增，避免高频事件反复触发全库重排。
 */
export function bumpPapersVersion(): void {
  version += 1
}
