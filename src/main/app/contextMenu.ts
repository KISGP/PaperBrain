/**
 * @description 原生右键菜单（仅预览子视图）：预览加载外部网页（无 preload，自定义菜单装不上），
 * 保留 electron-context-menu 提供浏览器级行为（复制图片/链接等）。应用自有窗口走
 * renderer 全局自定义菜单（src/renderer/lib/appContextMenu.ts）。
 */

import { type WebContentsView } from 'electron'
import log from 'electron-log/main'

const rootLog = log.scope('context-menu')

/**
 * @description 预览子视图菜单选项：中文标签；拼写词典等与中文文献场景无关，裁剪。
 */
const OPTIONS = {
  showLearnSpelling: false,
  showLookUpSelection: false,
  showCopyImageAddress: true,
  labels: {
    searchWithGoogle: '用 Google 搜索“{selection}”',
    cut: '剪切',
    copy: '复制',
    paste: '粘贴',
    pasteAndMatchStyle: '粘贴并匹配样式',
    selectAll: '全选',
    saveImage: '保存图片',
    saveImageAs: '图片另存为…',
    saveVideo: '保存视频',
    saveVideoAs: '视频另存为…',
    saveVideoFrameAs: '视频帧另存为…',
    copyLink: '复制链接',
    saveLinkAs: '链接另存为…',
    copyImage: '复制图片',
    copyImageAddress: '复制图片地址',
    copyVideoAddress: '复制视频地址',
    copyVideoFrame: '复制视频帧',
    pictureInPicture: '画中画',
    inspect: '检查元素',
    dictionarySuggestions: '无拼写建议',
  },
} as const

/**
 * @description 为预览子视图挂原生右键菜单（外部网页专用；destroyed 自清理）。
 */
export function attachPreviewContextMenu(view: WebContentsView): void {
  void import('electron-context-menu')
    .then(({ default: contextMenu }) => {
      contextMenu({ ...OPTIONS, window: view })
    })
    .catch((e: unknown) => {
      rootLog.error(`预览右键菜单挂载失败: ${String((e as Error)?.message ?? e)}`)
    })
}
