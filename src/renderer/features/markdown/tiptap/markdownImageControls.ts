import { HyperMultimediaKit, resolveMediaNodePos } from '@docs.plus/extension-hypermultimedia'
import { Extension, Node } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'

const imageSelector = '.hypermultimedia--image__content'
const gripperSelector = '.hypermultimedia__resize-gripper'

/**
 * @description 将白板图片选框和手柄位移换算到卡片的布局坐标。
 * @param root 卡片编辑器的滚动容器。
 * @returns 解除布局监听和拖拽监听的清理函数。
 */
export function installCardImageControls(root: HTMLElement) {
  const viewport = root.closest('.react-flow__viewport')
  if (!viewport)
    return

  const zoom = () => new DOMMatrixReadOnly(getComputedStyle(viewport).transform).a
  const resize = new ResizeObserver(align)
  let observed: Element | null = null
  let drag: AbortController | undefined

  function align() {
    const frame = root.querySelector<HTMLElement>(`${gripperSelector}--active`)
    if (frame?.matches(`${gripperSelector}--dragging`))
      return
    drag?.abort()
    drag = undefined
    const key = frame?.dataset.mediaKeyId
    const image = key
      ? root.querySelector(`${imageSelector}[data-key-id="${CSS.escape(key)}"]`)
      : frame?.nextElementSibling
    const host = image?.querySelector('.hm-media-host') ?? image ?? null
    if (host !== observed) {
      resize.disconnect()
      observed = host
      if (host) {
        resize.observe(host)
        resize.observe(root)
        if (host.parentElement)
          resize.observe(host.parentElement)
      }
    }
    const parent = frame?.offsetParent
    if (!frame || !host || !parent)
      return

    for (const handle of frame.querySelectorAll<HTMLElement>('.media-resize-clamp'))
      handle.addEventListener('pointerdown', start)

    const scale = zoom()
    const box = host.getBoundingClientRect()
    const origin = parent.getBoundingClientRect()
    const layout = {
      left: (box.left - origin.left) / scale - parent.clientLeft + parent.scrollLeft,
      top: (box.top - origin.top) / scale - parent.clientTop + parent.scrollTop,
      width: box.width / scale,
      height: box.height / scale,
    }
    for (const side of ['left', 'top', 'width', 'height'] as const) {
      // 忽略浏览器序列化小数产生的误差，避免反复触发属性观察器。
      const current = Number.parseFloat(frame.style[side])
      if (!Number.isFinite(current) || Math.abs(current - layout[side]) >= 0.01)
        frame.style[side] = `${layout[side]}px`
    }
  }

  function start(event: PointerEvent) {
    const handle = event.currentTarget
    const scale = zoom()
    if (!(handle instanceof HTMLElement) || !handle.closest(`${gripperSelector}--dragging`) || scale === 1 || drag)
      return

    // 插件同时在手柄和窗口监听位移。只将换算后的位移交给手柄一次，
    // 保留插件的比例约束、指针捕获、取消与提交逻辑。
    drag = new AbortController()
    const options = { capture: true, signal: drag.signal }
    const move = (input: MouseEvent) => {
      if (!input.isTrusted || (input instanceof PointerEvent
        ? input.pointerId !== event.pointerId
        : !(input.buttons & 1))) {
        return
      }
      input.preventDefault()
      input.stopImmediatePropagation()
      handle.dispatchEvent(new PointerEvent('pointermove', {
        pointerId: event.pointerId,
        buttons: input.buttons,
        clientX: event.clientX + (input.clientX - event.clientX) / scale,
        clientY: event.clientY + (input.clientY - event.clientY) / scale,
      }))
    }
    window.addEventListener('pointermove', move, options)
    window.addEventListener('mousemove', move, options)
  }

  const mutations = new MutationObserver(align)
  mutations.observe(root, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: [
      'class',
      'style',
      'data-media-key-id',
      'data-key-id',
    ],
  })
  mutations.observe(viewport, {
    attributes: true,
    attributeFilter: ['style'],
  })
  align()
  return () => {
    for (const handle of root.querySelectorAll<HTMLElement>('.media-resize-clamp'))
      handle.removeEventListener('pointerdown', start)
    drag?.abort()
    mutations.disconnect()
    resize.disconnect()
  }
}

/**
 * @description 保持复用的图片视图与缩放控件的标识一致，并在定位到控件后才交给点击锁定处理。
 */
export const MarkdownImageControls = HyperMultimediaKit.extend({
  addExtensions() {
    return (this.parent?.() ?? []).map((extension) => {
      if (extension instanceof Node && extension.name === 'image') {
        return extension.extend({
          addNodeView() {
            const render = this.parent?.()
            if (!render)
              return null

            return (props) => {
              const view = render(props)
              const { dom, update } = view
              if (!(dom instanceof HTMLElement) || !update)
                return view

              view.update = (node, decorations, innerDecorations) => {
                if (!update.call(view, node, decorations, innerDecorations))
                  return false

                // 文档重新载入会分配新的标识，地址不变的图片仍可能复用同一 DOM。
                const keyId: unknown = node.attrs.keyId
                const nextKeyId = typeof keyId === 'string' && keyId
                  ? keyId
                  : undefined
                if (nextKeyId !== dom.dataset.keyId) {
                  if (nextKeyId)
                    dom.dataset.keyId = nextKeyId
                  else
                    delete dom.dataset.keyId
                }
                return true
              }
              return view
            }
          },
        })
      }

      if (extension instanceof Extension && extension.name === 'MediaResizeControls') {
        return extension.extend({
          addProseMirrorPlugins() {
            return (this.parent?.() ?? []).map((plugin) => {
              const click = plugin.props.handleDOMEvents?.click
              if (!click)
                return plugin

              return new Plugin({
                ...plugin.spec,
                props: {
                  ...plugin.spec.props,
                  handleDOMEvents: {
                    ...plugin.spec.props?.handleDOMEvents,
                    click(view, event) {
                      const image = event.target instanceof Element
                        ? event.target.closest<HTMLElement>(imageSelector)
                        : null
                      if (image) {
                        // 扩展会先锁定悬停。定位失败时没有安装负责解锁的监听器。
                        if (resolveMediaNodePos(view, image, 'image') === null)
                          return false
                        const keyId = image.dataset.keyId
                        const linkedGripper = keyId
                          ? view.dom.querySelector(`${gripperSelector}[data-media-key-id="${CSS.escape(keyId)}"]`)
                          : null
                        if (!linkedGripper && !image.previousElementSibling?.matches(gripperSelector))
                          return false
                      }
                      return click.call(plugin, view, event)
                    },
                  },
                },
              })
            })
          },
        })
      }

      return extension
    })
  },
})
