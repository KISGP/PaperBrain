/**
 * @description fonts 域命令：预置/自定义字体资产（设置页管理，fonts_read 供 @font-face 字节注册）。
 */

import type { Cmd } from '@main/app/backend'
import { fontsDelete, fontsImport, fontsList, fontsRead } from '@main/domains/fonts/service'

export const commands: Record<string, Cmd> = {
  fonts_list: d => fontsList(d.core),
  fonts_add: async (d) => {
    const r = await d.dialog.showFontPicker()
    if (r.canceled || !r.filePaths.length)
      return { ok: true, cancelled: true, fonts: [] }
    return fontsImport(d.core, r.filePaths)
  },
  fonts_import: (d, a) => fontsImport(d.core, (a.srcPaths ?? []) as string[]),
  fonts_delete: (d, a) => fontsDelete(d.core, String(a.id)),
  fonts_read: (d, a) => fontsRead(d.core, String(a.id)),
}
