/**
 * @description 设置页分类面板：通用、外观、提取、检索、高级。
 * 每个面板返回一张组卡；写入统一走 lib/settings 的 saveSetting（patch 合并语义）+ config 查询失效。
 */

import type { DragEndEvent } from '@dnd-kit/core'
import type { GoogleFontAddResult } from '@renderer/features/settings/components/GoogleFontDialog'
import type { SidebarNavId } from '@renderer/lib/sidebarNav'
import type { SidebarSectionId } from '@renderer/lib/sidebarSections'
import type { OnnxGpuDevice, OnnxInferenceDevice } from '@shared/lib/inferenceDevice'
import type { CustomThemeScheme, RadixAccentId, RadixNeutralId, ThemeSchemeRef } from '@shared/lib/themeSchemes'
import type { ThemeSetting, UiMotionSetting } from '@shared/types'
import {
  closestCenter,
  DndContext,

  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useApp } from '@renderer/app/hooks/useApp'
import Welcome from '@renderer/app/Welcome'
import { Button } from '@renderer/components/ui/Button'
import EmptyHint from '@renderer/components/ui/EmptyHint'
import { ModalPresence } from '@renderer/components/ui/ModalShell'
import { NumberInput } from '@renderer/components/ui/NumberInput'
import SectionCard from '@renderer/components/ui/SectionCard'
import Segmented from '@renderer/components/ui/Segmented'
import Select from '@renderer/components/ui/Select'
import Switch from '@renderer/components/ui/Switch'
import CustomSchemeDialog from '@renderer/features/settings/components/CustomSchemeDialog'
import ExtractModelsSettings from '@renderer/features/settings/components/ExtractModelsSettings'
import FontPicker from '@renderer/features/settings/components/FontPicker'
import GoogleFontDialog from '@renderer/features/settings/components/GoogleFontDialog'
import SearchSourcesPanel from '@renderer/features/settings/components/SearchSources'
import StorageLocationCard from '@renderer/features/settings/components/StorageLocation'
import ThemeSchemeSelect from '@renderer/features/settings/components/ThemeSchemeSelect'
import { GroupCaption, SettingRow } from '@renderer/features/settings/ui'
import { useIpcEvents } from '@renderer/hooks/useIpcEvents'
import { cn } from '@renderer/lib/cn'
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
import { broadcastUiMotion, normalizeUiMotion } from '@renderer/lib/motion'
import { saveSetting } from '@renderer/lib/settings'
import {
  readHiddenNav,
  readSidebarNavOrder,
  SIDEBAR_NAV,

} from '@renderer/lib/sidebarNav'
import {
  readSidebarOrder,
  SIDEBAR_SECTIONS,

} from '@renderer/lib/sidebarSections'
import {
  broadcastUiTheme,
  broadcastUiThemeScheme,
  normalizeTheme,
  THEME_OPTIONS,
} from '@renderer/lib/theme'
import { useUiStore } from '@renderer/store/store'
import {
  normalizeOnnxGpuDeviceId,
  normalizeOnnxInferenceDevice,
  ONNX_INFERENCE_DEVICE_OPTIONS,

} from '@shared/lib/inferenceDevice'
import {
  clampRange,
  DETECT_CONCURRENCY,
  EXTRACT_CONCURRENCY as EXTRACT_CONCURRENCY_META,
  SEARCH_CACHE_TTL_DEF,
} from '@shared/lib/settingsMeta'
import {
  customSchemePair,
  customSchemeRef,

  DEFAULT_THEME_SCHEME,
  isCustomSchemeRef,
  normalizeCustomSchemes,
  normalizeThemeSchemeRef,

  schemePairOf,

} from '@shared/lib/themeSchemes'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Compass, FolderOpen, GripVertical, Trash2 } from 'lucide-react'
import { nanoid } from 'nanoid'
import { useEffect, useState } from 'react'
import toast from 'react-hot-toast'

/**
 * @description 界面动效档位。
 */
const UI_MOTION_OPTIONS = [
  { label: '跟随系统', value: 'system' },
  { label: '始终开启', value: 'full' },
  { label: '减少动效', value: 'reduce' },
] as const satisfies ReadonlyArray<{ label: string, value: UiMotionSetting }>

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
 * @description 列表布局档位：表格 / 卡片。
 */
const LIST_LAYOUT_OPTIONS = [
  { label: '表格', value: 'table' },
  { label: '卡片', value: 'card' },
] as const

/**
 * @description 数值区间转分段控件选项（档位来自 settingsMeta 单一事实源）。
 */
function rangeOptions(range: { min: number, max: number }) {
  return Array.from({ length: range.max - range.min + 1 }, (_, index) => {
    const value = range.min + index
    return {
      label: String(value),
      value,
    }
  })
}

const EXTRACT_CONCURRENCY_OPTIONS = rangeOptions(EXTRACT_CONCURRENCY_META)
const DETECT_CONCURRENCY_OPTIONS = rangeOptions(DETECT_CONCURRENCY)

/**
 * @description 任务记录行（extractTasks 返回的元素）。
 */
type ExtractTask = Awaited<
  ReturnType<typeof window.api.extractTasks>
>['tasks'][number]

/**
 * @description 任务记录：状态文案。
 */
const TASK_STATE_LABEL: Record<string, string> = {
  pending: '排队中',
  running: '运行中',
  done: '已完成',
  failed: '失败',
  cancelled: '已取消',
}

/**
 * @description 任务行时间戳（毫秒文本或日期文本）→ MM-DD HH:MM。
 */
function fmtTaskTime(v: string | null): string {
  if (!v)
    return ''
  const d = new Date(/^\d+$/.test(v)
    ? Number(v)
    : v)
  if (Number.isNaN(d.getTime()))
    return ''
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/**
 * @description 任务行结果摘要：图表数 / 摘要完成 / 错误首段。
 */
function taskResultText(t: ExtractTask): string {
  if (t.state === 'done') {
    return t.kind === 'figures'
      || t.kind === 'formulas'
      || t.kind === 'formulaAt'
      ? `${t.resultCount ?? 0} 项`
      : '已检出'
  }
  if (t.state === 'failed')
    return (t.lastError ?? '失败').slice(0, 16)
  return ''
}

/**
 * @description 抢占重跑损失的展示格式：不足 1 分钟按秒，否则按分秒。
 */
function formatWastedMs(ms: number): string {
  const s = Math.round(ms / 1000)
  if (s < 60)
    return `${s} 秒`
  return `${Math.floor(s / 60)} 分 ${s % 60} 秒`
}

/**
 * @description 通用分类：入库与附件删除行为、引导页入口。
 */
export function GeneralPanel() {
  const { settings } = useApp()
  const qc = useQueryClient()
  const autoPdf = !!settings.autoDownloadPdf
  const deleteWarn = settings.attachmentDeleteWarn !== false
  const [welcomeOpen, setWelcomeOpen] = useState(false)

  const save = async (patch: {
    autoDownloadPdf?: boolean
    attachmentDeleteWarn?: boolean
  }) => {
    await saveSetting(patch)
    void qc.invalidateQueries({
      queryKey: ['config'],
    })
  }

  return (
    <>
      <GroupCaption>入库与附件</GroupCaption>
      <SectionCard>
        <SettingRow
          label="自动下载论文 PDF"
          control={(
            <Switch
              checked={autoPdf}
              label="自动下载论文 PDF"
              onChange={() => void save({ autoDownloadPdf: !autoPdf })}
            />
          )}
        />
        <SettingRow
          label="删除附件前提醒"
          control={(
            <Switch
              checked={deleteWarn}
              label="删除附件前提醒"
              onChange={() => void save({ attachmentDeleteWarn: !deleteWarn })}
            />
          )}
        />
      </SectionCard>
      <GroupCaption>引导</GroupCaption>
      <SectionCard>
        <SettingRow
          label="打开引导"
          description="重新打开首次启动的引导页；可切换已有库或新建空库，换库不迁移数据，确认后自动重启生效。"
          control={(
            <Button
              variant="ghost"
              type="button"
              className="flex-none"
              onClick={() => setWelcomeOpen(true)}
            >
              <Compass />
              打开引导
            </Button>
          )}
        />
      </SectionCard>
      <ModalPresence>
        {welcomeOpen
          ? (
              <Welcome entry="settings" onStarted={() => setWelcomeOpen(false)} />
            )
          : null}
      </ModalPresence>
    </>
  )
}

/**
 * @description 侧边栏条目的一行（导航项或内容区块）：拖拽手柄 + 名称 + 「显示」开关。
 * @param id 条目配置。
 * @param id.id 条目 id（dnd-kit sortable id）。
 * @param id.label 条目显示名。
 * @param id.show 是否在侧边栏显示。
 * @param id.onToggle 切换显示状态。
 */
function SidebarSectionRow({
  id,
  label,
  show,
  onToggle,
}: {
  id: string
  label: string
  show: boolean
  onToggle: (v: boolean) => void
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id,
  })
  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
      }}
      className={cn(
        'flex items-center gap-2 rounded-lg border border-chipborder bg-panel px-3 py-2',
        isDragging && 'z-10 opacity-70 shadow-sm',
      )}
    >
      <span
        className="flex h-5 w-4 flex-none cursor-grab touch-none items-center justify-center text-faint active:cursor-grabbing"
        aria-label={`拖动排序 ${label}`}
        {...attributes}
        {...listeners}
      >
        <GripVertical size={14} />
      </span>
      <span className="min-w-0 flex-1 truncate text-base text-text">
        {label}
      </span>
      <Switch
        checked={show}
        label={`显示${label}`}
        onChange={() => onToggle(!show)}
      />
    </div>
  )
}

/**
 * @description 外观分类：界面字体、字号、主题与标注颜色。
 */
export function AppearancePanel() {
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
  const themeSetting = normalizeTheme(settings.theme)
  const uiMotion = normalizeUiMotion(settings.uiMotion)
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
  const listLayout: 'table' | 'card'
    = settings.listLayout === 'card'
      ? 'card'
      : 'table'
  const listMultiExpand = settings.listMultiExpand !== false
  const roundedPanels = settings.roundedPanels === true
  const sidebarOrder = readSidebarOrder(settings.sidebarOrder)
  const showGroups = settings.showGroups !== false
  const showTags = settings.showTags !== false
  const navOrder = readSidebarNavOrder(settings.sidebarNavOrder)
  const hiddenNav = readHiddenNav(settings.hiddenNav)
  const sidebarSensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 5 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  )

  // 侧边栏设置：顺序与两个独立显示开关都即时落库并刷新配置
  const saveSidebar = (patch: Record<string, unknown>) => {
    void saveSetting(patch).then(() =>
      void qc.invalidateQueries({
        queryKey: ['config'],
      }),
    )
  }

  const saveSidebarOrder = (patch: Record<string, unknown>) => {
    qc.setQueryData<Record<string, unknown>>(['config'], current => ({
      ...(current ?? {}),
      ...patch,
    }))
    saveSidebar(patch)
  }

  /** 拖拽结束：写入新区块顺序 */
  const handleSidebarDragEnd = (event: DragEndEvent): void => {
    const { active, over } = event
    if (!over || active.id === over.id)
      return
    const from = sidebarOrder.indexOf(String(active.id) as SidebarSectionId)
    const to = sidebarOrder.indexOf(String(over.id) as SidebarSectionId)
    if (from < 0 || to < 0)
      return
    saveSidebarOrder({
      sidebarOrder: arrayMove(sidebarOrder, from, to),
    })
  }

  /** 拖拽结束：写入新导航项顺序 */
  const handleNavDragEnd = (event: DragEndEvent): void => {
    const { active, over } = event
    if (!over || active.id === over.id)
      return
    const from = navOrder.indexOf(String(active.id) as SidebarNavId)
    const to = navOrder.indexOf(String(over.id) as SidebarNavId)
    if (from < 0 || to < 0)
      return
    saveSidebarOrder({
      sidebarNavOrder: arrayMove(navOrder, from, to),
    })
  }

  /** 切换导航项显隐：隐藏不能把最后一项也关掉 */
  const toggleNav = (id: SidebarNavId, show: boolean): void => {
    if (show) {
      saveSidebar({
        hiddenNav: hiddenNav.filter(x => x !== id),
      })
      return
    }
    const next = [
      ...hiddenNav.filter(x => x !== id),
      id,
    ]
    const remaining = navOrder.filter(n => !next.includes(n)).length
    if (remaining < 1) {
      toast('至少保留一个导航项')
      return
    }
    saveSidebar({ hiddenNav: next })
  }

  // 列表布局：即时落库并刷新配置
  const saveListLayout = (v: 'table' | 'card') => {
    if (v === listLayout)
      return
    void saveSetting({ listLayout: v }).then(() =>
      void qc.invalidateQueries({
        queryKey: ['config'],
      }),
    )
  }

  const saveListMultiExpand = (v: boolean) => {
    if (v === listMultiExpand)
      return
    void saveSetting({ listMultiExpand: v }).then((ok) => {
      if (!ok)
        return
      if (!v)
        useUiStore.getState().clearPaperRows()
      void qc.invalidateQueries({
        queryKey: ['config'],
      })
    })
  }

  // 圆角面板：即时落库并刷新配置
  const saveRoundedPanels = (v: boolean) => {
    if (v === roundedPanels)
      return
    void saveSetting({ roundedPanels: v }).then(() =>
      void qc.invalidateQueries({
        queryKey: ['config'],
      }),
    )
  }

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

  const saveUiMotion = (v: UiMotionSetting) => {
    if (v === uiMotion)
      return
    void saveSetting({ uiMotion: v }).then(() =>
      void qc.invalidateQueries({
        queryKey: ['config'],
      }),
    )
    broadcastUiMotion(v)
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
      <GroupCaption>界面</GroupCaption>
      <SectionCard>
        <SettingRow
          label="圆角面板"
          control={(
            <Switch
              checked={roundedPanels}
              label="圆角面板"
              onChange={() => saveRoundedPanels(!roundedPanels)}
            />
          )}
        />
        <SettingRow
          label="列表布局"
          control={(
            <Segmented
              label="列表布局"
              value={listLayout}
              options={LIST_LAYOUT_OPTIONS}
              onChange={saveListLayout}
            />
          )}
        />
        <SettingRow
          label="允许同时展开多篇附件列表"
          control={(
            <Switch
              checked={listMultiExpand}
              label="允许同时展开多篇附件列表"
              onChange={() => saveListMultiExpand(!listMultiExpand)}
            />
          )}
        />
      </SectionCard>
      <GroupCaption>动效</GroupCaption>
      <SectionCard>
        <SettingRow
          label="界面动效"
          control={(
            <Segmented
              label="界面动效"
              value={uiMotion}
              options={UI_MOTION_OPTIONS}
              onChange={saveUiMotion}
            />
          )}
        />
      </SectionCard>
      <GroupCaption>侧边栏</GroupCaption>
      <SectionCard>
        <div className="py-2">
          <div className="px-1 pb-1.5 text-sm font-medium text-muted">
            导航项
          </div>
          <DndContext
            sensors={sidebarSensors}
            collisionDetection={closestCenter}
            onDragEnd={handleNavDragEnd}
          >
            <SortableContext
              items={navOrder}
              strategy={verticalListSortingStrategy}
            >
              <div className="flex flex-col gap-2">
                {navOrder.map((id) => {
                  const show = !hiddenNav.includes(id)
                  return (
                    <SidebarSectionRow
                      key={id}
                      id={id}
                      label={SIDEBAR_NAV.find(n => n.id === id)?.label ?? id}
                      show={show}
                      onToggle={v => toggleNav(id, v)}
                    />
                  )
                })}
              </div>
            </SortableContext>
          </DndContext>

          <div className="px-1 pt-4 pb-1.5 text-sm font-medium text-muted">
            内容区块
          </div>
          <DndContext
            sensors={sidebarSensors}
            collisionDetection={closestCenter}
            onDragEnd={handleSidebarDragEnd}
          >
            <SortableContext
              items={sidebarOrder}
              strategy={verticalListSortingStrategy}
            >
              <div className="flex flex-col gap-2">
                {sidebarOrder.map((id) => {
                  const meta = SIDEBAR_SECTIONS.find(s => s.id === id)
                  const show = id === 'groups'
                    ? showGroups
                    : showTags
                  return (
                    <SidebarSectionRow
                      key={id}
                      id={id}
                      label={meta?.label ?? id}
                      show={show}
                      onToggle={v =>
                        saveSidebar(
                          id === 'groups'
                            ? { showGroups: v }
                            : { showTags: v },
                        )}
                    />
                  )
                })}
              </div>
            </SortableContext>
          </DndContext>
        </div>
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

/**
 * @description 任务记录表：固定列宽，表头随内容滚动吸顶。
 */
function ExtractRecordsTable({
  tasks,
  pending,
  failed,
}: {
  tasks: ExtractTask[]
  pending: boolean
  failed: boolean
}) {
  if (failed) {
    return <EmptyHint text="任务记录读取失败" />
  }
  if (pending) {
    return <EmptyHint text="正在读取…" />
  }
  if (tasks.length === 0) {
    return <EmptyHint text="暂无任务记录" />
  }
  return (
    <div className="max-h-80 overflow-auto rounded-md border border-panel-border bg-panel">
      <table className="w-full table-fixed border-collapse">
        <thead>
          <tr className="text-xs text-faint">
            <th className="sticky top-0 z-1 w-18 border-b border-hairline bg-panel px-3 py-1.5 text-left font-normal">
              状态
            </th>
            <th className="sticky top-0 z-1 w-13 border-b border-hairline bg-panel px-3 py-1.5 text-left font-normal">
              类型
            </th>
            <th className="sticky top-0 z-1 border-b border-hairline bg-panel px-3 py-1.5 text-left font-normal">
              论文
            </th>
            <th className="sticky top-0 z-1 w-24 border-b border-hairline bg-panel px-3 py-1.5 text-right font-normal">
              结果
            </th>
            <th className="sticky top-0 z-1 w-24 border-b border-hairline bg-panel px-3 py-1.5 text-right font-normal">
              时间
            </th>
          </tr>
        </thead>
        <tbody>
          {tasks.map(t => (
            <tr key={t.id} className="border-t border-hairline text-sm">
              <td className="px-3 py-1.5 text-muted">
                {TASK_STATE_LABEL[t.state] ?? t.state}
              </td>
              <td className="px-3 py-1.5 text-muted">
                {t.kind === 'figures'
                  ? '图表'
                  : t.kind === 'formulas' || t.kind === 'formulaAt'
                    ? '公式'
                    : t.kind === 'translateDetect'
                      ? '翻译检测'
                      : '摘要'}
              </td>
              <td className="px-3 py-1.5">
                <span
                  className="block truncate text-text"
                  title={t.title ?? t.pdfPath}
                >
                  {t.title || t.pdfPath.split(/[\\/]/).pop() || t.pdfPath}
                </span>
              </td>
              <td className="px-3 py-1.5 text-right text-muted">
                {taskResultText(t)}
              </td>
              <td className="px-3 py-1.5 text-right text-faint tabular-nums">
                {fmtTaskTime(t.finishedAt ?? t.createdAt)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/**
 * @description 提取分类：并行进程数、本次运行统计与任务记录。
 */
export function ExtractPanel() {
  const { settings } = useApp()
  const qc = useQueryClient()
  // 抢占统计（会话累计）：挂载时查询，之后随 extract-stats 事件实时刷新
  const statsQuery = useQuery({
    queryKey: ['extract-stats'],
    queryFn: () => window.api.extractStats(),
  })
  useIpcEvents(() => [
    window.api.on('extract-stats', () => {
      void qc.invalidateQueries({
        queryKey: ['extract-stats'],
      })
    }),
    ...[
      'figures-progress',
      'figures-extracted',
      'figures-failed',
      'figures-idle',
      'formulas-progress',
      'formulas-extracted',
      'formulas-failed',
      'formulas-idle',
    ].map(ev =>
      window.api.on(ev, () =>
        void qc.invalidateQueries({
          queryKey: ['extract-tasks'],
        })),
    ),
  ])
  const stats = statsQuery.data ?? { count: 0, wastedMs: 0 }
  // 任务记录（最近任务行）：挂载查询 + 提取事件到达时失效刷新
  const tasksQuery = useQuery({
    queryKey: ['extract-tasks'],
    queryFn: () => window.api.extractTasks(),
  })
  const tasks = tasksQuery.data?.tasks ?? []
  /* 钳制与默认值取自 shared 设置元数据（主进程同源），禁改字面量 */
  const concurrency = clampRange(
    settings.extractConcurrency,
    EXTRACT_CONCURRENCY_META,
  )
  const detectConcurrency = clampRange(
    settings.detectConcurrency,
    DETECT_CONCURRENCY,
  )
  const inferenceDevice = normalizeOnnxInferenceDevice(settings.onnxInferenceDevice)
  const gpuDeviceId = normalizeOnnxGpuDeviceId(settings.onnxGpuDeviceId)
  const gpuDevices = Array.isArray(settings.onnxGpuDevices)
    ? (settings.onnxGpuDevices as OnnxGpuDevice[])
    : []
  const gpuDeviceOptions = gpuDevices.map(device => ({
    value: String(device.deviceId),
    label: `${device.deviceId} · ${device.name}`,
  }))

  const saveConcurrency = (n: number) => {
    if (n === concurrency)
      return
    void saveSetting({ extractConcurrency: n }).then(() =>
      void qc.invalidateQueries({
        queryKey: ['config'],
      }),
    )
  }
  const saveDetectConcurrency = (n: number) => {
    if (n === detectConcurrency)
      return
    void saveSetting({ detectConcurrency: n }).then(() =>
      void qc.invalidateQueries({
        queryKey: ['config'],
      }),
    )
  }
  const saveInferenceDevice = (device: OnnxInferenceDevice) => {
    if (device === inferenceDevice)
      return
    void saveSetting({ onnxInferenceDevice: device, onnxGpuDeviceId: gpuDeviceId }).then(() =>
      void qc.invalidateQueries({
        queryKey: ['config'],
      }),
    )
  }
  const saveGpuDevice = (value: string) => {
    const deviceId = normalizeOnnxGpuDeviceId(Number(value))
    if (deviceId === gpuDeviceId)
      return
    void saveSetting({ onnxGpuDeviceId: deviceId }).then(() =>
      void qc.invalidateQueries({
        queryKey: ['config'],
      }),
    )
  }

  const autoFigures = settings.autoExtractFigures !== false
  const autoRefs = settings.autoExtractReferences !== false
  const saveAuto = (patch: {
    autoExtractFigures?: boolean
    autoExtractReferences?: boolean
  }) => {
    void saveSetting(patch).then(() =>
      void qc.invalidateQueries({
        queryKey: ['config'],
      }),
    )
  }

  return (
    <>
      <ExtractModelsSettings />
      {gpuDevices.length > 0 && (
        <>
          <GroupCaption>模型推理</GroupCaption>
          <SectionCard>
            <SettingRow
              label="推理设备"
              description="控制版面检测与公式识别使用 CPU 或本机 GPU；GPU 不可用时会回退到 CPU。"
              control={(
                <Segmented
                  label="推理设备"
                  value={inferenceDevice}
                  options={ONNX_INFERENCE_DEVICE_OPTIONS}
                  onChange={saveInferenceDevice}
                />
              )}
            />
            {inferenceDevice === 'gpu' && (
              <SettingRow
                label="GPU 设备"
                description="选择 DirectML 使用的显卡；编号按系统适配器顺序对应。"
                control={(
                  <Select
                    ariaLabel="GPU 设备"
                    value={String(gpuDeviceId)}
                    options={gpuDeviceOptions}
                    onChange={saveGpuDevice}
                  />
                )}
              />
            )}
          </SectionCard>
        </>
      )}
      <GroupCaption>并行任务</GroupCaption>
      <SectionCard>
        <SettingRow
          label="并行检测进程数"
          description="版面检测同时处理的页数。检测结果按页缓存，各提取功能共用。"
          control={(
            <Segmented
              label="并行检测进程数"
              value={detectConcurrency}
              options={DETECT_CONCURRENCY_OPTIONS}
              onChange={saveDetectConcurrency}
            />
          )}
        />
        <SettingRow
          label="并行提取进程数"
          description="图表/公式等区域提取同时处理的任务数量。"
          note={(
            <>
              本次运行：抢占
              {' '}
              {stats.count}
              {' '}
              次 · 重跑损失
              {' '}
              {formatWastedMs(stats.wastedMs)}
            </>
          )}
          control={(
            <Segmented
              label="并行提取进程数"
              value={concurrency}
              options={EXTRACT_CONCURRENCY_OPTIONS}
              onChange={saveConcurrency}
            />
          )}
        />
      </SectionCard>
      <GroupCaption>自动提取</GroupCaption>
      <SectionCard>
        <SettingRow
          label="启动后自动提取缺失图表"
          control={(
            <Switch
              checked={autoFigures}
              label="启动后自动提取缺失图表"
              onChange={() => saveAuto({ autoExtractFigures: !autoFigures })}
            />
          )}
        />
        <SettingRow
          label="启动后自动提取缺失参考文献"
          control={(
            <Switch
              checked={autoRefs}
              label="启动后自动提取缺失参考文献"
              onChange={() => saveAuto({ autoExtractReferences: !autoRefs })}
            />
          )}
        />
      </SectionCard>
      <GroupCaption>任务记录</GroupCaption>
      <SectionCard>
        <div className="py-3">
          <div className="mb-2 flex items-center justify-end text-sm text-muted">
            最近
            {' '}
            {tasks.length}
            {' '}
            条
          </div>
          <ExtractRecordsTable
            tasks={tasks}
            pending={tasksQuery.isPending}
            failed={tasksQuery.isError}
          />
        </div>
      </SectionCard>
    </>
  )
}

/**
 * @description 检索分类：搜索缓存与搜索源启用清单（API Key 内嵌各源详情）。
 */
export function SearchPanel() {
  const { settings } = useApp()
  const qc = useQueryClient()
  // 搜索缓存 TTL（分钟，0=不缓存；非法/缺省回落 5）
  const configuredCacheTtl = String(
    Number.isFinite(Number(settings.searchCacheTtl))
      ? Number(settings.searchCacheTtl)
      : SEARCH_CACHE_TTL_DEF,
  )
  const [cacheTtlState, setCacheTtlState] = useState(() => ({
    configured: configuredCacheTtl,
    draft: configuredCacheTtl,
  }))
  if (cacheTtlState.configured !== configuredCacheTtl) {
    setCacheTtlState({
      configured: configuredCacheTtl,
      draft: configuredCacheTtl,
    })
  }
  const cacheTtl = cacheTtlState.draft
  // 缓存条数（清理按钮点击后刷新；加载失败显示 0）
  const [cacheCount, setCacheCount] = useState<number | null>(null)

  const refreshCacheCount = () => {
    window.api
      .searchCacheCount()
      .then(setCacheCount)
      .catch(() => setCacheCount(null))
  }
  useEffect(refreshCacheCount, [])

  const saveCacheTtl = async (v: string) => {
    const n = Math.max(0, Math.round(Number(v) || 0))
    const cur = Number(settings.searchCacheTtl)
    if (n === (Number.isFinite(cur)
      ? cur
      : SEARCH_CACHE_TTL_DEF)) {
      return
    }
    await saveSetting({ searchCacheTtl: n })
    void qc.invalidateQueries({
      queryKey: ['config'],
    })
  }

  const clearCache = async () => {
    try {
      await window.api.searchCacheClear()
    }
    catch (e) {
      logger().error(
        '[search] 清空搜索缓存失败',
        e instanceof Error
          ? e.stack
          : String(e),
      )
      toast.error(`清空搜索缓存失败：${String((e as Error)?.message ?? e)}`)
      return
    }
    refreshCacheCount()
    toast.success('搜索缓存已清空')
  }

  return (
    <>
      <GroupCaption>缓存</GroupCaption>
      <SectionCard>
        <SettingRow
          label="搜索缓存"
          description="同一检索在该时长（分钟）内命中缓存直接复用上次结果（搜索页、翻页与 agent 检索共用），应用启动时自动清理过期条目；0 表示不缓存。"
          control={(
            <NumberInput
              fieldClassName="text-right"
              min={0}
              placeholder="5"
              value={cacheTtl}
              onChange={e => setCacheTtlState(current => ({
                ...current,
                draft: e.target.value,
              }))}
              onBlur={e => void saveCacheTtl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter')
                  (e.target as HTMLInputElement).blur()
              }}
              aria-label="搜索缓存时长（分钟）"
            />
          )}
        />
        <SettingRow
          label="清空搜索缓存"
          description={`已缓存的检索结果页数（当前 ${cacheCount ?? 0} 页）。`}
          control={(
            <Button
              variant="ghost"
              type="button"
              onClick={() => void clearCache()}
            >
              <Trash2 />
              清空缓存
            </Button>
          )}
        />
      </SectionCard>
      <GroupCaption>搜索源</GroupCaption>
      <SearchSourcesPanel />
    </>
  )
}

/**
 * @description 高级分类：存储位置与运行日志入口。
 */
export function AdvancedPanel() {
  return (
    <>
      <StorageLocationCard />
      <div className="h-4" />
      <SectionCard>
        <SettingRow
          label="日志"
          control={(
            <Button
              variant="ghost"
              type="button"
              className="flex-none"
              onClick={() => {
                void window.api
                  .openLogs()
                  .catch(e =>
                    logger().error(
                      '[settings] open logs failed',
                      e instanceof Error
                        ? e.stack
                        : String(e),
                    ),
                  )
              }}
            >
              <FolderOpen strokeWidth={1.75} />
              打开日志文件夹
            </Button>
          )}
        />
      </SectionCard>
    </>
  )
}
