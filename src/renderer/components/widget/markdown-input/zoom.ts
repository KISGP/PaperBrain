import { Extension } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'

export const MARKDOWN_ZOOM_STEP = 0.1
export const MARKDOWN_ZOOM_MIN = 0.2
export const MARKDOWN_ZOOM_MAX = 6

/**
 * @description 将 Markdown 缩放限制在可用范围内。
 * @param scale 待调整的倍率。
 * @returns 范围内的倍率。
 */
export function clampMarkdownZoom(scale: number): number {
  return Math.max(MARKDOWN_ZOOM_MIN, Math.min(MARKDOWN_ZOOM_MAX, scale))
}

/**
 * @description 按按钮步长调整倍率。
 * @param scale 当前倍率。
 * @param direction 放大或缩小方向。
 * @returns 调整后的倍率。
 */
export function stepMarkdownZoom(scale: number, direction: 1 | -1): number {
  return Math.round((scale + direction * MARKDOWN_ZOOM_STEP) * 1000) / 1000
}

/**
 * @description 将滚轮增量转换为缩放倍率，保留触控板的小幅滚动。
 * @param event 滚轮事件。
 * @returns Ctrl 缩放倍率，普通滚轮返回 null。
 */
export function markdownWheelZoomFactor(event: WheelEvent): number | null {
  if (!event.ctrlKey)
    return null
  const unit = event.deltaMode === 1
    ? 100 / 3
    : event.deltaMode === 2
      ? 100
      : 1
  const delta = Math.max(-100, Math.min(100, event.deltaY * unit))
  return (1 + MARKDOWN_ZOOM_STEP) ** (-delta / 100)
}

/**
 * @description 阅读窗 Markdown 缩放扩展的回调。
 */
export interface MarkdownZoomOptions {
  /** 向宿主提交倍率变化，供排版和源码编辑共享。 */
  onZoom: (update: (scale: number) => number) => void
  /** 返回是否允许编辑器处理缩放滚轮，默认允许。 */
  isEnabled?: () => boolean
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    markdownZoom: {
      /** 放大 Markdown 内容。 */
      zoomMarkdownIn: () => ReturnType
      /** 缩小 Markdown 内容。 */
      zoomMarkdownOut: () => ReturnType
      /** 按给定倍率调整 Markdown 内容。 */
      scaleMarkdown: (factor: number) => ReturnType
    }
  }
}

/**
 * @description 为排版编辑器提供缩放命令和 Ctrl 滚轮交互。
 */
export const MarkdownZoom = Extension.create<MarkdownZoomOptions>({
  name: 'markdownZoom',
  addOptions() {
    return {
      onZoom: () => {},
    }
  },
  addCommands() {
    return {
      zoomMarkdownIn: () => ({ dispatch }) => {
        if (dispatch)
          this.options.onZoom(scale => stepMarkdownZoom(scale, 1))
        return true
      },
      zoomMarkdownOut: () => ({ dispatch }) => {
        if (dispatch)
          this.options.onZoom(scale => stepMarkdownZoom(scale, -1))
        return true
      },
      scaleMarkdown: factor => ({ dispatch }) => {
        if (!Number.isFinite(factor) || factor <= 0)
          return false
        if (dispatch)
          this.options.onZoom(scale => scale * factor)
        return true
      },
    }
  },
  addProseMirrorPlugins() {
    const onZoom = (event: WheelEvent) => {
      if (this.options.isEnabled && !this.options.isEnabled())
        return
      const factor = markdownWheelZoomFactor(event)
      if (factor === null)
        return
      event.preventDefault()
      event.stopPropagation()
      this.editor.commands.scaleMarkdown(factor)
    }
    return [
      new Plugin({
        view: (view) => {
          view.dom.addEventListener('wheel', onZoom, { passive: false })
          return {
            destroy: () => view.dom.removeEventListener('wheel', onZoom),
          }
        },
      }),
    ]
  },
})
