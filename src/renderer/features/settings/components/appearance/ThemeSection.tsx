/**
 * @description 设置页外观配色块：主题模式、配色方案与自定义方案编辑对话框。
 */

import { useApp } from '@renderer/app/hooks/useApp'
import { ModalPresence } from '@renderer/components/ui/ModalShell'
import SectionCard from '@renderer/components/ui/SectionCard'
import Segmented from '@renderer/components/ui/Segmented'
import CustomSchemeDialog from '@renderer/features/settings/components/appearance/CustomSchemeDialog'
import ThemeSchemeSelect from '@renderer/features/settings/components/appearance/ThemeSchemeSelect'
import { GroupCaption, SettingRow } from '@renderer/features/settings/ui'
import { saveSetting } from '@renderer/lib/settings'
import {
  broadcastUiTheme,
  broadcastUiThemeScheme,
  normalizeTheme,
  THEME_OPTIONS,
} from '@renderer/lib/theme'
import {
  customSchemePair,
  customSchemeRef,
  type CustomThemeScheme,
  DEFAULT_THEME_SCHEME,
  isCustomSchemeRef,
  normalizeCustomSchemes,
  normalizeThemeSchemeRef,
  type RadixAccentId,
  type RadixNeutralId,
  schemePairOf,
  type ThemeSchemeRef,
} from '@shared/lib/themeSchemes'
import { type ThemeSetting } from '@shared/types'
import { useQueryClient } from '@tanstack/react-query'
import { nanoid } from 'nanoid'
import { useState } from 'react'

/**
 * @description 新建自定义方案的默认名称：按现有数量取下一个未被占用的「自定义 N」。
 */
function nextCustomSchemeName(customs: readonly CustomThemeScheme[]): string {
  const names = new Set(customs.map(scheme => scheme.name))
  let index = customs.length + 1
  while (names.has(`自定义 ${index}`)) index += 1
  return `自定义 ${index}`
}

/**
 * @description 外观配色块：主题模式与配色方案，含自定义方案的新建/编辑/删除。
 */
export default function ThemeSection() {
  const { settings } = useApp()
  const qc = useQueryClient()
  const themeSetting = normalizeTheme(settings.theme)
  const customSchemes = normalizeCustomSchemes(settings.themeSchemeCustom)
  const schemeRef = normalizeThemeSchemeRef(settings.themeScheme)
  const themeScheme
    = isCustomSchemeRef(schemeRef)
      && !customSchemes.some(scheme => customSchemeRef(scheme.id) === schemeRef)
      ? DEFAULT_THEME_SCHEME
      : schemeRef
  const [schemeEditor, setSchemeEditor] = useState<{
    scheme: CustomThemeScheme | null
  } | null>(null)

  // 主题即时生效：本窗先应用并广播，库写入与配置刷新随后跟上
  const saveTheme = (v: ThemeSetting) => {
    if (v === themeSetting)
      return
    void saveSetting({ theme: v }).then(() =>
      void qc.invalidateQueries({
        queryKey: ['config'],
      }),
    )
    void broadcastUiTheme(v)
  }

  // 配色方案即时生效：本窗先应用并广播，库写入与配置刷新随后跟上
  const saveThemeScheme = (v: ThemeSchemeRef) => {
    if (v === themeScheme)
      return
    const pair = isCustomSchemeRef(v)
      ? schemePairOf(v, customSchemes)
      : null
    if (isCustomSchemeRef(v) && !pair)
      return
    void saveSetting({ themeScheme: v }).then(() =>
      void qc.invalidateQueries({
        queryKey: ['config'],
      }),
    )
    void broadcastUiThemeScheme(v, pair)
  }

  // 新建自定义方案后立即启用；编辑当前方案时广播新配对
  const saveCustomScheme = (draft: {
    id?: string
    name: string
    neutral: RadixNeutralId
    accent: RadixAccentId
  }) => {
    const id = draft.id ?? nanoid()
    const scheme: CustomThemeScheme = {
      id,
      name: draft.name,
      neutral: draft.neutral,
      accent: draft.accent,
    }
    const next = draft.id
      ? customSchemes.map(item => (item.id === draft.id
          ? scheme
          : item))
      : [...customSchemes, scheme]
    const ref = customSchemeRef(id)
    const patch: Record<string, unknown> = { themeSchemeCustom: next }
    if (!draft.id)
      patch.themeScheme = ref
    void saveSetting(patch).then(() =>
      void qc.invalidateQueries({
        queryKey: ['config'],
      }),
    )
    if (!draft.id || ref === themeScheme) {
      void broadcastUiThemeScheme(ref, customSchemePair(scheme))
    }
    setSchemeEditor(null)
  }

  // 删除自定义方案：若正在使用则回退默认方案
  const deleteCustomScheme = (id: string) => {
    const ref = customSchemeRef(id)
    const active = ref === themeScheme
    const patch: Record<string, unknown> = {
      themeSchemeCustom: customSchemes.filter(item => item.id !== id),
    }
    if (active)
      patch.themeScheme = DEFAULT_THEME_SCHEME
    void saveSetting(patch).then(() =>
      void qc.invalidateQueries({
        queryKey: ['config'],
      }),
    )
    if (active)
      void broadcastUiThemeScheme(DEFAULT_THEME_SCHEME, null)
    setSchemeEditor(null)
  }

  return (
    <>
      <GroupCaption>配色</GroupCaption>
      <SectionCard>
        <SettingRow
          label="主题"
          control={(
            <Segmented
              label="主题"
              value={themeSetting}
              options={THEME_OPTIONS}
              onChange={saveTheme}
            />
          )}
        />
        <SettingRow
          label="配色方案"
          control={(
            <ThemeSchemeSelect
              value={themeScheme}
              customs={customSchemes}
              onChange={saveThemeScheme}
              onCreate={() => setSchemeEditor({ scheme: null })}
              onEdit={scheme => setSchemeEditor({ scheme })}
            />
          )}
        />
      </SectionCard>
      <ModalPresence>
        {schemeEditor
          ? (
              <CustomSchemeDialog
                key={schemeEditor.scheme?.id ?? 'new'}
                initial={schemeEditor.scheme}
                defaultName={nextCustomSchemeName(customSchemes)}
                onCancel={() => setSchemeEditor(null)}
                onSave={saveCustomScheme}
                onDelete={deleteCustomScheme}
              />
            )
          : null}
      </ModalPresence>
    </>
  )
}
