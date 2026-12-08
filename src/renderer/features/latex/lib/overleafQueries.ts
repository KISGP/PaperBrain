import { type OverleafAccountStatus, type OverleafProjectSummary } from '@shared/overleaf'
import { queryOptions } from '@tanstack/react-query'

/**
 * @description 读取 Overleaf 账号连接状态；主窗查询与阅读窗同步面板共用。
 * @returns 当前账号连接状态。
 */
export function fetchOverleafAccountStatus(): Promise<OverleafAccountStatus> {
  return window.api.latexOverleafStatus()
}

/**
 * @description 列出账号可见的 Overleaf 项目；主窗查询与阅读窗同步面板共用。
 * @returns 远端项目清单。
 */
export function fetchOverleafProjects(): Promise<OverleafProjectSummary[]> {
  return window.api.latexOverleafProjects()
}

/**
 * @description Overleaf 账号状态查询；设置页与项目导入弹窗共用。
 */
export const overleafStatusQueryOptions = queryOptions({
  queryKey: ['latex-overleaf-status'],
  queryFn: fetchOverleafAccountStatus,
  retry: false,
})

/**
 * @description Overleaf 项目清单查询；项目导入弹窗使用。
 */
export const overleafProjectsQueryOptions = queryOptions({
  queryKey: ['latex-overleaf-projects'],
  queryFn: fetchOverleafProjects,
  retry: false,
})

/**
 * @description 本机 Overleaf 工作区绑定查询；论文附件列表与 LaTeX 设置共用。
 */
export const overleafBindingsQueryOptions = queryOptions({
  queryKey: ['latex-overleaf-bindings'],
  queryFn: () => window.api.latexOverleafBindingsList(),
  retry: false,
})
