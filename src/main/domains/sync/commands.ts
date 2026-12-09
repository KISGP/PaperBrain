import { type Cmd } from '@main/app/backend'
import { configureR2, configureS3, configureWebDav, getConfiguration, getHistory, rebuildRemote, resolveConflicts, setSyncEnabled, setSyncInterval, setSyncMode, sync } from '@main/domains/sync/service'
import {
  type R2ConnectionInput,
  type S3ConnectionInput,
  type SyncConflictResolution,
  type SyncMode,
  type WebDavConnectionInput,
} from '@shared/sync'

export const commands: Record<string, Cmd> = {
  sync_get_configuration: d => getConfiguration(d.core),
  sync_get_history: d => getHistory(d.core),
  sync_configure_webdav: (d, a) =>
    configureWebDav(d.core, a.connection as WebDavConnectionInput),
  sync_configure_s3: (d, a) =>
    configureS3(d.core, a.connection as S3ConnectionInput),
  sync_configure_r2: (d, a) =>
    configureR2(d.core, a.connection as R2ConnectionInput),
  sync_run: async (d) => {
    const r = await sync(d.core, d.emit)
    // 下载落库的记录/附件进本地全文索引：全库置脏（同步无论文粒度）
    if (r.downloadedRecords > 0 || r.downloadedFiles > 0)
      d.markLibraryDirty()
    return r
  },
  sync_set_enabled: (d, a) =>
    setSyncEnabled(d.core, a.enabled as boolean),
  sync_set_mode: (d, a) => setSyncMode(d.core, a.mode as SyncMode),
  sync_set_interval: (d, a) =>
    setSyncInterval(d.core, Number(a.intervalMinutes)),
  sync_resolve_conflicts: async (d, a) => {
    const r = await resolveConflicts(
      d.core,
      a.resolutions as SyncConflictResolution[],
      d.emit,
    )
    if (r.downloadedRecords > 0 || r.downloadedFiles > 0)
      d.markLibraryDirty()
    return r
  },
  sync_rebuild_remote: (d) => {
    // 覆盖升级远端只上传本机内容，无下载落库，不触发索引置脏
    return rebuildRemote(d.core, d.emit)
  },
}
