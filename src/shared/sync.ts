/**
 * @description WebDAV 认证方式及其设置页选项。
 */

export const WEBDAV_AUTH_OPTIONS = [
  {
    /** Files SDK 使用的认证值。 */
    value: 'password',
    /** 设置页显示名称。 */
    label: 'Basic',
  },
  {
    /** Files SDK 使用的认证值。 */
    value: 'digest',
    /** 设置页显示名称。 */
    label: 'Digest',
  },
] as const

/**
 * @description 设置页支持的自备存储目标及其显示名称。
 */
export const SYNC_TARGET_OPTIONS = [
  { value: 'webdav', label: 'WebDAV' },
  { value: 's3', label: 'Amazon S3' },
  { value: 'r2', label: 'Cloudflare R2' },
] as const

/**
 * @description 自备存储同步方向及其设置页选项。
 */
export const SYNC_MODE_OPTIONS = [
  {
    /** 同步方向值。 */
    value: 'bidirectional',
    /** 设置页显示名称。 */
    label: '双向同步',
  },
  {
    /** 同步方向值。 */
    value: 'push-only',
    /** 设置页显示名称。 */
    label: '只推送',
  },
  {
    /** 同步方向值。 */
    value: 'pull-only',
    /** 设置页显示名称。 */
    label: '只拉取',
  },
] as const

/**
 * @description 自动同步间隔的默认值与允许范围（分钟）。
 */
export const SYNC_INTERVAL_MINUTES = { def: 360, min: 1, max: 10_080 } as const

/**
 * @description 同步方向的默认值。
 */
export const SYNC_MODE_DEFAULT = SYNC_MODE_OPTIONS[0].value

/**
 * @description 自备存储目标类型。
 */
export type SyncTargetKind = (typeof SYNC_TARGET_OPTIONS)[number]['value']

/**
 * @description 自备存储同步方向。
 */
export type SyncMode = (typeof SYNC_MODE_OPTIONS)[number]['value']

/**
 * @description WebDAV 支持的认证方式。
 */
export type WebDavAuthType = (typeof WEBDAV_AUTH_OPTIONS)[number]['value']

/**
 * @description 用户输入的 WebDAV 连接配置。
 */
export interface WebDavConnectionInput {
  /** WebDAV 集合地址。 */
  baseUrl: string
  /** 集合内使用的相对目录。 */
  root: string
  /** WebDAV 用户名。 */
  username: string
  /** WebDAV 密码，仅用于保存时的主进程调用。 */
  password: string
  /** WebDAV 认证方式。 */
  authType: WebDavAuthType
}

/**
 * @description 设置页用于编辑 WebDAV 目标的连接信息，包含解密后的密码。
 * @remarks 密码仅通过同步设置 IPC 返回设置页，不应写入日志。
 */
export interface WebDavTargetSummary {
  /** 同步目标标识。 */
  targetId: string
  /** 目标类型。 */
  kind: 'webdav'
  /** WebDAV 集合地址。 */
  baseUrl: string
  /** 集合内使用的相对目录。 */
  root: string
  /** WebDAV 用户名。 */
  username: string
  /** WebDAV 认证方式。 */
  authType: WebDavAuthType
  /** 已保存的 WebDAV 密码，用于预填密码输入框。 */
  password: string
}

/**
 * @description 用户输入的 S3 连接配置。
 */
export interface S3ConnectionInput {
  /** S3 桶名称。 */
  bucket: string
  /** AWS 区域。 */
  region: string
  /** S3 API 端点；留空时按区域生成 AWS 端点。 */
  endpoint: string
  /** 是否使用路径风格寻址。 */
  forcePathStyle: boolean
  /** 桶内同步对象前缀。 */
  prefix: string
  /** S3 访问密钥 ID。 */
  accessKeyId: string
  /** S3 秘密访问密钥。 */
  secretAccessKey: string
  /** 临时凭据会话令牌。 */
  sessionToken: string
}

/**
 * @description 设置页用于编辑 S3 目标的连接信息，包含解密后的凭据。
 * @remarks 凭据仅通过同步设置 IPC 返回设置页，不应写入日志。
 */
export type S3TargetSummary = S3ConnectionInput & {
  /** 同步目标标识。 */
  targetId: string
  /** 目标类型。 */
  kind: 's3'
}

/**
 * @description 用户输入的 Cloudflare R2 连接配置。
 */
export interface R2ConnectionInput {
  /** R2 桶名称。 */
  bucket: string
  /** Cloudflare 账号 ID；使用自定义端点时可为空。 */
  accountId: string
  /** R2 S3 API 端点覆盖值。 */
  endpoint: string
  /** 桶内同步对象前缀。 */
  prefix: string
  /** R2 访问密钥 ID。 */
  accessKeyId: string
  /** R2 秘密访问密钥。 */
  secretAccessKey: string
}

/**
 * @description 设置页用于编辑 R2 目标的连接信息，包含解密后的凭据。
 * @remarks 凭据仅通过同步设置 IPC 返回设置页，不应写入日志。
 */
export type R2TargetSummary = R2ConnectionInput & {
  /** 同步目标标识。 */
  targetId: string
  /** 目标类型。 */
  kind: 'r2'
}

/**
 * @description 当前设置页可编辑的自备存储目标。
 */
export type SyncTargetSummary
  = | WebDavTargetSummary
    | S3TargetSummary
    | R2TargetSummary

/**
 * @description 当前同步目标的设置摘要。
 */
export interface SyncConfiguration {
  /** 当前自备存储目标；未配置时为空。 */
  target: SyncTargetSummary | null
  /** 本机自备存储同步是否启用。 */
  enabled: boolean
  /** 本机执行自备存储同步时采用的方向。 */
  mode: SyncMode
  /** 自动同步间隔，单位为分钟。 */
  intervalMinutes: number
  /** 下次自动同步的时间戳；未配置目标或关闭同步时为空。 */
  nextSyncAt: number | null
  /** 最近一次同步的完成时间戳。 */
  lastSyncAt: number | null
  /** 最近一次同步失败原因。 */
  lastSyncError: string | null
  /** 当前运行或恢复中的同步进度。 */
  activeSync: SyncProgress | null
  /** 等待用户裁决的记录或附件冲突。 */
  conflicts: SyncConflict[]
  /** 远端文库结构版本过旧、等待覆盖升级的挂起状态；正常同步时为空。 */
  schemaGate: SyncSchemaGate | null
}

/**
 * @description 远端清单文库结构版本低于本机时的挂起状态，由最近一次失败的同步轮写入。
 */
export interface SyncSchemaGate {
  /** 远端清单携带的文库结构版本。 */
  remoteSchemaVersion: number
  /** 本机文库结构版本。 */
  localSchemaVersion: number
}

/**
 * @description 同步过程的阶段和逐项传输进度。
 */
export interface SyncProgress {
  /** 本轮同步标识。 */
  runId: string
  /** 当前同步阶段。 */
  phase: 'reading' | 'merging' | 'applying' | 'preparingFiles' | 'transferringRecords' | 'transferringFiles' | 'publishing'
  /** 当前处理项目；没有当前项目时为空。 */
  currentItem: string | null
  /** 当前阶段已处理项目数。 */
  completed: number
  /** 当前阶段项目总数。 */
  total: number
  /** 本轮已发送字节数。 */
  bytesUp: number
  /** 本轮已接收字节数。 */
  bytesDown: number
  /** 最近一次进度更新时间。 */
  updatedAt: number
}

/**
 * @description 同步冲突一侧的值，exists 区分字段缺失与字段值为 null。
 */
export interface SyncConflictValue {
  /** 字段或记录在该侧是否存在。 */
  exists: boolean
  /** 字段或记录内容。 */
  value?: unknown
}

/**
 * @description 同步合并后等待用户选择的单字段、整条记录或附件内容冲突。
 */
export interface SyncConflict {
  /** 稳定的冲突标识。 */
  id: string
  /** 冲突来源表。 */
  table: string
  /** 冲突文件在设置页中显示的名称。 */
  displayName?: string
  /** 记录在主键空间中的标识。 */
  recordId: string
  /** 记录主键值。 */
  primaryKey: unknown[]
  /** 字段名；附件内容冲突使用 $content，整条记录冲突使用 $record。 */
  field: string
  /** 同步前共同基准。 */
  base: SyncConflictValue
  /** 当前本地值。 */
  local: SyncConflictValue
  /** 当前远端值。 */
  remote: SyncConflictValue
}

/**
 * @description 设置页提交的冲突裁决。
 */
export interface SyncConflictResolution {
  /** 冲突标识。 */
  conflictId: string
  /** 保留本地或采用远端值。 */
  choice: 'local' | 'remote'
}

/**
 * @description 一轮自备存储同步的传输摘要。
 */
export interface SyncRunResult {
  /** 本轮是否完整结束，或仍有等待裁决的冲突。 */
  status: 'completed' | 'conflicts'
  /** 上传的记录数。 */
  uploadedRecords: number
  /** 下载的记录数。 */
  downloadedRecords: number
  /** 上传的附件数。 */
  uploadedFiles: number
  /** 下载的附件数。 */
  downloadedFiles: number
  /** 等待用户处理的冲突数。 */
  conflicts: number
  /** 本轮发送的字节数。 */
  bytesUp: number
  /** 本轮接收的字节数。 */
  bytesDown: number
}

/**
 * @description 一轮同步中已完成的记录、文件或冲突处理项目。
 */
export interface SyncHistoryItem {
  /** 项目属于文库记录、文件资产或冲突。 */
  kind: 'record' | 'file' | 'conflict'
  /** 对项目执行的方向或结果。 */
  action: 'upload' | 'download' | 'upload-delete' | 'download-delete' | 'conflict'
  /** 可供用户识别项目的名称，不含记录内容。 */
  label: string
  /** 本项目传输的字节数；未传输时为 0。 */
  bytes: number
}

/**
 * @description 最近一次自备存储同步的本机历史摘要。
 */
export interface SyncHistoryEntry {
  /** 同步轮次标识。 */
  runId: string
  /** 本轮同步使用的目标类型。 */
  targetKind: SyncTargetKind
  /** 不含凭据的目标显示名称。 */
  targetLabel: string
  /** 本轮使用的同步方向。 */
  mode: SyncMode
  /** 本轮开始时间戳。 */
  startedAt: number
  /** 本轮完成或失败时间戳。 */
  completedAt: number
  /** 本轮总体结果。 */
  status: 'completed' | 'no-changes' | 'conflicts' | 'failed'
  /** 上传的记录数。 */
  uploadedRecords: number
  /** 下载的记录数。 */
  downloadedRecords: number
  /** 上传的文件数。 */
  uploadedFiles: number
  /** 下载的文件数。 */
  downloadedFiles: number
  /** 本轮删除的记录数。 */
  deletedRecords: number
  /** 本轮删除的文件数。 */
  deletedFiles: number
  /** 等待用户处理的冲突数。 */
  conflicts: number
  /** 本轮发送的字节数。 */
  bytesUp: number
  /** 本轮接收的字节数。 */
  bytesDown: number
  /** 失败原因；其他结果为空。 */
  error: string | null
  /** 本轮已完成的明细项目。 */
  items: SyncHistoryItem[]
}
