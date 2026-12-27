import { type OnnxGpuDevice } from '@shared/lib/inferenceDevice'
import { app } from 'electron'
import log from 'electron-log/main'

const settingsLog = log.scope('settings')

/**
 * @description 读取 DirectML 可选硬件显卡；过滤 Microsoft 软件渲染器并保留 DXGI 原始编号。
 * @returns 按 DirectML deviceId 排列的硬件显卡信息，读取失败时返回 null。
 */
export async function listOnnxGpuDevices(): Promise<OnnxGpuDevice[] | null> {
  try {
    const info = (await app.getGPUInfo('complete')) as {
      gpuDevice?: Array<{ deviceString?: unknown, vendorId?: unknown }>
    }
    if (!Array.isArray(info.gpuDevice))
      throw new TypeError('显卡设备列表格式无效。')
    return info.gpuDevice.flatMap((device, deviceId) => {
      const name
        = typeof device?.deviceString === 'string' && device.deviceString.trim()
          ? device.deviceString.trim()
          : `GPU ${deviceId}`
      if (
        device?.vendorId === 0x1414
        || name.toLowerCase().includes('microsoft basic render driver')
      ) {
        return []
      }
      return [
        { deviceId, name },
      ]
    })
  }
  catch (error) {
    settingsLog.warn(`读取显卡列表失败: ${error instanceof Error
      ? error.message
      : String(error)}`)
    return null
  }
}
