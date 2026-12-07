/**
 * @description 云文档服务标识，与侧边栏视图对应。
 */

export const CLOUD_DOCS_PROVIDER = {
  feishu: 'feishu-docs',
  tencent: 'tencent-docs',
  google: 'google-docs',
} as const

/**
 * @description 可接收 Markdown 附件的云文档平台。
 */
export type CloudDocsProvider = (typeof CLOUD_DOCS_PROVIDER)[keyof typeof CLOUD_DOCS_PROVIDER]

/**
 * @description 从 Markdown 附件创建的云文档及导入结果。
 */
export interface CloudDocsUploadResult {
  /** 新建文档在目标平台上的标识。 */
  id: string
  /** 云端返回的实际标题。 */
  title: string
  /** 腾讯文档网页地址，如服务端已返回。 */
  url?: string
  /** 是否省略了内嵌或本地图片。 */
  omittedImages: boolean
  /** 云端已建文档但正文未完整写入时的错误。 */
  incomplete?: string
}

/**
 * @description 判断是否为支持的云文档服务标识。
 */
export function isCloudDocsProvider(value: unknown): value is CloudDocsProvider {
  return typeof value === 'string' && Object.values<string>(CLOUD_DOCS_PROVIDER).includes(value)
}
