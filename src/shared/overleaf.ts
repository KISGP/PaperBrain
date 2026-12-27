/**
 * @description Overleaf 同步跨进程契约：账号状态、项目绑定、双向同步计划与执行结果、同步日志。
 * Overleaf 账号连接状态。
 */
export interface OverleafAccountStatus {
  /** 是否已连接 Overleaf 账号。 */
  connected: boolean
  /** 连接账号的邮箱；连接时从 Overleaf 页面读取，旧连接可能缺省。 */
  email?: string
}

/**
 * @description Overleaf 会话过期的稳定错误消息。
 * @remarks IPC 错误契约只透传 message，主进程把任意一次远端调用上的会话过期统一转成本消息，渲染层按本消息识别。
 */
export const OVERLEAF_SESSION_EXPIRED_MESSAGE = 'Overleaf Cookie 已过期，请在设置 → LaTeX 中重新连接'

/**
 * @description 冲突预览单侧文本的字节上限，超出部分不传输。
 */
export const OVERLEAF_CONFLICT_PREVIEW_MAX_BYTES = 512 * 1024

/**
 * @description 判断一段错误消息或失败说明是否为 Overleaf 会话过期。
 * @param message 错误消息或同步日志里的失败说明。
 * @returns 与会话过期稳定消息完全一致时为 true。
 */
export function isOverleafSessionExpiredMessage(message: unknown): boolean {
  return message === OVERLEAF_SESSION_EXPIRED_MESSAGE
}

/**
 * @description Overleaf 项目清单条目（绑定选择器用）。
 */
export interface OverleafProjectSummary {
  /** Overleaf 项目 id。 */
  id: string
  /** 项目名。 */
  name: string
  /** 远端最近更新时间（ISO 字符串，读取不到时为空）。 */
  lastUpdated: string
}

/**
 * @description 已导入并绑定的本机项目入口。
 */
export interface OverleafProjectImportResult {
  /** 相对于论文附件目录的工作区路径。 */
  directory: string
  /** 相对于论文附件目录的 LaTeX 入口路径。 */
  fileName: string
}

/**
 * @description LaTeX 工作区与 Overleaf 项目的绑定信息。
 */
export interface OverleafBindingInfo {
  /** 是否已绑定 Overleaf 项目。 */
  bound: boolean
  /** Overleaf 项目 id。 */
  projectId?: string
  /** 绑定时的项目名快照（展示用）。 */
  projectName?: string
  /** 上次成功同步完成时间（毫秒）。 */
  lastSyncedAt?: number
}

/**
 * @description 本机 LaTeX 工作区与 Overleaf 项目的绑定清单。
 */
export interface OverleafWorkspaceBinding {
  /** 论文条目 id。 */
  paperId: string
  /** 论文标题；关联论文已删除时缺省。 */
  paperTitle?: string
  /** 工作区相对附件目录的路径；空字符串表示主工作区。 */
  workspaceRoot: string
  /** Overleaf 项目 id。 */
  projectId: string
  /** 绑定时记录的 Overleaf 项目名。 */
  projectName: string
  /** 上次成功同步完成时间（毫秒）。 */
  lastSyncedAt?: number
}

/**
 * @description 单个文件的同步动作。
 */
export type OverleafSyncAction = 'upload' | 'download' | 'merge' | 'delete_remote' | 'delete_local'

/**
 * @description 同步冲突种类：双侧都改 / 远端已删本地改 / 本地已删远端改。
 */
export type OverleafSyncConflictKind = 'modified_both' | 'remote_deleted_local_modified' | 'local_deleted_remote_modified'

/**
 * @description 需要逐文件裁决的同步冲突。
 */
export interface OverleafSyncConflict {
  /** 一侧内容被清空，须逐项选择。 */
  emptied?: boolean
  /** 上次写入结果未确认，需要重新比较并逐项裁决。 */
  interrupted?: boolean
  /** 工作区相对路径。 */
  path: string
  /** 冲突种类。 */
  kind: OverleafSyncConflictKind
}

/**
 * @description 删除、清空和中断恢复均需逐项选择，批量应用只覆盖普通修改冲突。
 */
export function canBatchResolveOverleaf(conflict: OverleafSyncConflict): boolean {
  return conflict.kind === 'modified_both' && !conflict.interrupted && !conflict.emptied
}

/**
 * @description 冲突弹窗中单侧文件的预览状态。
 */
export type OverleafConflictVersion
  = { kind: 'deleted' }
    | { kind: 'binary' | 'too_large', size: number }
    | { kind: 'text', text: string, size: number }

/**
 * @description 同一条同步计划中可执行项目的两侧文件版本。
 */
export interface OverleafPlanFilePreview {
  /** 需要用户明确选择的合并候选原文。 */
  proposal?: string
  /** 生成计划时记录的本地文件版本。 */
  local: OverleafConflictVersion
  /** 生成计划时下载的远端快照版本。 */
  remote: OverleafConflictVersion
}

/**
 * @description 不参与本轮同步的文件及原因。
 */
export interface OverleafSyncSkip {
  /** 工作区相对路径。 */
  path: string
  /** 跳过原因：dirty=编辑器有未保存缓冲。 */
  reason: 'dirty'
}

/**
 * @description 一次双向同步的执行计划。
 */
export interface OverleafSyncPlan {
  /** 可按共同原文自动合并的源文件。 */
  merges: string[]
  /** 主进程内存中的计划句柄，执行时回传。 */
  planId: string
  /** 本地新增或改动，推送到远端。 */
  uploads: string[]
  /** 远端新增或改动，拉回本地。 */
  downloads: string[]
  /** 本地已删且远端未改，待确认后删除远端。 */
  deleteRemote: string[]
  /** 远端已删且本地未改，待确认后删除本地。 */
  deleteLocal: string[]
  /** 待逐文件裁决的冲突。 */
  conflicts: OverleafSyncConflict[]
  /** 不参与本轮同步的文件及原因。 */
  skipped: OverleafSyncSkip[]
  /** 参与比较的文件已一致，未保存文件另见 skipped。 */
  upToDate: boolean
}

/**
 * @description 同步执行中失败的单个文件。
 */
export interface OverleafSyncFailure {
  /** 工作区相对路径。 */
  path: string
  /** 失败原因。 */
  detail: string
}

/**
 * @description 同步执行的确认决定。
 */
export interface OverleafExecuteDecision {
  /** planOverleafSync 返回的计划句柄。 */
  planId: string
  /** 冲突裁决：路径 → 保留的一侧；该侧已删除时同步删除。 */
  resolutions: Record<string, 'local' | 'remote' | 'merge'>
  /** 用户确认执行的删除路径（含删远端与删本地）。 */
  approvedDeletes: string[]
  /** 确认时编辑器仍有未保存缓冲的工作区相对路径。 */
  dirtyPaths: string[]
}

/**
 * @description 同步执行结果。
 */
export interface OverleafSyncExecuteResult {
  /** 实际完成的文件数。 */
  changed: number
  /** 本次跳过的文件数。 */
  skipped: number
  /** 同步日志的 run id。 */
  runId: number
  /** 全部动作成功为 success，任一失败为 error。 */
  status: 'success' | 'error'
  /** 失败文件清单。 */
  failed: OverleafSyncFailure[]
  /** 本地工作区文件是否因本轮同步发生变化（下载或删除本地），供调用方刷新文件树。 */
  localChanged: boolean
}

/**
 * @description 同步日志中的单文件记录。
 */
export interface OverleafSyncFileRecord {
  /** 工作区相对路径。 */
  path: string
  /** 动作或跳过类别：skip_dirty=脏缓冲跳过；skip_unconfirmed=未确认的删除或未裁决的冲突跳过。 */
  action: OverleafSyncAction | 'skip_dirty' | 'skip_unconfirmed'
  /** 执行结果。 */
  status: 'done' | 'failed' | 'skipped'
  /** 失败或跳过说明。 */
  detail?: string
}

/**
 * @description 同步日志的一次运行摘要。
 */
export interface OverleafSyncRunSummary {
  /** 本机保留了此次同步的历史副本。 */
  hasHistory: boolean
  /** run id。 */
  id: number
  /** 开始时间（毫秒）。 */
  startedAt: number
  /** 结束时间（毫秒）；进行中缺省。 */
  finishedAt?: number
  /** 全部动作成功为 success，任一失败为 error。 */
  status: 'success' | 'error'
  /** 失败摘要。 */
  error?: string
  /** 本轮文件记录。 */
  files: OverleafSyncFileRecord[]
}

/**
 * @description Overleaf 同步进度事件载荷（事件名 `latex-overleaf-progress`）。
 */
export interface OverleafSyncProgress {
  /** 论文 id。 */
  paperId: string
  /** 工作区根。 */
  workspaceRoot: string
  /** 所处阶段。 */
  phase: 'planning' | 'executing' | 'success' | 'error'
  /** 执行阶段当前处理的路径。 */
  current?: string
  /** 已完成动作数。 */
  done?: number
  /** 动作总数。 */
  total?: number
}

/** 自动同步暂停时不产生计划或执行结果。 */
export interface OverleafSyncPause {
  /** 在线检查未通过的原因。 */
  paused: 'collaborators' | 'presenceUnknown'
}
