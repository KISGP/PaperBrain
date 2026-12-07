/**
 * @description storage 域命令：存储位置查询、目录选择、迁移前探测、迁移与取消（成功后主进程自行重启）。
 */

import { type Cmd } from '@main/app/backend'
import { migrateStorage, probeTarget, requestMigrationCancel, suggestedTarget } from '@main/domains/storage/service'
import { defaultDataDir } from '@main/infra/storageConfig'
import { dialog, shell } from 'electron'

export const commands: Record<string, Cmd> = {
  // 当前生效位置与默认位置（设置页展示与「恢复默认位置」入口）
  storage_get: (d) => {
    const defaultDir = defaultDataDir()
    return {
      dataDir: d.core.dataDir,
      defaultDir,
      isDefault: d.core.dataDir === defaultDir,
    }
  },
  // 在系统资源管理器中打开当前存储根
  storage_open: async (d) => {
    const err = await shell.openPath(d.core.dataDir)
    if (err)
      throw new Error(err)
    return null
  },
  // 目录选择对话框：选上级文件夹，返回其绝对路径与预设子文件夹的默认目标
  storage_pick_dir: async () => {
    const res = await dialog.showOpenDialog({
      title: '选择存放文件夹',
      properties: ['openDirectory'],
    })
    const parent = res.filePaths[0] ?? ''
    return {
      canceled: res.canceled,
      path: parent,
      suggested: parent
        ? suggestedTarget(parent)
        : '',
    }
  },
  // 迁移前探测：校验目标 + 统计源体积/文件数/剩余空间（确认弹窗展示）
  storage_probe: (d, a) =>
    probeTarget(d.core.dataDir, String(a.target ?? '')),
  // 执行迁移（成功即写配置，主进程延时自动 relaunch，不经渲染层命令）
  storage_migrate: (d, a) => migrateStorage(d, String(a.target ?? '')),
  storage_migrate_cancel: () => {
    requestMigrationCancel()
    return null
  },
}
