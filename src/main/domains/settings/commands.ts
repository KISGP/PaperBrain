/**
 * @description settings 域命令：应用配置读写；两池并行数、代理与期刊指标选择保存后即时生效。
 */

import { type Cmd, type Deps } from '@main/app/backend'
import { listOnnxGpuDevices } from '@main/domains/settings/gpuDevices'
import { getSettings, saveSettings } from '@main/domains/settings/service'
import { type Json } from '@main/infra/db/client'
import { probeProxy, setAppProxy } from '@main/infra/proxy'
import {
  normalizeOnnxGpuDeviceId,
  normalizeOnnxInferenceDevice,
} from '@shared/lib/inferenceDevice'
import { normalizeLatexShortcutDiff } from '@shared/lib/latexShortcuts'
import { normalizeMdImagePasteMode } from '@shared/lib/markdownImages'

/**
 * @description 读取设置与本机 DirectML 硬件显卡清单；无可用 GPU 时将推理模式切回 CPU。
 * @param d 主进程命令依赖。
 * @returns 设置值与按 DirectML 编号排列的显卡选项。
 */
async function getConfig(d: Deps): Promise<Json> {
  const settings = getSettings(d.core) as Record<string, unknown>
  const onnxGpuDevices = await listOnnxGpuDevices()
  const gpuDeviceId = normalizeOnnxGpuDeviceId(settings.onnxGpuDeviceId)
  if (!onnxGpuDevices.length) {
    if (normalizeOnnxInferenceDevice(settings.onnxInferenceDevice) === 'gpu') {
      saveSettings(d.core, { onnxInferenceDevice: 'cpu' })
      settings.onnxInferenceDevice = 'cpu'
    }
    d.extractor.setInferenceDevice('cpu', gpuDeviceId)
    d.detectPool.setInferenceDevice('cpu', gpuDeviceId)
  }
  else if (!onnxGpuDevices.some(device => device.deviceId === gpuDeviceId)) {
    settings.onnxGpuDeviceId = 0
    const inferenceDevice = normalizeOnnxInferenceDevice(settings.onnxInferenceDevice)
    d.extractor.setInferenceDevice(inferenceDevice, 0)
    d.detectPool.setInferenceDevice(inferenceDevice, 0)
  }
  return { ...settings, onnxGpuDevices }
}

export const commands: Record<string, Cmd> = {
  config_get: d => getConfig(d),
  config_save: async (d, a) => {
    const settings = {
      ...((a.settings ?? {}) as Record<string, unknown>),
    }
    if (Object.hasOwn(settings, 'onnxInferenceDevice')) {
      settings.onnxInferenceDevice = normalizeOnnxInferenceDevice(settings.onnxInferenceDevice)
    }
    if (Object.hasOwn(settings, 'onnxGpuDeviceId')) {
      settings.onnxGpuDeviceId = normalizeOnnxGpuDeviceId(settings.onnxGpuDeviceId)
    }
    if (Object.hasOwn(settings, 'mdImagePasteMode'))
      settings.mdImagePasteMode = normalizeMdImagePasteMode(settings.mdImagePasteMode)
    if (Object.hasOwn(settings, 'latexShortcuts'))
      settings.latexShortcuts = normalizeLatexShortcutDiff(settings.latexShortcuts)
    const r = saveSettings(d.core, settings)
    if (r && Object.hasOwn(settings, 'latexShortcuts')) {
      d.emit('latex-shortcuts-changed', {
        shortcuts: normalizeLatexShortcutDiff(settings.latexShortcuts),
      })
    }
    if (Object.hasOwn(settings, 'mdImagePasteMode')) {
      d.emit('md-image-paste-mode-changed', {
        mode: normalizeMdImagePasteMode(settings.mdImagePasteMode),
      })
    }
    // 期刊指标选择即时生效：撤下未选中指标的标签，并为新增指标排队补查
    if (Object.hasOwn(settings, 'easyScholarMetrics'))
      d.easyScholar.selectionChanged()
    if (Object.hasOwn(settings, 'onnxInferenceDevice') || Object.hasOwn(settings, 'onnxGpuDeviceId')) {
      const current = getSettings(d.core) as Record<string, unknown>
      const device = normalizeOnnxInferenceDevice(current.onnxInferenceDevice)
      let gpuDeviceId = normalizeOnnxGpuDeviceId(current.onnxGpuDeviceId)
      const gpuDevices = await listOnnxGpuDevices()
      if (gpuDevices.length && !gpuDevices.some(item => item.deviceId === gpuDeviceId))
        gpuDeviceId = 0
      d.extractor.setInferenceDevice(device, gpuDeviceId)
      d.detectPool.setInferenceDevice(device, gpuDeviceId)
    }
    // 提取池并行进程数即时生效
    const concurrency = Number(settings.extractConcurrency)
    if (Number.isFinite(concurrency))
      d.extractor.setConcurrency(concurrency)
    // 检测池并行进程数即时生效
    const detectConcurrency = Number(settings.detectConcurrency)
    if (Number.isFinite(detectConcurrency))
      d.detectPool.setConcurrency(detectConcurrency)
    // 应用级代理即时生效：仅显式携带 proxy 的 patch 才改写，其余设置保存保持当前代理
    if (Object.hasOwn(settings, 'proxy')) {
      await setAppProxy(String(settings.proxy ?? ''))
    }
    return r
  },
  /* 代理连通性测试：用当前输入值临时探测（不改动全局设置） */
  proxy_test: (_d, a) => probeProxy(String(a.value ?? '')),
}
