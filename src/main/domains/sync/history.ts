import { errorMessage } from '@main/domains/sync/engine/codec'
import { appendSyncHistory, readSyncHistory } from '@main/domains/sync/engine/state'
import { type Core } from '@main/infra/core'
import { type SyncHistoryEntry, type SyncHistoryItem, type SyncMode, type SyncRunResult } from '@shared/sync'
import log from 'electron-log/main'
import { type StoredSyncTarget } from './target'

const syncLog = log.scope('sync')

/**
 * @description 读取本机保存的最近 50 次同步历史。
 * @param core 本机数据库上下文。
 * @returns 按完成时间从新到旧排列的历史记录。
 */
export function getHistory(core: Core): SyncHistoryEntry[] {
  return readSyncHistory(core)
}

/**
 * @description 构造一轮同步的可展示历史摘要。
 * @param target 本轮自备存储目标。
 * @param mode 本轮同步方向。
 * @param runId 本轮同步标识。
 * @param startedAt 开始时间戳。
 * @param completedAt 结束时间戳。
 * @param result 成功返回的传输结果；失败时为空。
 * @param items 已完成的同步项目。
 * @param bytesUp 主进程观察到的发送字节数。
 * @param bytesDown 主进程观察到的接收字节数。
 * @param error 已移除凭据的失败原因。
 * @returns 不含连接凭据和文库内容的历史摘要。
 */
export function createSyncHistoryEntry(
  target: StoredSyncTarget,
  mode: SyncMode,
  runId: string,
  startedAt: number,
  completedAt: number,
  result: SyncRunResult | null,
  items: SyncHistoryItem[],
  bytesUp: number,
  bytesDown: number,
  error: string | null,
): SyncHistoryEntry {
  const count = (kind: SyncHistoryItem['kind'], action: SyncHistoryItem['action']) =>
    items.filter(item => item.kind === kind && item.action === action).length
  return {
    runId,
    targetKind: target.kind,
    targetLabel: syncTargetLabel(target),
    mode,
    startedAt,
    completedAt,
    status: result
      ? result.conflicts
        ? 'conflicts'
        : items.length
          ? 'completed'
          : 'no-changes'
      : 'failed',
    uploadedRecords: count('record', 'upload'),
    downloadedRecords: count('record', 'download'),
    uploadedFiles: count('file', 'upload'),
    downloadedFiles: count('file', 'download'),
    deletedRecords: count('record', 'upload-delete') + count('record', 'download-delete'),
    deletedFiles: count('file', 'upload-delete') + count('file', 'download-delete'),
    conflicts: count('conflict', 'conflict'),
    bytesUp: result?.bytesUp ?? bytesUp,
    bytesDown: result?.bytesDown ?? bytesDown,
    error,
    items: [...items],
  }
}

/**
 * @description 保存同步历史；记录写入失败时仅记录日志，不改变同步结果。
 * @param core 本机数据库上下文。
 * @param entry 本轮同步历史。
 */
export function saveSyncHistory(core: Core, entry: SyncHistoryEntry): void {
  try {
    appendSyncHistory(core, entry)
  }
  catch (error) {
    syncLog.error(`同步历史保存失败: ${errorMessage(error)}`)
  }
}

/**
 * @description 生成不含凭据的同步目标名称。
 * @param target 本机保存的自备存储目标。
 * @returns 可显示的服务地址或桶名称。
 */
function syncTargetLabel(target: StoredSyncTarget): string {
  if (target.kind === 'webdav') {
    try {
      const url = new URL(target.baseUrl)
      url.username = ''
      url.password = ''
      url.search = ''
      url.hash = ''
      return `${url.host}${url.pathname.replace(/\/$/u, '')}/${target.root}`
    }
    catch {
      return `WebDAV · ${target.root}`
    }
  }
  const prefix = target.prefix.replace(/\/$/u, '')
  return prefix
    ? `${target.bucket} · ${prefix}`
    : target.bucket
}
