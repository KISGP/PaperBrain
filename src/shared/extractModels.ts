/**
 * @description 可单独下载的提取模型及其界面名称。
 */

export const EXTRACT_MODEL_LABELS = {
  layout: '版面检测模型',
  formula: '公式识别模型',
} as const

/**
 * @description 提取模型下载标识。
 */
export type ExtractModelId = keyof typeof EXTRACT_MODEL_LABELS

/**
 * @description 模型权重下载进度。
 */
export interface ExtractModelDownload {
  /** 当前已下载的权重字节数。 */
  received: number
  /** 模型组的权重字节数。 */
  total: number
}

/**
 * @description 模型下载事件，未携带进度表示下载结束。
 */
export interface ExtractModelDownloadEvent {
  /** 模型标识。 */
  id: ExtractModelId
  /** 下载进度，结束时为 null。 */
  download: ExtractModelDownload | null
  /** 下载失败原因。 */
  error?: string
}

/**
 * @description 提取模型的目录及安装状态快照。
 */
export interface ExtractModelsStatus {
  /** 界面显示的目录，可能是尚未启用的默认位置。 */
  directory: string
  /** 是否已保存本机模型目录。 */
  configured: boolean
  /** 各模型组的可用性、大小与当前下载进度。 */
  models: Record<ExtractModelId, {
    /** 该组资源齐全。 */
    installed: boolean
    /** 模型组的权重字节数。 */
    total: number
    /** 当前下载的进度。 */
    download: ExtractModelDownload | null
  }>
}
