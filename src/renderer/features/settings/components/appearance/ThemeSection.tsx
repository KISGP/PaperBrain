/**
 * @description 设置页外观配色块：主题模式、配色方案与自定义方案编辑对话框。
 */

import { useApp } from '@renderer/app/hooks/useApp'
import { Button } from '@renderer/components/ui/Button'
import { ModalPresence } from '@renderer/components/ui/ModalShell'
import SectionCard from '@renderer/components/ui/SectionCard'
import Segmented from '@renderer/components/ui/Segmented'
import CustomSchemeDialog from '@renderer/features/settings/components/appearance/CustomSchemeDialog'
import ThemeSchemeSelect from '@renderer/features/settings/components/appearance/ThemeSchemeSelect'
import { GroupCaption, SettingRow } from '@renderer/features/settings/ui'
import { cn } from '@renderer/lib/cn'
import { logger } from '@renderer/lib/logger'
import { saveSetting } from '@renderer/lib/settings'
import { ThemeSection as skin } from '@renderer/themes/parts/settings'
import {
  broadcastUiStyle,
  broadcastUiTheme,
  broadcastUiThemeScheme,
  broadcastUiThemeTransition,
  normalizeTheme,
  THEME_OPTIONS,
  useThemeTransition,
  useUiStyle,
} from '@renderer/themes/runtime'
import { THEME_TRANSITION, UI_STYLE, type UiStyle } from '@shared/lib/settingsMeta'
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
import { nanoid } from 'nanoid'
import { useState } from 'react'
import toast from 'react-hot-toast'
import './ThemePreview.css'
import '@renderer/themes/classic/preview.css'
import '@renderer/themes/glass/preview.css'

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
  const style = useUiStyle()
  const [saving, setSaving] = useState(false)
  const chooseStyle = async (next: UiStyle) => {
    if (saving || next === style)
      return
    setSaving(true)
    try {
      if (await saveSetting({ uiStyle: next }))
        broadcastUiStyle(next)
    }
    catch (error) {
      logger().error('[ui-style-changed] 广播失败', String(error))
      toast.error('应用主题已保存，其他窗口未能同步')
    }
    finally {
      setSaving(false)
    }
  }
  const themeSetting = normalizeTheme(settings.theme)
  const themeTransition = useThemeTransition()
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
    void saveSetting({ theme: v })
    void broadcastUiTheme(v)
  }

  const saveThemeTransition = async (v: typeof THEME_TRANSITION.options[number]['value']) => {
    if (v === themeTransition)
      return
    if (await saveSetting({ themeTransition: v }))
      broadcastUiThemeTransition(v)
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
    void saveSetting({ themeScheme: v })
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
    void saveSetting(patch)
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
    void saveSetting(patch)
    if (active)
      void broadcastUiThemeScheme(DEFAULT_THEME_SCHEME, null)
    setSchemeEditor(null)
  }

  return (
    <>
      <GroupCaption>应用主题</GroupCaption>
      <SectionCard>
        <div className="style-options" role="group" aria-label="应用主题" aria-busy={saving}>
          {UI_STYLE.options.map(option => (
            <Button
              variant="ghost"
              className={cn('grid h-auto w-full min-w-0 grid-cols-1', skin.action)}
              type="button"
              key={option.value}
              disabled={saving}
              aria-pressed={style === option.value}
              onClick={() => void chooseStyle(option.value)}
            >
              <span className="style-preview" data-preview={option.value} aria-hidden="true">
                <span className="style-preview-rail">
                  <i />
                  <i />
                  <i />
                  <i />
                </span>
                <span className="style-preview-tools">
                  <i />
                  <i />
                  <i />
                </span>
                <span className="style-preview-list">
                  <i />
                  <i />
                  <i />
                </span>
              </span>
              <span className="style-label">{option.label}</span>
            </Button>
          ))}
        </div>
      </SectionCard>
      <GroupCaption>配色</GroupCaption>
      <SectionCard>
        <SettingRow
          label="明暗模式"
          control={(
            <Segmented
              label="明暗模式"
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
      <GroupCaption>主题切换</GroupCaption>
      <SectionCard>
        <SettingRow
          label="切换效果"
          control={(
            <Segmented
              label="切换效果"
              value={themeTransition}
              options={THEME_TRANSITION.options}
              onChange={value => void saveThemeTransition(value)}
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
