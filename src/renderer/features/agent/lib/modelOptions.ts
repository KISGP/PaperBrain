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

/**
 * @description 切换模型后，若新模型仍支持原推理等级则恢复该等级；否则保留 Agent 返回的模型默认值。
 * @param modelOption 当前会话的模型配置项。
 * @param modelValue 用户选择的模型值。
 * @param getOptions 读取会话最新配置项，必须在模型配置更新完成后读取。
 * @param setOption 提交一个 ACP 会话配置项。
 * @returns 模型配置更新完成后，必要时完成推理等级恢复。
 */
export async function setModelOptionPreservingReasoning(
  modelOption: AgentConfigOption,
  modelValue: string,
  getOptions: () => AgentConfigOption[],
  setOption: (configId: string, value: string) => Promise<boolean>,
): Promise<void> {
  const previousReasoning = getOptions().find(option => option.category === 'thought_level')
  const previousValue = typeof previousReasoning?.currentValue === 'string'
    ? previousReasoning.currentValue
    : null
  const changed = await setOption(modelOption.id, modelValue)
  if (!changed || previousValue === null)
    return

  const updatedReasoning = getOptions().find(option => option.category === 'thought_level')
  if (!updatedReasoning || updatedReasoning.currentValue === previousValue)
    return
  if (flattenModelOptions(updatedReasoning).some(choice => choice.value === previousValue))
    await setOption(updatedReasoning.id, previousValue)
}
