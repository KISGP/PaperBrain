// fonts 域命令：预置/自定义字体资产（设置页管理，fonts_read 供 @font-face 字节注册）。
import type { Cmd } from '../../app/backend'
import * as fonts from './service'

export const commands: Record<string, Cmd> = {
  fonts_list: d => fonts.fontsList(d.core),
  fonts_add: async (d) => {
    const r = await d.dialog.showFontPicker()
    if (r.canceled || !r.filePaths.length)
      return { ok: true, cancelled: true, fonts: [] }
    return fonts.fontsImport(d.core, r.filePaths)
  },
  fonts_import: (d, a) => fonts.fontsImport(d.core, (a.srcPaths ?? []) as string[]),
  fonts_delete: (d, a) => fonts.fontsDelete(d.core, String(a.id)),
  fonts_read: (d, a) => fonts.fontsRead(d.core, String(a.id)),
}
