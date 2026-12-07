/**
 * @description ONNX 推理设备选项，供设置界面与运行时共用。
 */

export const ONNX_INFERENCE_DEVICE_OPTIONS = [
  { label: 'CPU', value: 'cpu' },
  { label: 'GPU', value: 'gpu' },
] as const

/**
 * @description ONNX 推理设备设置值。
 */
export type OnnxInferenceDevice = (typeof ONNX_INFERENCE_DEVICE_OPTIONS)[number]['value']

/**
 * @description DirectML 适配器信息；deviceId 使用 DXGI 适配器枚举序号。
 */
export interface OnnxGpuDevice {
  /** DirectML 使用的 DXGI 适配器序号。 */
  deviceId: number
  /** 系统报告的显卡名称。 */
  name: string
}

/**
 * @description 校验 ONNX 推理设备设置；无效值回落为 CPU。
 * @param value 可能来自设置 JSON 或工作进程消息的值。
 * @returns 合法的推理设备。
 */
export function normalizeOnnxInferenceDevice(value: unknown): OnnxInferenceDevice {
  return value === 'gpu'
    ? 'gpu'
    : 'cpu'
}

/**
 * @description 校验 DirectML 显卡编号；无效值回落到默认适配器。
 * @param value 可能来自设置 JSON 或工作进程消息的值。
 * @returns 非负整数设备编号。
 */
export function normalizeOnnxGpuDeviceId(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
    ? value
    : 0
}
