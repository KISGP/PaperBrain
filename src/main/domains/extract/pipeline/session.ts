import { type OnnxInferenceDevice } from '@shared/lib/inferenceDevice'
import * as ort from 'onnxruntime-node'

/**
 * @description 按设备创建 ONNX 推理会话；GPU 会话不可用时回退到 CPU。
 * @param modelPath ONNX 模型路径。
 * @param device 用户选择的推理设备。
 * @param gpuDeviceId DirectML 适配器编号。
 * @param onGpuFallback GPU 初始化失败时接收诊断原因。
 * @returns 可运行模型的 ONNX 推理会话。
 */
export async function createInferenceSession(
  modelPath: string,
  device: OnnxInferenceDevice,
  gpuDeviceId: number,
  onGpuFallback: (reason: string) => void,
): Promise<ort.InferenceSession> {
  if (device === 'cpu') {
    return ort.InferenceSession.create(modelPath, {
      executionProviders: ['cpu'],
    })
  }
  try {
    return await ort.InferenceSession.create(modelPath, {
      executionProviders: [
        { name: 'dml', deviceId: gpuDeviceId },
        'cpu',
      ],
      enableMemPattern: false,
      executionMode: 'sequential',
    })
  }
  catch (error) {
    onGpuFallback(error instanceof Error
      ? error.message
      : String(error))
    return ort.InferenceSession.create(modelPath, {
      executionProviders: ['cpu'],
    })
  }
}
