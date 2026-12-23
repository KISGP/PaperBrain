import { type SyncConflict, type SyncProgress, type SyncRunResult } from '@shared/sync'

/**
 * @description 同步合并使用的单条文库记录。
 */
export interface SyncRecord {
  /** 由表名和主键计算的稳定标识。 */
  id: string
  /** 文库表名。 */
  table: string
  /** 复合主键的各列值。 */
  primaryKey: unknown[]
  /** 记录内容；null 表示记录已删除。 */
  row: Record<string, unknown> | null
}

/**
 * @description 一条远端记录的内容地址；deleted 表示该主键已删除。
 */
export interface RemoteRecordRef {
  table: string
  primaryKey: unknown[]
  hash?: string
  deleted?: true
}

/**
 * @description 远端附件内容地址。
 */
export interface RemoteFileRef {
  hash: string
  size: number
  chunks?: RemoteFileChunk[]
}

/**
 * @description 一段附件内容寻址对象。
 */
export interface RemoteFileChunk {
  // 内容块的 SHA-256。
  hash: string
  // 内容块字节数。
  size: number
}

/**
 * @description 远端自备存储文库清单。
 */
export interface RemoteManifest {
  format: 2
  generation: number
  commitId: string
  /** 文库结构版本。 */
  schemaVersion: number
  /** 发布当前结构版本的覆盖升级标识，后续同步发布沿用。 */
  schemaUpgradeId?: string
  records: Record<string, RemoteRecordRef>
  files: Record<string, RemoteFileRef>
}

/**
 * @description 远端当前提交指针。
 */
export interface RemoteManifestPointer {
  format: 1 | 2
  generation: number
  commitId: string
  manifestKey: string
}

/**
 * @description 本地附件在共同基准中的内容及文件属性。
 */
export interface FileCheckpoint {
  hash: string
  size: number
  mtimeMs: number
}

/**
 * @description 本机与指定远端最后一次确认一致的基准。
 */
export interface SyncBaseline {
  records: SyncRecord[]
  files: Record<string, FileCheckpoint>
  manifestHash: string
  forceLocalIds: string[]
  // 等待应用到远端的本机字段裁决。
  forceLocalFields: Array<{ recordId: string, field: string }>
  // 等待应用到远端的本机附件裁决。
  forceLocalFiles: string[]
}

/**
 * @description 发布远端覆盖升级前持久化的本机收尾状态。
 */
export interface RemoteRebuildPlan {
  // 当前结构版本的覆盖升级标识。
  upgradeId: string
  // 计划发布的文库结构版本。
  schemaVersion: number
  // 与覆盖升级提交对应的本机快照。
  baseline: SyncBaseline
}

/**
 * @description 裁决提交后需要替换、移动或移入备份的本机文件。
 */
export interface ConflictFileChange {
  // 附件根目录内的正斜杠相对路径。
  path: string
  // 清理失去引用的文件时没有需要更新的共同基准键。
  key: string | null
  // 登记附件的内容裁决需要保留启动扫描所需的存在状态。
  attachment?: true
  // 删除文件时为 null。
  hash: string | null
  // 提交前目标文件的属性签名；文件不存在时为 null。
  before: string | null
  // 路径裁决保留本机内容时，从此路径移动文件。
  from?: string
  // 新计划记录改名后仍稳定的文件签名。
  sourceBefore?: string
  targetBefore?: string | null
  installed?: string
}

/**
 * @description 提交前保存的裁决计划，供回滚暂存文件或补完已提交裁决。
 */
export interface ConflictResolutionPlan {
  id: string
  targetId: string
  conflictIds: string[]
  files: ConflictFileChange[]
  baseline: SyncBaseline
  conflicts: SyncConflict[]
  // 文件及设备状态均提交后，仅剩暂存和备份清理。
  finished: boolean
}

/**
 * @description 同步引擎返回的执行结果与待处理冲突。
 */
export interface SyncEngineOutput {
  result: SyncRunResult
  conflicts: SyncConflict[]
}

/**
 * @description SQLite 表结构及其主键顺序。
 */
export interface TableShape {
  name: string
  columns: string[]
  primaryKey: string[]
}

/**
 * @description 已校验的 SQLite 可写入值。
 */
export type SqliteValue = string | number | null

/**
 * @description 一项可独立传输和解决冲突的本地文件。
 */
export interface FileAsset {
  key: string
  recordId: string
  table: string
  primaryKey: unknown[]
  displayName: string
  path: string
  parentAttachmentId: string | null
  itemId: string
}

/**
 * @description 本地同步文件的路径和内容状态。
 */
export type LocalFileState = {
  version: string
  hash: string
  size: number
  mtimeMs: number
  path: string
} | null

/**
 * @description 合并后待发布或拉取的文件内容。
 */
export type FileChoice
  = | {
    hash: string
    size: number
    // 文件变化来自本机或远端。
    source: 'local' | 'remote'
  }
  | { source: 'keep' }

/**
 * @description 同步引擎向服务编排层报告的当前阶段进度。
 */
export type SyncProgressUpdate = Omit<SyncProgress, 'runId' | 'updatedAt'>

/**
 * @description 一轮同步读取的本地、远端和共同基准快照。
 */
export interface SyncSnapshot {
  /** 读取本地记录前的数据库变更标记。 */
  localStamp: string
  shapes: TableShape[]
  baseline: SyncBaseline | null
  remote: { manifest: RemoteManifest, hash: string }
  localRecords: SyncRecord[]
  remoteRecords: SyncRecord[]
}

/**
 * @description 记录合并阶段输出的本地目标、远端目标和待处理冲突。
 */
export interface RecordMergePlan {
  localBefore: Map<string, SyncRecord>
  remoteCurrent: Map<string, SyncRecord>
  mergedLocal: Map<string, SyncRecord>
  desiredRemote: Map<string, SyncRecord>
  // 本机没有可推送变化的远端记录标识。
  preserveRemoteIds: Set<string>
  identities: Map<string, SyncRecord>
  nextBaseline: Map<string, SyncRecord>
  conflicts: SyncConflict[]
  downloadedRecords: number
}

/**
 * @description 附件合并阶段输出的文件选择及冲突。
 */
export interface FileSyncPlan {
  assets: FileAsset[]
  localFiles: Map<string, LocalFileState>
  choices: Map<string, FileChoice | null>
  conflicts: SyncConflict[]
}
