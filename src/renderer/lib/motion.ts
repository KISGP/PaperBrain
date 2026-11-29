import type { UiMotionSetting } from '@shared/types'
import { emit, listen } from '@/lib/ipc'
import { logger } from '@/lib/logger'

const MOTION_QUERY = '(prefers-reduced-motion: reduce)'

let currentSetting: UiMotionSetting = 'system'
let settingRevision = 0
let initialized = false

/**
 * @description 解析设置值；缺失或非法值回落为跟随系统。
 */
export function normalizeUiMotion(value: unknown): UiMotionSetting {
  return value === 'full' || value === 'reduce' || value === 'system'
    ? value
    : 'system'
}

/**
 * @description 按设置值更新文档根节点的有效动效模式。
 */
function applyMotionSetting(setting: UiMotionSetting): void {
  currentSetting = setting
  applyEffectiveMotion()
}

/**
 * @description 按当前设置和系统偏好更新文档根节点的有效动效模式。
 */
function applyEffectiveMotion(): void {
  const reduced
    = currentSetting === 'reduce'
      || (currentSetting === 'system' && window.matchMedia(MOTION_QUERY).matches)
  document.documentElement.dataset.motion = reduced ? 'reduce' : 'full'
}

/**
 * @description 判断当前窗口是否应减少动效。
 */
export function isUiMotionReduced(): boolean {
  return document.documentElement.dataset.motion === 'reduce'
}

/**
 * @description 初始化本窗口动效设置、系统偏好监听与跨窗同步。
 */
export function initUiMotion(): void {
  if (initialized)
    return
  initialized = true

  const query = window.matchMedia(MOTION_QUERY)
  query.addEventListener('change', () => {
    if (currentSetting === 'system')
      applyEffectiveMotion()
  })
  listen<{ setting?: unknown }>('ui-motion-changed', (event) => {
    settingRevision += 1
    applyMotionSetting(normalizeUiMotion(event.payload?.setting))
  })

  applyEffectiveMotion()
  const initialRevision = settingRevision
  void window.api
    .getConfig()
    .then((settings) => {
      if (settingRevision !== initialRevision)
        return
      applyMotionSetting(normalizeUiMotion((settings as Record<string, unknown>).uiMotion))
    })
    .catch((error) => {
      logger().error(
        '[ui-motion] initialization failed',
        error instanceof Error
          ? error.stack
          : String(error),
      )
    })
}

/**
 * @description 本窗即时应用动效设置并广播给其他窗口。
 * @param setting 新的动效模式。
 */
export function broadcastUiMotion(setting: UiMotionSetting): void {
  settingRevision += 1
  applyMotionSetting(setting)
  try {
    emit('ui-motion-changed', { setting })
  }
  catch (error) {
    logger().error(
      '[ui-motion] broadcast failed',
      error instanceof Error
        ? error.stack
        : String(error),
    )
  }
}
