import type {
  R2ConnectionInput,
  S3ConnectionInput,
  SyncConflictResolution,
  SyncMode,
  WebDavConnectionInput,
} from '@shared/sync'
import type { Cmd } from '../../app/backend'
import * as syncService from './service'

export const commands: Record<string, Cmd> = {
  sync_get_configuration: d => syncService.getConfiguration(d.core),
  sync_get_history: d => syncService.getHistory(d.core),
  sync_configure_webdav: (d, a) =>
    syncService.configureWebDav(d.core, a.connection as WebDavConnectionInput),
  sync_configure_s3: (d, a) =>
    syncService.configureS3(d.core, a.connection as S3ConnectionInput),
  sync_configure_r2: (d, a) =>
    syncService.configureR2(d.core, a.connection as R2ConnectionInput),
  sync_run: async (d) => {
    const r = await syncService.sync(d.core, d.emit)
    // 下载落库的记录/附件进本地全文索引：全库置脏（同步无论文粒度）
    if (r.downloadedRecords > 0 || r.downloadedFiles > 0)
      d.markLibraryDirty()
    return r
  },
  sync_set_enabled: (d, a) =>
    syncService.setSyncEnabled(d.core, a.enabled as boolean),
  sync_set_mode: (d, a) => syncService.setSyncMode(d.core, a.mode as SyncMode),
  sync_set_interval: (d, a) =>
    syncService.setSyncInterval(d.core, Number(a.intervalMinutes)),
  sync_resolve_conflicts: async (d, a) => {
    const r = await syncService.resolveConflicts(
      d.core,
      a.resolutions as SyncConflictResolution[],
      d.emit,
    )
    if (r.downloadedRecords > 0 || r.downloadedFiles > 0)
      d.markLibraryDirty()
    return r
  },
}
