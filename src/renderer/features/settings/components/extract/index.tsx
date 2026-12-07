/**
 * @description 设置页提取分类：推理设备、并行进程数、自动提取开关与任务记录。
 */

import { useApp } from '@renderer/app/hooks/useApp'
import EmptyHint from '@renderer/components/ui/EmptyHint'
import SectionCard from '@renderer/components/ui/SectionCard'
import Segmented from '@renderer/components/ui/Segmented'
import Select from '@renderer/components/ui/Select'
import Switch from '@renderer/components/ui/Switch'
import ExtractModelsSettings from '@renderer/features/settings/components/extract/ExtractModelsSettings'
import { GroupCaption, SettingRow } from '@renderer/features/settings/ui'
import { useIpcEvents } from '@renderer/hooks/useIpcEvents'
import { saveSetting } from '@renderer/lib/settings'
import { normalizeOnnxGpuDeviceId, normalizeOnnxInferenceDevice, ONNX_INFERENCE_DEVICE_OPTIONS, type OnnxGpuDevice, type OnnxInferenceDevice } from '@shared/lib/inferenceDevice'
import {
  clampRange,
  DETECT_CONCURRENCY,
  EXTRACT_CONCURRENCY as EXTRACT_CONCURRENCY_META,
} from '@shared/lib/settingsMeta'
import { useQuery, useQueryClient } from '@tanstack/react-query'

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
export default function ExtractPanel() {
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
