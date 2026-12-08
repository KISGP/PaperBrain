import { Button } from '@renderer/components/ui/Button'
import Checkbox from '@renderer/components/ui/Checkbox'
import { Input } from '@renderer/components/ui/Input'
import SectionCard from '@renderer/components/ui/SectionCard'
import { SettingRow } from '@renderer/features/settings/ui'
import { cn } from '@renderer/lib/cn'
import { saveSetting } from '@renderer/lib/settings'
import { EASY_SCHOLAR_METRICS, type EasyScholarMetric, normalizeEasyScholarMetrics } from '@shared/easyScholar'
import { type Settings } from '@shared/types'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, Eye, EyeOff, RefreshCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import toast from 'react-hot-toast'

export default function EasyScholarSettings({ settings }: { settings: Settings }) {
  const qc = useQueryClient()
  const [draft, setDraft] = useState('')
  const [savedKey, setSavedKey] = useState<string | null>(null)
  const [keyLoading, setKeyLoading] = useState(true)
  const [showKey, setShowKey] = useState(false)
  const [metricsOpen, setMetricsOpen] = useState(false)
  const [metricDraft, setMetricDraft] = useState<EasyScholarMetric[] | null>(null)
  const [metricsSaving, setMetricsSaving] = useState(false)
  const metricsReady = Array.isArray(settings.easyScholarMetrics)
  const selectedMetrics = metricDraft ?? normalizeEasyScholarMetrics(settings.easyScholarMetrics)
  const status = useQuery({
    queryKey: ['easyScholar', 'status'],
    queryFn: () => window.api.easyScholarStatus(),
    refetchInterval: query => query.state.data?.pending ? 1000 : 5000,
  })
  useEffect(() => {
    let active = true
    void window.api.easyScholarGetKey()
      .then((key) => {
        if (!active)
          return
        setDraft(key)
        setSavedKey(key)
        setKeyLoading(false)
      })
      .catch((error) => {
        if (!active)
          return
        setKeyLoading(false)
        toast.error(error instanceof Error
          ? error.message
          : '无法读取 EasyScholar 密钥。')
      })
    return () => {
      active = false
    }
  }, [])
  // 凭据直接走 IPC，避免留在 TanStack Query 的 mutation variables。
  const [saving, setSaving] = useState(false)
  const save = async (key: string) => {
    setSaving(true)
    try {
      await window.api.easyScholarSetKey(key)
      setDraft(key)
      setSavedKey(key)
      void qc.invalidateQueries({
        queryKey: ['easyScholar'],
      })
    }
    catch (error) {
      const message = error instanceof Error
        ? error.message
        : '无法保存 EasyScholar 设置。'
      toast.error(message)
    }
    finally {
      setSaving(false)
    }
  }
  const saveMetrics = async (next: EasyScholarMetric[]) => {
    if (metricsSaving || !metricsReady)
      return
    setMetricDraft(next)
    setMetricsSaving(true)
    try {
      if (await saveSetting({ easyScholarMetrics: next })) {
        await qc.invalidateQueries({
          queryKey: ['config'],
        })
      }
    }
    finally {
      setMetricDraft(null)
      setMetricsSaving(false)
    }
  }
  const refresh = useMutation({
    mutationFn: () => window.api.easyScholarRefresh(),
    onSuccess: () => {
      toast.success('刷新请求已提交')
      return qc.invalidateQueries({
        queryKey: ['easyScholar'],
      })
    },
    onError: error => toast.error(error.message),
  })
  const data = status.data
  const refreshing = !!data?.pending || refresh.isPending

  return (
    <SectionCard>
      <SettingRow
        label="SecretKey"
        description="在 EasyScholar 官网的开放接口页面获取。"
        control={(
          <div
            className="relative min-w-0 flex-1"
            onBlur={(event) => {
              const next = event.relatedTarget
              if (next instanceof Node && event.currentTarget.contains(next))
                return
              const key = draft.trim()
              if (!saving && (savedKey === null
                ? !!key
                : key !== savedKey)) {
                void save(key)
              }
            }}
          >
            <Input
              className="pr-10"
              type={showKey ? 'text' : 'password'}
              aria-label="EasyScholar SecretKey"
              placeholder="输入密钥"
              autoComplete="off"
              disabled={keyLoading || saving}
              value={draft}
              onChange={(event) => {
                const value = event.target.value
                setDraft(value)
                if (!value)
                  setShowKey(false)
              }}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="absolute top-1/2 right-1 -translate-y-1/2"
              aria-label={showKey ? '隐藏密钥' : '显示密钥'}
              aria-pressed={showKey}
              disabled={keyLoading || !draft}
              onClick={() => setShowKey(value => !value)}
            >
              {showKey
                ? <EyeOff aria-hidden="true" />
                : <Eye aria-hidden="true" />}
            </Button>
          </div>
        )}
      />
      <SettingRow
        label="期刊等级"
        description="根据已有期刊出处查询 EasyScholar 并生成对应的标签。"
        control={(
          <>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={refreshing ? '正在刷新期刊等级' : '立即刷新'}
              title={refreshing ? '正在刷新期刊等级' : '立即刷新'}
              disabled={!data?.configured || !!data.pending || saving || refresh.isPending}
              onClick={() => refresh.mutate()}
            >
              <RefreshCw aria-hidden="true" className={refreshing ? 'animate-spin' : undefined} />
            </Button>
          </>
        )}
      />
      <div className="mt-2">
        <div className="flex items-center gap-1.5 py-1.5">
          <span className="min-w-0 flex-1 text-md text-text">期刊标签</span>
          <span className="text-sm text-muted">
            {selectedMetrics.length}
            /
            {Object.keys(EASY_SCHOLAR_METRICS).length}
            {' '}
            已选
          </span>
          <span className="flex w-7 items-center justify-center">
            <Button
              type="button"
              aria-expanded={metricsOpen}
              aria-controls="easy-scholar-metric-options"
              aria-label={`${metricsOpen ? '收起' : '展开'}期刊标签选项`}
              onClick={() => setMetricsOpen(open => !open)}
              variant="ghost"
              size="icon-sm"
              className="flex-none"
            >
              <ChevronDown className={cn('transition-transform duration-150', metricsOpen && 'rotate-180')} />
            </Button>
          </span>
        </div>
        {metricsOpen
          ? (
              <div id="easy-scholar-metric-options" className="mt-2 rounded-md bg-panel-soft px-3 pt-2 pb-2.5 text-sm leading-[1.7] text-muted">
                <div className="mb-2 flex items-center justify-end gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={!metricsReady || metricsSaving || selectedMetrics.length === Object.keys(EASY_SCHOLAR_METRICS).length}
                    onClick={() => void saveMetrics(Object.keys(EASY_SCHOLAR_METRICS) as EasyScholarMetric[])}
                  >
                    全选
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={!metricsReady || metricsSaving || selectedMetrics.length === 0}
                    onClick={() => void saveMetrics([])}
                  >
                    清空
                  </Button>
                </div>
                <div className="grid grid-cols-1 gap-x-5 gap-y-1 sm:grid-cols-2 xl:grid-cols-3">
                  {(Object.keys(EASY_SCHOLAR_METRICS) as EasyScholarMetric[]).map((metric) => {
                    const metadata = EASY_SCHOLAR_METRICS[metric]
                    const label = ('description' in metadata
                      ? metadata.description
                      : undefined) ?? metadata.label
                    return (
                      <label key={metric} className="flex min-w-0 cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-sm text-muted hover:bg-hover hover:text-text">
                        <Checkbox
                          checked={selectedMetrics.includes(metric)}
                          disabled={!metricsReady || metricsSaving}
                          aria-label={label}
                          onChange={(checked) => {
                            const next = checked
                              ? [...selectedMetrics, metric]
                              : selectedMetrics.filter(selected => selected !== metric)
                            void saveMetrics(next)
                          }}
                        />
                        <span className="min-w-0 truncate" title={label}>{label}</span>
                      </label>
                    )
                  })}
                </div>
              </div>
            )
          : null}
      </div>
    </SectionCard>
  )
}
