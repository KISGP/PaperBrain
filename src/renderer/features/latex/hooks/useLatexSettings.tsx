import { Button } from '@renderer/components/ui/Button'
import { Input } from '@renderer/components/ui/Input'
import ModalShell, { ModalPresence } from '@renderer/components/ui/ModalShell'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import Segmented from '@renderer/components/ui/Segmented'
import Switch from '@renderer/components/ui/Switch'
import { EDITOR_ZOOM, flushEditorZoom, useLatexEditorZoom } from '@renderer/features/latex/components/LatexEditor'
import { saveOverleafAutoSyncSetting, useOverleafAutoSyncSetting } from '@renderer/features/latex/store/overleafAutoSync'
import { cn } from '@renderer/lib/cn'
import { logger } from '@renderer/lib/logger'
import { saveSetting } from '@renderer/lib/settings'
import { OVERLAY_Z } from '@renderer/styles/overlayZ'
import { LATEX_OVERLEAF_AUTO_SYNC_MINUTES } from '@shared/lib/settingsMeta'
import { type LatexWorkspaceEntry } from '@shared/types'
import {
  ChevronDown,
  FilePenLine,
  Minus,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'

// 主编译入口设置默认值，与 main 侧 getSettings 的合并默认保持一致。
export const DEFAULT_MAIN_ENTRY_FILE = 'main.tex'
const SETTINGS_SECTIONS = [
  { label: '编辑器', icon: FilePenLine },
  { label: '编译', icon: Play },
  { label: 'Overleaf 同步', icon: RefreshCw },
] as const

const EDITOR_SWITCHES = [
  { key: 'latexFolding', label: '启用代码折叠' },
  { key: 'latexLineNumbers', label: '显示行号' },
  { key: 'latexWordWrap', label: '自动换行' },
  { key: 'latexHideTabsOnScroll', label: '滚动时自动隐藏文件标签' },
  { key: 'latexCursorAnimation', label: '光标动画' },
  { key: 'latexMathPreview', label: '公式预览' },
  { key: 'latexImagePreview', label: '图片预览' },
  { key: 'latexTablePreview', label: '表格预览' },
] as const

// Overleaf 自动同步间隔档位选项（分钟），档位清单同源 settingsMeta。
const AUTO_SYNC_MINUTE_OPTIONS = LATEX_OVERLEAF_AUTO_SYNC_MINUTES.map(minutes => ({
  label: String(minutes),
  value: minutes,
}))
// 规整主编译文件名：去首尾空白、反斜杠统一为正斜杠、剥 ./ 与前导 /；空串表示未配置。
function normalizeMainEntryFile(value: unknown): string {
  if (typeof value !== 'string')
    return ''
  const normalized = value.trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/^\//, '')
  return normalized === '.'
    ? ''
    : normalized
}

// 主编译文件设置行：编辑态为本地草稿，settingsValue 变化时丢弃草稿回显真值；失焦提交规整后的文件名。
function LatexMainEntryRow({
  enabled,
  fileName,
  disabled,
  onToggle,
  onFileNameCommit,
}: {
  enabled: boolean
  fileName: string
  disabled: boolean
  onToggle: () => void
  onFileNameCommit: (raw: string) => void
}) {
  const [draft, setDraft] = useState<{ settingsValue: string, value: string } | null>(null)
  const value = draft?.settingsValue === fileName
    ? draft.value
    : fileName
  return (
    <div className="latex-setting-row">
      <div className="min-w-0">
        <div className="text-sm font-medium text-text">主编译文件</div>
        <p className="mt-1 text-xs leading-5 text-muted">
          {enabled ? '填写相对工作区根目录的路径。' : '当前编译正在编辑的 .tex 文件。'}
        </p>
        <Input
          className="mt-2 w-full font-mono text-sm"
          aria-label="主编译文件路径"
          value={value}
          placeholder="main.tex"
          disabled={disabled || !enabled}
          onChange={e => setDraft({ settingsValue: fileName, value: e.target.value })}
          onBlur={() => {
            if (!draft)
              return
            setDraft(null)
            onFileNameCommit(draft.value)
          }}
        />
      </div>
      <Switch checked={enabled} label="使用主编译文件" disabled={disabled} onChange={onToggle} />
    </div>
  )
}

interface Options {
  timerRef: React.RefObject<Map<string, ReturnType<typeof setTimeout>>>
  fileTreeRef: React.RefObject<LatexWorkspaceEntry[]>
}

/**
 * @description 加载工作区设置并保存用户修改。
 */
export function useLatexSettings({ timerRef, fileTreeRef }: Options) {
  const [autoCompile, setAutoCompile] = useState(true)
  const [previewAfterCompile, setPreviewAfterCompile] = useState(true)
  const [autoSave, setAutoSave] = useState(true)
  const [skipImages, setSkipImages] = useState(false)
  const [continueOnError, setContinueOnError] = useState(true)
  const [mainEntryEnabled, setMainEntryEnabled] = useState(true)
  const [mainEntryFile, setMainEntryFile] = useState(DEFAULT_MAIN_ENTRY_FILE)
  const [autoCompileReady, setAutoCompileReady] = useState(false)
  const [settingsSaving, setSettingsSaving] = useState(false)
  const { zoom, isLoading: zoomLoading, fontSize, lineHeight, changeEditorZoom } = useLatexEditorZoom()
  const [editorSettings, setEditorSettings] = useState({
    latexFolding: true,
    latexLineNumbers: true,
    latexWordWrap: true,
    latexHideTabsOnScroll: true,
    latexCursorAnimation: false,
    latexMathPreview: true,
    latexImagePreview: true,
    latexTablePreview: true,
  })
  const [settingsOpen, setSettingsOpen] = useState(false)
  useEffect(() => {
    const flush = () => {
      void flushEditorZoom()
    }
    window.addEventListener('pagehide', flush)
    return () => {
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [])
  useEffect(() => {
    if (settingsOpen)
      return () => void flushEditorZoom()
  }, [settingsOpen])
  const [settingsSection, setSettingsSection] = useState<typeof SETTINGS_SECTIONS[number]['label']>('编辑器')
  const overleafAutoSync = useOverleafAutoSyncSetting()
  const autoSaveRef = useRef(true)
  const skipImagesRef = useRef(false)
  const mainEntryEnabledRef = useRef(true)
  const mainEntryFileRef = useRef(DEFAULT_MAIN_ENTRY_FILE)
  const autoCompileRef = useRef(true)
  const autoCompileReadyRef = useRef(false)
  const settingsTitleId = useId()
  useEffect(() => {
    let active = true
    void window.api
      .getConfig()
      .then((settings) => {
        if (!active)
          return
        const enabled = settings.latexAutoCompile !== false
        setEditorSettings({
          latexFolding: settings.latexFolding !== false,
          latexLineNumbers: settings.latexLineNumbers !== false,
          latexWordWrap: settings.latexWordWrap !== false,
          latexHideTabsOnScroll: settings.latexHideTabsOnScroll !== false,
          latexCursorAnimation: settings.latexCursorAnimation === true,
          latexMathPreview: settings.latexMathPreview !== false,
          latexImagePreview: settings.latexImagePreview !== false,
          latexTablePreview: settings.latexTablePreview !== false,
        })
        const autoSaveEnabled = settings.latexAutoSave !== false
        const skipImagesEnabled = settings.latexSkipImages === true
        const continueOnErrorEnabled = settings.latexContinueOnError !== false
        const mainEntryOn = settings.latexMainEntryEnabled !== false
        const mainEntryFileValue = normalizeMainEntryFile(settings.latexMainEntryFile)
        autoCompileRef.current = enabled
        autoSaveRef.current = autoSaveEnabled
        skipImagesRef.current = skipImagesEnabled
        mainEntryEnabledRef.current = mainEntryOn
        mainEntryFileRef.current = mainEntryFileValue
        autoCompileReadyRef.current = true
        setAutoCompile(enabled)
        setPreviewAfterCompile(settings.latexPreviewAfterCompile !== false)
        setAutoSave(autoSaveEnabled)
        setSkipImages(skipImagesEnabled)
        setContinueOnError(continueOnErrorEnabled)
        setMainEntryEnabled(mainEntryOn)
        setMainEntryFile(mainEntryFileValue)
        setAutoCompileReady(true)
      })
      .catch((error: unknown) => {
        if (!active)
          return
        logger().error(
          `[latex] 自动编译设置读取失败: ${String((error as Error)?.message ?? error)}`,
        )
        autoCompileRef.current = true
        autoSaveRef.current = true
        skipImagesRef.current = false
        autoCompileReadyRef.current = true
        setAutoCompile(true)
        setAutoSave(true)
        setSkipImages(false)
        setContinueOnError(true)
        setAutoCompileReady(true)
      })
    return () => {
      active = false
    }
  }, [])

  const updateLatexSetting = useCallback(async (
    key: 'latexAutoCompile' | 'latexPreviewAfterCompile' | 'latexAutoSave' | 'latexSkipImages' | 'latexContinueOnError' | 'latexMainEntryEnabled' | keyof typeof editorSettings,
  ) => {
    if (!autoCompileReadyRef.current || settingsSaving)
      return
    const next = !{
      latexAutoCompile: autoCompileRef.current,
      latexPreviewAfterCompile: previewAfterCompile,
      latexAutoSave: autoSaveRef.current,
      latexSkipImages: skipImagesRef.current,
      latexContinueOnError: continueOnError,
      latexMainEntryEnabled: mainEntryEnabledRef.current,
      ...editorSettings,
    }[key]
    setSettingsSaving(true)
    try {
      if (!(await saveSetting({ [key]: next })))
        return
      if (key === 'latexAutoCompile') {
        autoCompileRef.current = next
        setAutoCompile(next)
      }
      else if (key === 'latexPreviewAfterCompile') {
        setPreviewAfterCompile(next)
      }
      else if (key === 'latexAutoSave') {
        autoSaveRef.current = next
        setAutoSave(next)
        for (const timer of timerRef.current.values()) clearTimeout(timer)
        timerRef.current.clear()
      }
      else if (key === 'latexSkipImages') {
        skipImagesRef.current = next
        setSkipImages(next)
      }
      else if (key === 'latexContinueOnError') {
        setContinueOnError(next)
      }
      else if (key === 'latexMainEntryEnabled') {
        mainEntryEnabledRef.current = next
        setMainEntryEnabled(next)
      }
      else {
        setEditorSettings(previous => ({ ...previous, [key]: next }))
      }
    }
    finally {
      setSettingsSaving(false)
    }
  }, [
    continueOnError,
    editorSettings,
    previewAfterCompile,
    settingsSaving,
    timerRef,
  ])

  // 切换 Overleaf 自动同步开关；落盘成功后经广播同步各窗口，失败时保留原值。
  const toggleOverleafAutoSync = useCallback(async () => {
    if (!autoCompileReadyRef.current || settingsSaving)
      return
    setSettingsSaving(true)
    try {
      await saveOverleafAutoSyncSetting({ latexOverleafAutoSync: !overleafAutoSync.enabled }, overleafAutoSync)
    }
    finally {
      setSettingsSaving(false)
    }
  }, [overleafAutoSync, settingsSaving])

  // 提交规整后的主编译文件名；与当前值相同或落盘失败时保留原值。
  const commitMainEntryFile = useCallback(async (raw: string) => {
    if (!autoCompileReadyRef.current || settingsSaving)
      return
    const next = normalizeMainEntryFile(raw)
    if (next === mainEntryFileRef.current)
      return
    setSettingsSaving(true)
    try {
      if (!(await saveSetting({ latexMainEntryFile: next })))
        return
      mainEntryFileRef.current = next
      setMainEntryFile(next)
    }
    finally {
      setSettingsSaving(false)
    }
  }, [settingsSaving])

  // 提交 Overleaf 自动同步间隔档位；与当前值相同或落盘失败时保留原值。
  const commitOverleafAutoSyncMinutes = useCallback(async (minutes: number) => {
    if (!autoCompileReadyRef.current || settingsSaving)
      return
    if (minutes === overleafAutoSync.minutes)
      return
    setSettingsSaving(true)
    try {
      await saveOverleafAutoSyncSetting({ latexOverleafAutoSyncMinutes: minutes }, overleafAutoSync)
    }
    finally {
      setSettingsSaving(false)
    }
  }, [overleafAutoSync, settingsSaving])

  // 解析一次编译的入口文件：主编译入口开启且已配置时恒用配置值（不做存在性校验），
  // 否则用聚焦的 .tex，再回落工作区根的 main.tex。
  const resolveCompileEntry = useCallback((focusedFile: string): string => {
    if (mainEntryEnabledRef.current && mainEntryFileRef.current)
      return mainEntryFileRef.current
    if (focusedFile.toLowerCase().endsWith('.tex'))
      return focusedFile
    return fileTreeRef.current.some(entry => entry.path === 'main.tex' && entry.editable)
      ? 'main.tex'
      : ''
  }, [fileTreeRef])
  return {
    autoCompile,
    previewAfterCompile,
    autoSave,
    skipImages,
    continueOnError,
    mainEntryEnabled,
    mainEntryFile,
    autoCompileReady,
    settingsSaving,
    zoom,
    zoomLoading,
    fontSize,
    lineHeight,
    changeEditorZoom,
    editorSettings,
    settingsOpen,
    setSettingsOpen,
    settingsSection,
    setSettingsSection,
    overleafAutoSync,
    autoSaveRef,
    skipImagesRef,
    autoCompileRef,
    autoCompileReadyRef,
    settingsTitleId,
    updateLatexSetting,
    toggleOverleafAutoSync,
    commitMainEntryFile,
    commitOverleafAutoSyncMinutes,
    resolveCompileEntry,
  }
}

export function LatexSettingsDialog({ settings }: { settings: ReturnType<typeof useLatexSettings> }) {
  const {
    autoCompile,
    previewAfterCompile,
    autoSave,
    skipImages,
    continueOnError,
    mainEntryEnabled,
    mainEntryFile,
    autoCompileReady,
    settingsSaving,
    zoom,
    zoomLoading,
    fontSize,
    lineHeight,
    changeEditorZoom,
    editorSettings,
    settingsOpen,
    setSettingsOpen,
    settingsSection,
    setSettingsSection,
    overleafAutoSync,
    settingsTitleId,
    updateLatexSetting,
    toggleOverleafAutoSync,
    commitMainEntryFile,
    commitOverleafAutoSyncMinutes,
  } = settings
  return (
    <ModalPresence>
      {settingsOpen
        ? (
            <ModalShell
              z={OVERLAY_Z.modal}
              onDismiss={() => setSettingsOpen(false)}
              dismissOnBackdrop
              escClose
              ariaLabelledBy={settingsTitleId}
              panelClassName="latex-settings w-[46rem] overflow-hidden rounded-2xl"
            >
              <div className="latex-settings-grid">
                <nav aria-label="设置分类" className="bg-panel-soft">
                  <h2 id={settingsTitleId} className="px-3 text-base font-semibold text-text">LaTeX 设置</h2>
                  {SETTINGS_SECTIONS.map(({ label, icon: Icon }) => (
                    <button
                      key={label}
                      type="button"
                      aria-pressed={settingsSection === label}
                      onClick={() => setSettingsSection(label)}
                    >
                      <Icon className="size-4" />
                      {label}
                    </button>
                  ))}
                </nav>
                <div className="flex min-h-0 min-w-0 flex-col">
                  <div className="flex shrink-0 items-center justify-between gap-3 px-6 py-4">
                    <h3 className="flex-1 text-base font-semibold text-text">{settingsSection}</h3>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => setSettingsOpen(false)}
                      aria-label="关闭 LaTeX 设置"
                      title="关闭"
                    >
                      <X />
                    </Button>
                  </div>
                  <ScrollPane key={settingsSection} className="min-h-0 flex-1" viewportClassName="px-6 pb-5">
                    {settingsSection === '编辑器' && (
                      <section>
                        {/* 隔离预览内容的固有尺寸，避免长行撑宽滚动容器。 */}
                        <div
                          aria-label="代码预览"
                          role="img"
                          style={{ fontSize, lineHeight: `${lineHeight}px`, contain: 'size' }}
                          className="mb-2 h-28 overflow-x-hidden overflow-y-auto rounded-lg border border-hairline bg-panel-soft px-4 py-3 font-mono"
                        >
                          {[
                            { text: '\\section{Experiments}', color: 'text-accent' },
                            { text: 'We evaluate the model on four domains.', color: 'text-text' },
                            { text: '% Results and analysis', color: 'text-muted' },
                          ].map(({ text, color }, index) => (
                            <div key={text} className="flex items-start gap-3">
                              {editorSettings.latexLineNumbers && <span className="text-muted">{index + 1}</span>}
                              {editorSettings.latexFolding && <span className="w-4 shrink-0">{index === 0 && <ChevronDown className="size-4 text-muted" />}</span>}
                              <span className={cn(editorSettings.latexWordWrap ? 'min-w-0 wrap-anywhere' : 'truncate', color)}>{text}</span>
                            </div>
                          ))}
                        </div>
                        <div className="divide-y divide-hairline">
                          <div className="flex items-center justify-between py-3">
                            <span className="text-sm font-medium text-text">编辑器缩放</span>
                            <div role="group" aria-label="编辑器缩放" className="flex items-center gap-1">
                              <Button variant="ghost" size="icon-sm" aria-label="缩小" disabled={zoomLoading || zoom <= EDITOR_ZOOM.min} onClick={() => changeEditorZoom(zoom - EDITOR_ZOOM.step)}>
                                <Minus className="size-4" />
                              </Button>
                              <output className="w-14 text-center text-sm tabular-nums">
                                {zoom}
                                %
                              </output>
                              <Button variant="ghost" size="icon-sm" aria-label="放大" disabled={zoomLoading || zoom >= EDITOR_ZOOM.max} onClick={() => changeEditorZoom(zoom + EDITOR_ZOOM.step)}>
                                <Plus className="size-4" />
                              </Button>
                              <Button variant="ghost" size="icon-sm" aria-label="重置缩放" title="重置缩放" disabled={zoomLoading || zoom === EDITOR_ZOOM.default} onClick={() => changeEditorZoom(EDITOR_ZOOM.default)}>
                                <RotateCcw className="size-4" />
                              </Button>
                            </div>
                          </div>
                          {EDITOR_SWITCHES.map(({ key, label }) => (
                            <div key={key} className="flex items-center justify-between py-3">
                              <span className="text-sm font-medium text-text">{label}</span>
                              <Switch
                                checked={editorSettings[key]}
                                label={label}
                                disabled={!autoCompileReady || settingsSaving}
                                onChange={() => void updateLatexSetting(key)}
                              />
                            </div>
                          ))}
                        </div>
                        <div className="latex-setting-row">
                          <div className="min-w-0">
                            <div className="text-sm font-medium text-text">自动保存</div>
                            <p className="mt-1 text-xs leading-5 text-muted">
                              关闭后，按 Ctrl+S 保存修改。
                            </p>
                          </div>
                          <Switch
                            checked={autoSave}
                            label="自动保存"
                            disabled={!autoCompileReady || settingsSaving}
                            onChange={() => void updateLatexSetting('latexAutoSave')}
                          />
                        </div>
                      </section>
                    )}
                    {settingsSection === 'Overleaf 同步' && (
                      <section>
                        <div className="latex-setting-row">
                          <div className="min-w-0">
                            <div className="text-sm font-medium text-text">自动双向同步</div>
                            <p className="mt-1 text-xs leading-5 text-muted">
                              仅同步打开的工作区。删除文件或发生冲突时仍需确认。
                            </p>
                            <div className="mt-4 mb-2 text-xs text-muted">同步间隔（分钟）</div>
                            <div>
                              <Segmented
                                label="Overleaf 自动同步间隔（分钟）"
                                value={overleafAutoSync.minutes}
                                options={AUTO_SYNC_MINUTE_OPTIONS}
                                disabled={!overleafAutoSync.enabled || !autoCompileReady || settingsSaving}
                                onChange={minutes => void commitOverleafAutoSyncMinutes(minutes)}
                              />
                            </div>
                          </div>
                          <Switch
                            checked={overleafAutoSync.enabled}
                            label="Overleaf 自动同步"
                            disabled={!autoCompileReady || settingsSaving}
                            onChange={() => void toggleOverleafAutoSync()}
                          />
                        </div>
                      </section>
                    )}
                    {settingsSection === '编译' && (
                      <section className="min-w-0">
                        <div className="latex-setting-row">
                          <div className="min-w-0">
                            <div className="text-sm font-medium text-text">自动编译</div>
                            <p className="mt-1 text-xs leading-5 text-muted">
                              打开新文件或保存 .tex 文件时编译。
                            </p>
                          </div>
                          <Switch
                            checked={autoCompile}
                            label="自动编译"
                            disabled={!autoCompileReady || settingsSaving}
                            onChange={() => void updateLatexSetting('latexAutoCompile')}
                          />
                        </div>
                        <div className="latex-setting-row">
                          <div className="min-w-0">
                            <div className="text-sm font-medium text-text">编译后自动打开 PDF 预览</div>
                            <p className="mt-1 text-xs leading-5 text-muted">
                              仅在手动编译成功后打开。
                            </p>
                          </div>
                          <Switch
                            checked={previewAfterCompile}
                            label="编译后自动打开 PDF 预览"
                            disabled={!autoCompileReady || settingsSaving}
                            onChange={() => void updateLatexSetting('latexPreviewAfterCompile')}
                          />
                        </div>
                        <LatexMainEntryRow
                          enabled={mainEntryEnabled}
                          fileName={mainEntryFile}
                          disabled={!autoCompileReady || settingsSaving}
                          onToggle={() => void updateLatexSetting('latexMainEntryEnabled')}
                          onFileNameCommit={raw => void commitMainEntryFile(raw)}
                        />
                        <div className="latex-setting-row">
                          <div className="min-w-0">
                            <div className="text-sm font-medium text-text">跳过图片编译</div>
                            <p className="mt-1 text-xs leading-5 text-muted">
                              用占位框替代图片，保留整页 PDF 和绘图。
                            </p>
                          </div>
                          <Switch
                            checked={skipImages}
                            label="跳过图片编译"
                            disabled={!autoCompileReady || settingsSaving}
                            onChange={() => void updateLatexSetting('latexSkipImages')}
                          />
                        </div>
                        <div className="latex-setting-row">
                          <div className="min-w-0">
                            <div className="text-sm font-medium text-text">遇到可恢复错误时继续</div>
                            <p className="mt-1 text-xs leading-5 text-muted">
                              关闭后，遇到首个 TeX 错误即停止编译。
                            </p>
                          </div>
                          <Switch
                            checked={continueOnError}
                            label="遇到可恢复错误时继续"
                            disabled={!autoCompileReady || settingsSaving}
                            onChange={() => void updateLatexSetting('latexContinueOnError')}
                          />
                        </div>
                      </section>
                    )}
                  </ScrollPane>
                </div>
              </div>
            </ModalShell>
          )
        : null}
    </ModalPresence>
  )
}
