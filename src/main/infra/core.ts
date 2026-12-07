/**
 * @description 应用存储上下文与事件发射契约：各域 service/commands 的公共 DI 类型。
 */

import type { DbHandle } from '@main/infra/db/client'

/**
 * @description 存储根 + SQLite 句柄：域函数第一参数；repo 直调时按表归属取
 *  handle（server 域表）或 localHandle（extract 队列/版面缓存/翻译缓存/术语表/设备设置行）。
 */
export interface Core { dataDir: string, handle: DbHandle, localHandle: DbHandle }

/**
 * @description 主进程 → 渲染层广播事件发射器（app/events.ts broadcast 的函数引用）。
 */
export type Emitter = (event: string, payload: unknown) => void

/**
 * @description 路径片段安全性守卫（附件文件名/画布名/字体 id 等拼进磁盘路径的用户输入）：
 *  空串、`.`、`..`、含路径分隔符或含 `..` 子串一律不安全。
 */
export function isUnsafePathPart(s: string): boolean {
  return !s || s === '.' || s === '..' || /[\\/]/.test(s) || s.includes('..')
}
