/**
 * @description 设置项落盘统一入口：patch 合并语义（主进程合并写）+ 失败可见（日志 + toast）。
 * 渲染层只传变更键，双窗并发写不同键互不覆盖；需要后续动作（事件广播）的
 * 调用方按返回的成败判定。
 */

import { logger } from '@renderer/lib/logger'
import { queryClient } from '@renderer/lib/queryClient'
import { type Settings } from '@shared/types'
import toast from 'react-hot-toast'

/**
 * @description 保存一个设置 patch（主进程合并写）；失败记日志并 toast。
 * @param patch 变更键集合（只传本次改动的键）。
 * @returns 成功后等待配置刷新，返回落盘成败；false 时调用方应跳过依赖落盘成功的后续动作。
 */
export async function saveSetting(patch: Partial<Settings>): Promise<boolean> {
  try {
    await window.api.saveConfig(patch)
  }
  catch (e) {
    logger().error('[saveSetting]', e instanceof Error
      ? e.stack
      : String(e))
    toast.error('设置保存失败')
    return false
  }
  try {
    await queryClient.invalidateQueries({
      queryKey: ['config'],
    }, { throwOnError: true })
  }
  catch (e) {
    logger().error('[saveSetting] 设置已保存，刷新配置失败', e instanceof Error
      ? e.stack
      : String(e))
  }
  return true
}
