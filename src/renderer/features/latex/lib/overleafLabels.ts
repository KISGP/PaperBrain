import { type OverleafSyncFileRecord } from '@shared/overleaf'

/**
 * @description 同步动作在日志明细与确认弹窗文件树中的展示文案。
 */
export const OVERLEAF_ACTION_LABELS: Record<OverleafSyncFileRecord['action'], string> = {
  upload: '上传',
  download: '下载',
  merge: '合并',
  delete_remote: '删除远端',
  delete_local: '删除本地',
  skip_dirty: '跳过（未保存）',
  skip_unconfirmed: '跳过（未确认）',
}

/**
 * @description 账号未连接时的引导文案；同步面板与项目导入弹窗共用。
 */
export const OVERLEAF_NOT_CONNECTED_HINT = '请先在 LaTeX 设置中连接 Overleaf 账号。'

/**
 * @description 解绑确认弹窗的后果说明；同步面板与设置页共用。
 */
export const OVERLEAF_UNBIND_NOTICE = '解绑后将移除本机同步基线，远端项目不受影响；重新绑定时两侧内容不同的文件需重新确认。'
