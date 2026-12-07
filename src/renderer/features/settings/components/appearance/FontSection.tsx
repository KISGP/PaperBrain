/**
 * @description 设置页外观字体块：界面字体（本地/在线字体管理）与界面字号。
 */

import { useApp } from '@renderer/app/hooks/useApp'
import { ModalPresence } from '@renderer/components/ui/ModalShell'
import SectionCard from '@renderer/components/ui/SectionCard'
import Segmented from '@renderer/components/ui/Segmented'
import FontPicker from '@renderer/features/settings/components/appearance/FontPicker'
import GoogleFontDialog, { type GoogleFontAddResult } from '@renderer/features/settings/components/appearance/GoogleFontDialog'
import { GroupCaption, SettingRow } from '@renderer/features/settings/ui'
import {
  broadcastUiFont,
  broadcastUiFontSize,
  ensureOnlineFontCss,
  normalizeUiFontSize,
  PRESET_FONTS,
  removeOnlineFontCss,
  UI_FONT_SIZES,
} from '@renderer/lib/fonts'
import { logger } from '@renderer/lib/logger'
import { saveSetting } from '@renderer/lib/settings'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

/**
 * @description 外观字体块：界面字体选择（预置/本地/在线）与界面字号。
 */
export default function FontSection() {
  const { settings } = useApp()
  const qc = useQueryClient()
  // 自定义字体列表（fonts 列表与缓存失效共用该 key）
  const fontsQuery = useQuery({
    queryKey: ['fonts'],
    queryFn: () => window.api.fonts_list(),
  })
  const fonts = fontsQuery.data?.fonts ?? []
  // 预置字体 = 常量清单（Google Fonts 分片直链，启动时 lib/fonts.ts 注入 CSS）
  const presets = PRESET_FONTS
  // 在线字体清单（settings.onlineFonts，css2 直链家族名）
  const onlineFamilies = Array.isArray(settings.onlineFonts)
    ? settings.onlineFonts.map(String)
    : []
  const [onlineDialog, setOnlineDialog] = useState(false)
  // 选中字体 = 存设置 + 跨窗广播（onPick 与导入后自动应用共用）
  const pickFont = (id: string) => {
    void saveSetting({ uiFont: id }).then(() =>
      void qc.invalidateQueries({
        queryKey: ['config'],
      }),
    )
    void broadcastUiFont(id)
  }
  // 在线字体校验落库：css2 验证通过写入 settings 并立即应用
  const addOnlineFont = async (family: string): Promise<GoogleFontAddResult> => {
    const name = family.trim()
    if (!name || onlineFamilies.includes(name))
      return 'duplicate'
    const result = await ensureOnlineFontCss(name)
    if (result !== 'ok')
      return result
    await saveSetting({
      onlineFonts: [...onlineFamilies, name],
    }).then(() =>
      void qc.invalidateQueries({
        queryKey: ['config'],
      }),
    )
    pickFont(`online:${name}`)
    return 'ok'
  }
  const uiFontSize = normalizeUiFontSize(settings.uiFontSize)

  // 根字号即时生效：本窗先应用并广播，库写入与配置刷新随后跟上
  const saveUiFontSize = (size: number) => {
    if (size === uiFontSize)
      return
    void saveSetting({ uiFontSize: size }).then(() =>
      void qc.invalidateQueries({
        queryKey: ['config'],
      }),
    )
    broadcastUiFontSize(size)
  }

  return (
    <>
      <GroupCaption>字体</GroupCaption>
      <SectionCard>
        <SettingRow
          label="界面字体"
          control={(
            <div className="min-w-0 flex-1">
              <FontPicker
                value={String(settings.uiFont ?? '')}
                options={[
                  ...presets.map(p => ({
                    id: `preset:${p.id}`,
                    kind: 'preset' as const,
                    family: p.name,
                    previewFamily: p.css,
                    deletable: false,
                  })),
                  ...fonts.map(f => ({
                    id: f.id,
                    kind: 'custom' as const,
                    family: String(f.family ?? f.id),
                    previewFamily: `pb-custom-${f.id}`,
                    deletable: true,
                  })),
                  ...onlineFamilies.map(f => ({
                    id: `online:${f}`,
                    kind: 'online' as const,
                    family: f,
                    previewFamily: f,
                    deletable: true,
                  })),
                ]}
                onPick={pickFont}
                onAddLocal={() => {
                  void window.api.fonts_add().then((r) => {
                    void qc.invalidateQueries({
                      queryKey: ['fonts'],
                    })
                    // 导入即应用：取最后导入的字体（对齐配色方案「新建后立即启用」模式）
                    const last = (r?.fonts ?? []).at(-1)?.id
                    if (last)
                      pickFont(last)
                  }).catch(e =>
                    logger().error(
                      '[fonts] add failed',
                      e instanceof Error
                        ? e.stack
                        : String(e),
                    ),
                  )
                }}
                onAddOnline={() => setOnlineDialog(true)}
                onDelete={(id) => {
                  if (id.startsWith('online:')) {
                    const family = id.slice('online:'.length)
                    removeOnlineFontCss(family)
                    void saveSetting({
                      onlineFonts: onlineFamilies.filter(f => f !== family),
                    }).then(() =>
                      void qc.invalidateQueries({
                        queryKey: ['config'],
                      }),
                    )
                    if (String(settings.uiFont ?? '') === id)
                      pickFont('')
                    return
                  }
                  void window.api.fonts_delete(id).then((r) => {
                    void qc.invalidateQueries({
                      queryKey: ['fonts'],
                    })
                    if (r?.resetToSystem) {
                      void saveSetting({ uiFont: '' }).then(() =>
                        void qc.invalidateQueries({
                          queryKey: ['config'],
                        }),
                      )
                      void broadcastUiFont('')
                    }
                  })
                }}
              />
            </div>
          )}
        />
        <SettingRow
          label="界面字号"
          control={(
            <Segmented
              label="界面字号"
              value={uiFontSize}
              options={UI_FONT_SIZES}
              onChange={saveUiFontSize}
            />
          )}
        />
      </SectionCard>
      <ModalPresence>
        {onlineDialog
          ? (
              <GoogleFontDialog
                onAdd={addOnlineFont}
                onClose={() => setOnlineDialog(false)}
              />
            )
          : null}
      </ModalPresence>
    </>
  )
}
