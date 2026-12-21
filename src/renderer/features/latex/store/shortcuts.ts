import { logger } from '@renderer/lib/logger'
import { type LatexShortcutDiff, normalizeLatexShortcutDiff } from '@shared/lib/latexShortcuts'
import { useSyncExternalStore } from 'react'

let snapshot: { ready: boolean, diff: LatexShortcutDiff } = { ready: false, diff: {} }
let started = false
const listeners = new Set<() => void>()

function publish(diff: LatexShortcutDiff): void {
  snapshot = { ready: true, diff }
  for (const listener of listeners)
    listener()
}

function start(): void {
  if (started)
    return
  started = true
  let changed = false
  window.api.on('latex-shortcuts-changed', ({ payload }) => {
    changed = true
    publish(normalizeLatexShortcutDiff(payload.shortcuts))
  })
  void window.api.getConfig().then((settings) => {
    if (!changed)
      publish(normalizeLatexShortcutDiff(settings.latexShortcuts))
  }).catch((error: unknown) => {
    logger().warn('[latex-shortcuts] 读取快捷键设置失败，使用默认键位。', error)
    if (!changed)
      publish({})
  })
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  start()
  return () => {
    listeners.delete(listener)
  }
}

/**
 * @description 订阅 LaTeX 快捷键设置，供各源码编辑器即时更新。
 */
export function useLatexShortcuts(): { ready: boolean, diff: LatexShortcutDiff } {
  return useSyncExternalStore(subscribe, () => snapshot)
}
