/**
 * @description updater 域命令：更新状态查询、手动检查与静默安装。
 */

import type { Cmd } from '@main/app/backend'
import { checkForUpdates, getUpdaterStatus, installUpdate } from '@main/domains/updater/service'

export const commands: Record<string, Cmd> = {
  updater_status: () => getUpdaterStatus(),
  updater_check: () => checkForUpdates(),
  updater_install: () => {
    installUpdate()
    return { ok: true }
  },
}
