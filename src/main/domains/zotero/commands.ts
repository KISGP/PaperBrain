import { homedir } from 'node:os'
import { join } from 'node:path'
import { type Cmd } from '@main/app/backend'
import { importZoteroEntries } from '@main/app/workflows/zoteroImport'
import { saveSettings } from '@main/domains/settings'
import { readZoteroPage, scanZoteroDirectory } from '@main/domains/zotero/migration'
import { commands as translatorCommands } from '@main/domains/zotero/translatorServer/commands'
import { type ZoteroSelection } from '@shared/zotero'
import { existsSync, lstatSync } from 'fs-extra'

/**
 * @description Zotero 导入、Connector 与网页题录命令。
 */
export const commands: Record<string, Cmd> = {
  ...translatorCommands,
  zotero_default_directory: () => {
    const directory = join(homedir(), 'Zotero')
    const database = join(directory, 'zotero.sqlite')
    return {
      path: existsSync(database) && lstatSync(database).isFile()
        ? directory
        : '',
    }
  },
  zotero_pick_directory: async (d) => {
    const result = await d.dialog.showPickZoteroDir()
    return { canceled: result.canceled, path: result.filePaths[0] ?? '' }
  },
  zotero_scan_page: (d, a) => readZoteroPage(d.core, String(a.scanId ?? ''), Number(a.page)),
  zotero_scan: (d, a) => scanZoteroDirectory(d.core, String(a.directory ?? '')),
  zotero_import: (d, a) =>
    importZoteroEntries(
      d,
      String(a.scanId ?? ''),
      Array.isArray(a.selections)
        ? (a.selections as ZoteroSelection[])
        : [],
    ),
  connector_set_enabled: async (d, a) => {
    const enabled = a.enabled === true
    saveSettings(d.core, { zoteroConnectorEnabled: enabled })
    const status = await d.connector.setEnabled(enabled)
    return { enabled, ...status }
  },
}
