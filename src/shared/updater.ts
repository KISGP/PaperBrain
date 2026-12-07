/**
 * @description 更新流程状态机阶段：idle 为未发现新版本或后台下载失败后的回落态。
 */

export type UpdaterPhase
  = | 'idle'
    | 'checking'
    | 'downloading'
    | 'downloaded'

/**
 * @description 应用更新状态快照（`updater_status`/`updater_check` 返回值与 `updater-state` 事件载荷）。
 */
export interface UpdaterSnapshot {
  /** 当前运行的应用版本号。 */
  appVersion: string
  /** 状态机阶段。 */
  phase: UpdaterPhase
  /** 新版本号；未发现新版本时为 null。 */
  version: string | null
  /** 已下载字节数；仅 downloading 阶段有意义。 */
  received: number
  /** 下载总字节数；仅 downloading 阶段有意义。 */
  total: number
  /** 最近一次后台失败原因；无失败时为 null。 */
  error: string | null
}
