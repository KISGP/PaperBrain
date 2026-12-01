import type { CommercialTranslateEngine, TranslateCommercialCfgs } from '@shared/lib/translateEngines'
import type { Settings } from '@shared/types'
import type { SelectOption } from '@/components/ui/Select'
import {
  COMMERCIAL_ENGINE_FIELDS,
  COMMERCIAL_ENGINE_HINTS,
  COMMERCIAL_ENGINE_OPTIONS,
  commercialCfgsOf,
  commercialRawOf,

  profilesOf,
  TRANSLATE_ENGINE_OPTIONS,

  WORD_ENGINE_EXTRA_OPTIONS,
} from '@shared/lib/translateEngines'
import { useQueryClient } from '@tanstack/react-query'
import { ChevronDown } from 'lucide-react'
// 排版沿用设置页原语：GroupCaption 分组 + SectionCard 列表 + SettingRow 行；引擎控件统一为下拉框。
// 引擎下拉 = 「模型」页接入的档案（具名 OpenAI 兼容端点）+ 内置免费引擎 + 凭证齐备的商业引擎；
// 单词翻译另含词典（dictionaryapi）、相关词（datamuse）、有道词典（jsonapi），三者仅处理单个英文单词。
// 值域选项表与主进程解析同源于 shared/lib/translateEngines。引擎即时保存，数据清理计数进页刷新。
import { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { useApp } from '@/app/hooks/useApp'
import { Button } from '@/components/ui/Button'
import { NumberInput } from '@/components/ui/NumberInput'
import SectionCard from '@/components/ui/SectionCard'
import Segmented from '@/components/ui/Segmented'
import Select from '@/components/ui/Select'
import { cn } from '@/lib/cn'
// 设置页「翻译」分区：PDF / 单词 / 句子三类场景引擎选择 + 商业引擎（BYOK）凭证卡 + 数据清理。
import { logger } from '@/lib/logger'
import { saveSetting } from '@/lib/settings'
import { FIELD_CLS } from '@/styles/formField'
import { DetailField, GroupCaption, SettingRow } from '../ui'

/**
 * @description 整篇翻译并发档位（与主进程读取侧 1–8 钳制一致）。
 */
const TRANSLATE_CONCURRENCY = [1, 2, 4, 8] as const
const CONCURRENCY_OPTIONS = TRANSLATE_CONCURRENCY.map(n => ({
  label: String(n),
  value: n,
}))

/**
 * @description 当前值失配（绑定的档案已删除）时追加占位项：触发器可读，选中无效，用户需改选其他选项。
 */
function optionsWithCurrent(
  options: ReadonlyArray<SelectOption>,
  value: string,
): ReadonlyArray<SelectOption> {
  return options.some(o => o.value === value)
    ? options
    : [
        ...options,
        { value, label: '未找到所选模型' },
      ]
}

/**
 * @description 缓存有效期读侧归一（分钟，非负整数；非法值回落默认 30）。
 */
function ttlOf(v: unknown): number {
  const n = Number(v)
  return Number.isFinite(n) && n >= 0
    ? Math.round(n)
    : 30
}

/**
 * @description 读凭证条目字段：草稿条目按构造是纯字符串字段包，取缺失字段为空串。
 */
function entryValue(cfgs: TranslateCommercialCfgs, engine: CommercialTranslateEngine, key: string): string {
  const entry = cfgs[engine] as Record<string, string> | undefined
  return entry?.[key] ?? ''
}

/**
 * @description 商业引擎品牌图标（public/assets，相对路径；缺图的引擎回落字母占位）。
 */
const ENGINE_ICONS: Partial<Record<CommercialTranslateEngine, string>> = {
  'deepl': './assets/deepl.svg',
  'azure': './assets/azure.svg',
  'google-cloud': './assets/google_cloud.png',
  'aliyun': './assets/alicloud.svg',
  'tencent': './assets/qqfanyi.png',
  'volcano': './assets/volcengine.svg',
  'youdao-zhiyun': './assets/youdao.png',
}

/**
 * @description 长文案标签的字段列宽（AccessKey Secret 等，默认 w-16 装不下）。
 */
const LABEL_WIDTHS: Partial<Record<CommercialTranslateEngine, string>> = { aliyun: 'w-28' }

/**
 * @description 商业引擎凭证卡组：行上「图标 + 引擎名」与右侧动作列，字段收进展开详情；
 *   编辑为本地草稿，失焦整表落库（Enter 同效）；测试连接传该引擎当前编辑值。
 */
function CommercialCards() {
  const { settings } = useApp()
  const qc = useQueryClient()
  // 本地草稿：编辑先改草稿再落库；未设置过草稿时以设置现值渲染。
  // base 用原始读侧(不过滤齐备性):半配置条目保留在草稿表,整表回写不抹掉其他引擎填了一半的凭证
  const [drafts, setDrafts] = useState<TranslateCommercialCfgs | null>(null)
  const [testing, setTesting] = useState<CommercialTranslateEngine | null>(null)
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({})
  const cfgs = drafts ?? commercialRawOf(settings.translateCommercial)

  const persist = async (next: TranslateCommercialCfgs) => {
    setDrafts(next)
    await saveSetting({ translateCommercial: next })
    void qc.invalidateQueries({
      queryKey: ['config'],
    })
  }

  const edit = (engine: CommercialTranslateEngine, key: string, value: string) => {
    setDrafts((cur) => {
      const base = cur ?? commercialRawOf(settings.translateCommercial)
      const entry = { ...(base[engine] as Record<string, string> | undefined), [key]: value }
      return { ...base, [engine]: entry }
    })
  }

  const test = async (engine: CommercialTranslateEngine) => {
    setTesting(engine)
    try {
      const res = await window.api.translateEngineTest(engine, cfgs[engine] ?? {})
      if (res.ok)
        toast.success(`连接成功（${res.elapsedMs ?? 0}ms）`)
      else toast.error(res.error || '连接失败')
    }
    catch (e) {
      toast.error(String((e as Error)?.message || e))
    }
    finally {
      setTesting(null)
    }
  }

  return (
    <>
      <GroupCaption>商业翻译服务</GroupCaption>
      <SectionCard>
        {COMMERCIAL_ENGINE_OPTIONS.map(({ value: engine, label }) => {
          const open = !!openIds[engine]
          const labelWidth = LABEL_WIDTHS[engine]
          return (
            <div key={engine} className="py-3">
              <div className="flex items-center gap-2.5">
                {ENGINE_ICONS[engine]
                  ? (
                      <img
                        aria-hidden
                        src={ENGINE_ICONS[engine]}
                        alt=""
                        draggable={false}
                        className="h-5 w-5 flex-none object-contain"
                      />
                    )
                  : (
                      <span
                        aria-hidden
                        className="flex h-6 w-6 flex-none items-center justify-center rounded-md border border-chipborder bg-chipbg text-xs font-medium text-muted"
                      >
                        {label.charAt(0).toUpperCase()}
                      </span>
                    )}
                <span className="min-w-0 flex-1 truncate text-md text-text">{label}</span>
                <div className="ml-auto flex flex-none items-center">
                  <Button
                    variant="ghost"
                    type="button"
                    disabled={testing === engine}
                    onClick={() => void test(engine)}
                    className="h-7 flex-none cursor-pointer rounded-md border-0 bg-transparent px-1 text-sm text-muted hover:bg-hover hover:text-text disabled:text-faint"
                  >
                    {testing === engine
                      ? '测试中…'
                      : '测试连接'}
                  </Button>
                  {/* 右侧固定折叠列（w-7）跨行对齐，对齐模型档案清单 */}
                  <span className="flex w-7 items-center justify-center">
                    <Button
                      type="button"
                      aria-expanded={open}
                      aria-label={`${label} 凭证详情`}
                      onClick={() => setOpenIds(m => ({ ...m, [engine]: !m[engine] }))}
                      variant="ghost"
                      size="icon-sm"
                      className="flex-none"
                    >
                      <ChevronDown
                        size={15}
                        className={cn('transition-transform duration-150', open && 'rotate-180')}
                      />
                    </Button>
                  </span>
                </div>
              </div>

              {open
                ? (
                    <div className="mt-2 rounded-md bg-panel-soft px-3 pb-2.5 pt-2">
                      {COMMERCIAL_ENGINE_FIELDS[engine].map(f => (
                        <DetailField
                          key={f.key}
                          label={f.label}
                          labelWidth={labelWidth}
                          type={f.secret ? 'password' : 'text'}
                          placeholder={f.placeholder}
                          value={entryValue(cfgs, engine, f.key)}
                          onChange={e => edit(engine, f.key, e.target.value)}
                          onBlur={() => void persist(cfgs)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter')
                              (e.target as HTMLInputElement).blur()
                          }}
                          aria-label={`${label} ${f.label}`}
                        />
                      ))}
                      <p className="mt-1.5 text-sm leading-[1.5] text-faint">{COMMERCIAL_ENGINE_HINTS[engine]}</p>
                    </div>
                  )
                : null}
            </div>
          )
        })}
      </SectionCard>
    </>
  )
}

/**
 * @description 设置页「翻译」分区。
 */
export default function TranslateSettings() {
  const { settings } = useApp()
  const qc = useQueryClient()
  const [stats, setStats] = useState<{
    cacheCount: number
    glossaryPapers: number
  } | null>(null)

  const save = async (patch: Partial<Settings>) => {
    await saveSetting(patch)
    void qc.invalidateQueries({
      queryKey: ['config'],
    })
  }

  // 引擎下拉选项：「模型」页档案在前、内置免费引擎居中、凭证齐备的商业引擎在后；
  // 场景值原样显示，失配（档案已删除/凭证被清）由占位项兜底
  const profileOptions: ReadonlyArray<SelectOption> = profilesOf(
    settings.translateProfiles,
  ).map(p => ({
    value: p.id,
    label: p.name || p.model,
  }))
  const commercialOptions = COMMERCIAL_ENGINE_OPTIONS.filter(
    o => !!commercialCfgsOf(settings.translateCommercial)[o.value],
  )
  const translateOptions: ReadonlyArray<SelectOption> = [
    ...profileOptions,
    ...TRANSLATE_ENGINE_OPTIONS,
    ...commercialOptions,
  ]
  const wordOptions: ReadonlyArray<SelectOption> = [
    ...profileOptions,
    ...TRANSLATE_ENGINE_OPTIONS,
    ...commercialOptions,
    ...WORD_ENGINE_EXTRA_OPTIONS,
  ]
  const pdfEngine = String(settings.pdfTranslateEngine ?? '')
  const wordEngine = String(settings.wordTranslateEngine ?? '')
  const sentenceEngine = String(settings.sentenceTranslateEngine ?? '')
  const concurrency = (() => {
    const n = Number(settings.translateConcurrency)
    return Number.isFinite(n) && n > 0
      ? Math.min(8, Math.max(1, Math.round(n)))
      : 4
  })()
  const saveConcurrency = (n: number) => {
    if (n === concurrency)
      return
    void save({ translateConcurrency: n })
  }

  // 缓存有效期草稿：失焦整值落库（与搜索缓存输入同一范式）
  const settingsCacheTtl = String(ttlOf(settings.translateCacheTtl))
  const [cacheTtlDraft, setCacheTtlDraft] = useState<{
    settingsValue: string
    value: string
  } | null>(null)
  const cacheTtl = cacheTtlDraft?.settingsValue === settingsCacheTtl
    ? cacheTtlDraft.value
    : settingsCacheTtl
  const saveCacheTtl = async (v: string) => {
    const n = Math.max(0, Math.round(Number(v) || 0))
    if (n === ttlOf(settings.translateCacheTtl))
      return
    await save({ translateCacheTtl: n })
  }

  const refreshStats = () => {
    window.api
      .translateStats()
      .then(setStats)
      .catch(() => setStats(null))
  }
  useEffect(refreshStats, [])

  const clearCache = async () => {
    try {
      await window.api.translateClearCache()
    }
    catch (e) {
      logger().error(
        '[translate] 清空缓存失败',
        e instanceof Error
          ? e.stack
          : String(e),
      )
      toast.error(`清空缓存失败：${String((e as Error)?.message ?? e)}`)
      return
    }
    refreshStats()
    toast.success('翻译缓存已清空')
  }

  const clearGlossary = async () => {
    try {
      await window.api.translateClearGlossary()
    }
    catch (e) {
      logger().error(
        '[translate] 清空术语表失败',
        e instanceof Error
          ? e.stack
          : String(e),
      )
      toast.error(`清空术语表失败：${String((e as Error)?.message ?? e)}`)
      return
    }
    refreshStats()
    toast.success('术语表已清空')
  }

  return (
    <>
      <GroupCaption>PDF 翻译</GroupCaption>
      <SectionCard>
        <SettingRow
          label="翻译引擎"
          description="整篇 PDF 翻译使用的引擎；模型档案在「模型」页管理，商业引擎凭证在本页「商业翻译服务」配置。"
          control={(
            <Select
              ariaLabel="PDF 翻译引擎"
              value={pdfEngine}
              options={optionsWithCurrent(translateOptions, pdfEngine)}
              onChange={v => void save({ pdfTranslateEngine: v })}
            />
          )}
        />
        <SettingRow
          label="并发数"
          description="PDF 翻译的并发请求数上限。"
          control={(
            <Segmented
              label="PDF 翻译并发数"
              value={concurrency}
              options={CONCURRENCY_OPTIONS}
              onChange={saveConcurrency}
            />
          )}
        />
      </SectionCard>

      <GroupCaption>单词翻译</GroupCaption>
      <SectionCard>
        <SettingRow
          label="翻译引擎"
          description="选中单个英文单词时使用的引擎。"
          control={(
            <Select
              ariaLabel="单词翻译引擎"
              value={wordEngine}
              options={optionsWithCurrent(wordOptions, wordEngine)}
              onChange={v => void save({ wordTranslateEngine: v })}
            />
          )}
        />
      </SectionCard>

      <GroupCaption>句子翻译</GroupCaption>
      <SectionCard>
        <SettingRow
          label="翻译引擎"
          description="划词选中词组或整句、订阅条目摘要翻译使用的引擎。"
          control={(
            <Select
              ariaLabel="句子翻译引擎"
              value={sentenceEngine}
              options={optionsWithCurrent(translateOptions, sentenceEngine)}
              onChange={v => void save({ sentenceTranslateEngine: v })}
            />
          )}
        />
      </SectionCard>

      <CommercialCards />

      <GroupCaption>数据清理</GroupCaption>
      <SectionCard>
        <SettingRow
          label="缓存有效期"
          description="超过该时长（分钟）的翻译缓存不再复用，应用启动时自动清理；0 表示永久。"
          control={(
            <NumberInput
              className="w-[7.5rem]"
              fieldClassName={cn(FIELD_CLS, 'text-right')}
              min={0}
              placeholder="30"
              value={cacheTtl}
              onChange={e => setCacheTtlDraft({ settingsValue: settingsCacheTtl, value: e.target.value })}
              onBlur={e => void saveCacheTtl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter')
                  (e.target as HTMLInputElement).blur()
              }}
              aria-label="翻译缓存有效期（分钟）"
            />
          )}
        />
        <SettingRow
          label="翻译缓存"
          description={`已缓存的译文数量（当前 ${stats?.cacheCount ?? 0} 条）。`}
          control={(
            <Button
              variant="ghost"
              type="button"
              onClick={() => void clearCache()}
              className={cn(
                FIELD_CLS,
                ' h-8 w-auto cursor-pointer px-3 text-danger-text hover:bg-hover',
              )}
            >
              清空缓存
            </Button>
          )}
        />
        <SettingRow
          label="术语表"
          description={`每篇论文的术语译法（当前 ${stats?.glossaryPapers ?? 0} 篇）。`}
          control={(
            <Button
              variant="ghost"
              type="button"
              onClick={() => void clearGlossary()}
              className={cn(
                FIELD_CLS,
                ' h-8 w-auto cursor-pointer px-3 text-danger-text hover:bg-hover',
              )}
            >
              清空术语表
            </Button>
          )}
        />
      </SectionCard>
    </>
  )
}
