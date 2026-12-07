/**
 * @description 搜索源 API Key 的设置键名唯一事实源：键名即跨进程契约，renderer 源开关清单、
 * main 读取与设置默认值统一由此取用。
 * 各搜索源 API Key 在 settings 中的键名。
 */

export const SEARCH_API_KEY_SETTINGS = {
  openalex: 'openalexApiKey',
  pubmed: 'pubmedApiKey',
  elsevier: 'elsevierApiKey',
} as const
