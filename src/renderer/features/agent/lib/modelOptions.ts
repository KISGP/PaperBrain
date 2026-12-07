import { type AgentConfigOption } from '@renderer/features/agent/store'

/**
 * @description 摊平后的一个可选项：group 为所属供应商名（扁平结构时为 null）。
 */
export interface ModelChoice { value: string, name: string, group: string | null }

/**
 * @description 把 configOptions 里 select 项的 options 摊平成扁平可选项列表，兼容两种结构：
 *              扁平 `{value,name}`；分组 `{group,name,options:[{value,name}]}`（dsh model 按供应商分组）。
 * @param option 单个配置项（category=model 的 select）。
 * @returns 保留原始顺序的扁平列表，分组结构下每项带上所属供应商名。
 */
export function flattenModelOptions(option: AgentConfigOption): ModelChoice[] {
  const out: ModelChoice[] = []
  for (const o of option.options ?? []) {
    if (o.options?.length) {
      for (const leaf of o.options) out.push({ value: leaf.value, name: leaf.name, group: o.name })
    }
    else if (o.value !== undefined) {
      out.push({ value: o.value, name: o.name, group: null })
    }
  }
  return out
}
