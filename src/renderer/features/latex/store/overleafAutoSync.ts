import { emit, listen } from '@renderer/lib/ipc'
import { logger } from '@renderer/lib/logger'
import { saveSetting } from '@renderer/lib/settings'
import { LATEX_OVERLEAF_AUTO_SYNC_MINUTES, LATEX_OVERLEAF_AUTO_SYNC_MINUTES_DEFAULT, pickGear } from '@shared/lib/settingsMeta'
import { type Settings } from '@shared/types'
import { useEffect } from 'react'
import { create } from 'zustand'

let initialized = false

/**
 * @description Overleaf 自动同步设置的工作副本：开关与间隔档位（分钟）。
 */
export interface OverleafAutoSyncSetting {
  // 是否开启自动同步。
  enabled: boolean
  // 自动同步间隔档位（分钟）。
  minutes: number
}

/**
 * @description 把设置快照规整为自动同步开关与间隔档位；缺省或越界的档位回落默认档。
 * @param settings 设置快照。
 * @returns 规整后的自动同步设置。
 */
export function readOverleafAutoSync(settings: Partial<Settings>): OverleafAutoSyncSetting {
  return {
    enabled: settings.latexOverleafAutoSync !== false,
    minutes: pickGear(settings.latexOverleafAutoSyncMinutes, LATEX_OVERLEAF_AUTO_SYNC_MINUTES, LATEX_OVERLEAF_AUTO_SYNC_MINUTES_DEFAULT),
  }
}

/**
 * @description Overleaf 自动同步设置的内存副本；初值即默认开启与默认间隔，首次订阅后读取一次设置，此后经跨窗广播事件更新。
 * @remarks config_get 开销高，自动同步心跳不重读设置，设置变更只经事件到达。
 */
export const useOverleafAutoSync = create<OverleafAutoSyncSetting>(() => ({
  enabled: true,
  minutes: LATEX_OVERLEAF_AUTO_SYNC_MINUTES_DEFAULT,
}))

/**
 * @description 初始化自动同步设置副本：读取一次设置并订阅跨窗变更，每个渲染进程只执行一次。
 * @remarks 设置读取失败时保留默认值并记日志。
 */
function initOverleafAutoSync(): void {
  if (initialized)
    return
  initialized = true
  void window.api.getConfig()
    .then(settings => useOverleafAutoSync.setState(readOverleafAutoSync(settings)))
    .catch((error: unknown) => {
      logger().error(`[latex] 自动同步设置读取失败: ${String((error as Error)?.message ?? error)}`)
    })
  listen('latex-overleaf-autosync-changed', (e) => {
    useOverleafAutoSync.setState(readOverleafAutoSync({
      latexOverleafAutoSync: e.payload.enabled,
      latexOverleafAutoSyncMinutes: e.payload.minutes,
    }))
  })
}

/**
 * @description 订阅 Overleaf 自动同步设置的工作副本；首次挂载时读取设置并订阅跨窗变更。
 * @returns 当前的自动同步开关与间隔档位。
 */
export function useOverleafAutoSyncSetting(): OverleafAutoSyncSetting {
  const setting = useOverleafAutoSync()
  useEffect(() => {
    initOverleafAutoSync()
  }, [])
  return setting
}

/**
 * @description 保存 Overleaf 自动同步设置并广播到全部窗口。
 * @param patch 变更键集合，只传本次改动的键。
 * @param current 未改动键的当前值，随广播载荷带给其他窗口。
 * @returns 落盘成败；落盘失败时不广播。
 */
export async function saveOverleafAutoSyncSetting(
  patch: { latexOverleafAutoSync?: boolean, latexOverleafAutoSyncMinutes?: number },
  current: OverleafAutoSyncSetting,
): Promise<boolean> {
  if (!(await saveSetting(patch)))
    return false
  emit('latex-overleaf-autosync-changed', {
    enabled: patch.latexOverleafAutoSync ?? current.enabled,
    minutes: patch.latexOverleafAutoSyncMinutes ?? current.minutes,
  })
  return true
}
