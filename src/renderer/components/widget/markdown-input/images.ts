import { type MediaAction, type MediaActionContext, resolveMediaNodePos } from '@docs.plus/extension-hypermultimedia'
import { markdownImageSourceFromEditor, resolveImageSource } from '@renderer/components/widget/markdown-input/content'
import { logger } from '@renderer/lib/logger'
import { MarkdownImageControls } from '@renderer/lib/markdownImageControls'
import { PASTED_IMAGE_MIME_TO_EXTENSION, pastedImageExtension, relativePastedImagePath } from '@shared/lib/markdownImages'
import { type MdImagePasteMode } from '@shared/types'
import { type AnyExtension } from '@tiptap/core'
import { type Editor } from '@tiptap/react'
import { Maximize2 } from 'lucide-react'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import toast from 'react-hot-toast'

/**
 * @description 剪贴板中的单张图片数据与替代文本。
 */
interface ClipboardImagePayload {
  mimeType: string
  alt: string
  data: Promise<Uint8Array>
}

/**
 * @description 从剪贴板读取图片文件，或读取 HTML 图片携带的 Base64 字节。
 * @param clipboard 剪贴板数据。
 * @returns 第一张栅格图片；剪贴板不含图片字节时返回 null。
 */
function clipboardImagePayload(clipboard: DataTransfer): ClipboardImagePayload | null {
  const html = clipboard.getData('text/html')
  const htmlImage = html
    ? Array.from(new DOMParser().parseFromString(html, 'text/html').images)
        .find(image => image.getAttribute('src')?.startsWith('data:image/'))
    : undefined
  const item = Array.from(clipboard.items)
    .find(entry => entry.kind === 'file' && entry.type.startsWith('image/'))
  const file = item?.getAsFile()
    ?? Array.from(clipboard.files).find(candidate => candidate.type.startsWith('image/'))
  if (file && item) {
    return {
      mimeType: file.type || item.type,
      alt: htmlImage?.getAttribute('alt') ?? '',
      data: file.arrayBuffer().then(buffer => new Uint8Array(buffer)),
    }
  }

  const source = htmlImage?.getAttribute('src')
  if (!source)
    return null
  const match = /^data:(image\/[\w.+-]+);base64,([A-Z\d+/]+={0,2})$/i.exec(source)
  if (!match)
    throw new TypeError('剪贴板图片数据无效')
  const binary = atob(match[2])
  const data = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++)
    data[index] = binary.charCodeAt(index)
  return {
    mimeType: match[1].toLowerCase(),
    alt: htmlImage?.getAttribute('alt') ?? '',
    data: Promise.resolve(data),
  }
}

/**
 * @description 判断剪贴板是否携带图片文件或 HTML 图片节点。
 * @param clipboard 剪贴板数据。
 * @returns 存在图片时为 true。
 */
export function clipboardHasImage(clipboard: DataTransfer): boolean {
  if (Array.from(clipboard.items).some(item => item.kind === 'file' && item.type.startsWith('image/')))
    return true
  const html = clipboard.getData('text/html')
  return !!html && new DOMParser().parseFromString(html, 'text/html').querySelector('img') !== null
}

/**
 * @description 按当前粘贴模式插入剪贴板图片。
 * @param editor 目标编辑器。
 * @param event 粘贴事件。
 * @param context 当前粘贴模式与附件定位信息。
 * @returns 事件包含待保存图片并由此函数接管时为 true。
 * @remarks 保存期间暂时锁定编辑器，确保异步返回后仍使用粘贴时的文档和选区。
 */
export function handlePastedImage(
  editor: Editor,
  event: ClipboardEvent,
  context: {
    imagePasteMode: MdImagePasteMode
    paperId?: string
    documentName?: string
    isStillEditable?: () => boolean
  },
): boolean {
  if (!editor.isEditable || !event.clipboardData)
    return false

  let image: ClipboardImagePayload | null
  try {
    image = clipboardImagePayload(event.clipboardData)
  }
  catch (error) {
    event.preventDefault()
    const message = error instanceof Error
      ? error.message
      : String(error)
    toast.error(`图片读取失败：${message}`)
    return true
  }
  if (!image)
    return false

  event.preventDefault()
  const targetProblem = attachmentImageProblem(image.mimeType, context)
  if (targetProblem) {
    toast.error(targetProblem)
    return true
  }

  const selection = editor.state.selection
  const sourceDocument = editor.state.doc
  const display = imageDisplayAtSelection(editor)
  const wasEditable = editor.isEditable
  editor.setEditable(false, false)
  void image.data
    .then(data => persistEditorImage(data, image.mimeType, context))
    .then((src) => {
      if (editor.isDestroyed)
        return
      if (editor.state.doc !== sourceDocument) {
        editor.setEditable(context.isStillEditable?.() ?? wasEditable, false)
        toast.error('编辑内容已变化，图片已保存到附件但未插入')
        return
      }
      editor.setEditable(context.isStillEditable?.() ?? wasEditable, false)
      const inserted = editor.commands.insertContentAt(
        { from: selection.from, to: selection.to },
        {
          type: 'image',
          attrs: {
            src,
            alt: image.alt,
            display,
            keyId: crypto.randomUUID(),
          },
        },
      )
      if (!inserted)
        toast.error('图片已保存到附件，但未能插入正文')
    })
    .catch((error: unknown) => {
      if (!editor.isDestroyed)
        editor.setEditable(context.isStillEditable?.() ?? wasEditable, false)
      const message = error instanceof Error
        ? error.message
        : String(error)
      logger().warn('[md-image-paste] 保存图片失败', message)
      toast.error(`图片保存失败：${message}`)
    })
  return true
}

/**
 * @description 附件模式下无法写入图片的原因。
 * @param mimeType 图片 MIME 类型。
 * @param context 当前图片写入上下文。
 * @returns 不可写入时的提示文案；可直接写入时返回 null。
 */
function attachmentImageProblem(mimeType: string, context: MarkdownImageContext): string | null {
  if (context.imagePasteMode !== 'attachment')
    return null
  if (!context.paperId)
    return '当前内容无法保存到论文附件'
  if (!pastedImageExtension(mimeType))
    return `附件模式支持 ${supportedAttachmentImageFormats()} 图片`
  return null
}

/**
 * @description 支持保存为附件的图片格式名清单，由 MIME 映射表派生。
 * @returns 以顿号连接、末项用「和」的格式名串。
 */
function supportedAttachmentImageFormats(): string {
  const names = Object.keys(PASTED_IMAGE_MIME_TO_EXTENSION).map(mime => mime.slice('image/'.length).toUpperCase())
  return names.length > 1
    ? `${names.slice(0, -1).join('、')} 和 ${names.at(-1)}`
    : names[0] ?? ''
}

/**
 * @description 把图片字节保存为图片节点地址：附件模式写入 `.assets` 并返回节点 src，Base64 模式返回数据地址。
 * @param data 图片字节。
 * @param mimeType 图片 MIME 类型。
 * @param context 当前图片写入上下文。
 * @returns 可直接写入图片节点的 src。
 * @remarks 粘贴与本地替换共用同一管道，附件模式的校验与失败文案只在此处产生。
 */
async function persistEditorImage(data: Uint8Array, mimeType: string, context: MarkdownImageContext): Promise<string> {
  const problem = attachmentImageProblem(mimeType, context)
  if (problem)
    throw new Error(problem)
  if (context.imagePasteMode === 'attachment') {
    const paperId = context.paperId ?? ''
    const { fileName } = await window.api.savePastedImage(paperId, mimeType, data)
    const relativePath = relativePastedImagePath(context.documentName ?? '', fileName)
    return resolveImageSource(relativePath, paperId, context.documentName ?? '')
  }
  const buffer = new ArrayBuffer(data.byteLength)
  new Uint8Array(buffer).set(data)
  return readBlobAsDataUrl(new Blob([buffer], { type: mimeType }))
}

/**
 * @description 当前 Markdown 编辑器中图片操作使用的附件与粘贴设置。
 */
export interface MarkdownImageContext {
  imagePasteMode: MdImagePasteMode
  paperId?: string
  documentName?: string
  /** 是否允许在此处写入图片；缺省视为允许。 */
  imageEditing?: boolean
}

const imageMediaActionLabels = new Map([
  ['align', '对齐方式'],
  ['caption', '图注'],
  ['view-original', '查看原图'],
  ['download', '下载图片'],
  ['copy', '复制图片'],
  ['delete', '删除图片'],
])

/**
 * @description 根据图片编辑权限配置媒体扩展和工具栏。
 */
export function createHyperMultimediaExtensions(
  getContext: () => MarkdownImageContext,
  imageControlsEnabled = true,
): AnyExtension[] {
  const replaceAction: MediaAction = {
    id: 'replace',
    label: () => '从本地文件替换',
    placement: 'overflow',
    run: context => openLocalImagePicker(context, getContext()),
  }
  const restoreNaturalSizeAction: MediaAction = {
    id: 'restore-natural-size',
    label: () => '恢复原始尺寸',
    icon: () => renderToStaticMarkup(createElement(Maximize2, { size: 16 })),
    placement: 'overflow',
    isVisible: (context) => {
      const image = context.wrapper.querySelector<HTMLImageElement>('img')
      return !!image?.complete && image.naturalWidth > 0 && image.naturalHeight > 0
    },
    run: (context) => {
      const position = resolveMediaNodePos(context.editor.view, context.wrapper, context.nodeType)
      const node = position == null
        ? null
        : context.editor.state.doc.nodeAt(position)
      const image = context.wrapper.querySelector<HTMLImageElement>('img')
      if (position == null || node?.type.name !== 'image' || !image?.naturalWidth || !image.naturalHeight)
        return
      context.editor.view.dispatch(
        context.editor.state.tr.setNodeMarkup(position, undefined, {
          ...node.attrs,
          width: image.naturalWidth,
          height: image.naturalHeight,
        }),
      )
    },
  }
  return [
    MarkdownImageControls.configure({
      Image: {
        inline: true,
        allowBase64: true,
        display: 'block',
        resizeGripper: imageControlsEnabled,
      },
      Audio: false,
      Video: false,
      Youtube: false,
      Vimeo: false,
      SoundCloud: false,
      Spotify: false,
      Loom: false,
      X: false,
      mediaActions: (defaults, { nodeType }) => {
        if (nodeType !== 'image')
          return defaults
        const actions = defaults.map((action): MediaAction => {
          if (action.id === 'replace')
            return replaceAction
          const label = imageMediaActionLabels.get(action.id)
          if (!label)
            return action
          const translatedAction: MediaAction = {
            ...action,
            label: action.id === 'margin'
              ? context => `间距 ${action.label(context)}`
              : () => label,
          }
          if (action.id === 'align' && action.renderSubmenu) {
            translatedAction.renderSubmenu = (context) => {
              const menu = action.renderSubmenu!(context)
              const labels = new Map([
                ['Left', '左对齐'],
                ['Center', '居中'],
                ['Right', '右对齐'],
                ['Wrap left', '文字环绕（左侧）'],
                ['Wrap right', '文字环绕（右侧）'],
              ])
              menu.querySelectorAll<HTMLElement>('.media-toolbar__submenu-item span').forEach((item) => {
                const localized = labels.get(item.textContent ?? '')
                if (localized)
                  item.textContent = localized
              })
              return menu
            }
          }
          return translatedAction
        })
        return [
          ...(getContext().imageEditing === false
            ? actions.filter(action => action.id !== 'replace')
            : actions),
          restoreNaturalSizeAction,
        ]
      },
    }),
  ]
}

function openLocalImagePicker(context: MediaActionContext, imageContext: MarkdownImageContext): void {
  if (imageContext.imageEditing === false) {
    toast.error('此处不支持插入图片')
    return
  }
  const position = resolveMediaNodePos(context.editor.view, context.wrapper, context.nodeType)
  const node = position == null
    ? null
    : context.editor.state.doc.nodeAt(position)
  if (position == null || node?.type.name !== 'image')
    return

  const originalSource = String(node.attrs.src ?? '')
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = 'image/*'
  input.onchange = () => {
    const file = input.files?.[0]
    if (!file)
      return
    void imageFileSource(file, imageContext)
      .then((src) => {
        const currentPosition = resolveMediaNodePos(context.editor.view, context.wrapper, context.nodeType)
        const currentNode = currentPosition == null
          ? null
          : context.editor.state.doc.nodeAt(currentPosition)
        if (currentPosition == null || currentNode?.type.name !== 'image' || currentNode.attrs.src !== originalSource) {
          toast.error('图片已变化，未替换')
          return
        }
        context.editor.view.dispatch(
          context.editor.state.tr.setNodeMarkup(currentPosition, undefined, {
            ...currentNode.attrs,
            src,
          }),
        )
      })
      .catch((error: unknown) => {
        const message = error instanceof Error
          ? error.message
          : String(error)
        logger().warn('[md-image-replace] 替换图片失败', message)
        toast.error(`图片替换失败：${message}`)
      })
  }
  input.click()
}

async function imageFileSource(file: File, context: MarkdownImageContext): Promise<string> {
  if (!file.type.startsWith('image/'))
    throw new TypeError('所选文件不是图片')
  return persistEditorImage(new Uint8Array(await file.arrayBuffer()), file.type, context)
}

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => typeof reader.result === 'string'
      ? resolve(reader.result)
      : reject(new TypeError('图片数据无效'))
    reader.onerror = () => reject(reader.error ?? new Error('读取图片失败'))
    reader.readAsDataURL(blob)
  })
}

function imageDisplayAtSelection(editor: Editor): 'inline' | 'block' {
  const { from, to, $from } = editor.state.selection
  if (!$from.parent.isTextblock)
    return 'block'
  const coversTextblock = from <= $from.start() && to >= $from.end()
  return $from.parent.content.size > 0 && !coversTextblock
    ? 'inline'
    : 'block'
}

/**
 * @description 为加载失败的图片给出可读占位；图片恢复加载后撤销占位标记。
 * @param editor 目标编辑器。
 * @param getContext 当前图片写入上下文访问器。
 * @returns 停止观察的函数。
 * @remarks DOM 变化合并到下一帧统一扫描，避免每次击键都全量查询。
 */
export function installBrokenImagePlaceholders(editor: Editor, getContext: () => MarkdownImageContext): () => void {
  let disposed = false
  let frame = 0
  const update = () => {
    frame = 0
    if (disposed)
      return
    editor.view.dom.querySelectorAll<HTMLElement>('.hm-media-host').forEach((host) => {
      const marked = host.dataset.pbBrokenImagePlaceholder === 'true'
      if (host.dataset.hmLoading !== 'error') {
        if (!marked)
          return
        const message = host.querySelector<HTMLElement>('.hm-loading-shell__message')
        if (message) {
          message.textContent = host.dataset.pbBrokenImageOriginal ?? ''
          message.removeAttribute('aria-label')
        }
        delete host.dataset.pbBrokenImageOriginal
        delete host.dataset.pbBrokenImagePlaceholder
        host.removeAttribute('aria-label')
        return
      }
      if (marked)
        return
      const image = host.querySelector<HTMLImageElement>('img')
      const message = host.querySelector<HTMLElement>('.hm-loading-shell__message')
      if (!image || !message)
        return
      const rawSource = image.getAttribute('src') ?? ''
      const source = markdownImageSourceFromEditor(
        rawSource,
        getContext().paperId ?? '',
        getContext().documentName ?? '',
      )
      const label = rawSource.startsWith('data:')
        ? image.getAttribute('alt') || 'Base64 图片'
        : source
      const text = `找不到“${label}”。`
      host.dataset.pbBrokenImageOriginal = message.textContent ?? ''
      message.textContent = text
      message.setAttribute('aria-label', text)
      const body = host.querySelector('.hm-loading-shell__body')
      body?.querySelectorAll(':scope > :not(.hm-loading-shell__message)').forEach(element => element.remove())
      host.querySelector('.hm-loading-shell__shimmer')?.remove()
      host.setAttribute('aria-label', text)
      host.dataset.pbBrokenImagePlaceholder = 'true'
    })
  }
  const schedule = () => {
    if (disposed || frame)
      return
    frame = requestAnimationFrame(update)
  }
  const observer = new MutationObserver(schedule)
  observer.observe(editor.view.dom, {
    attributes: true,
    attributeFilter: ['data-hm-loading'],
    childList: true,
    subtree: true,
  })
  update()
  return () => {
    disposed = true
    observer.disconnect()
    if (frame)
      cancelAnimationFrame(frame)
  }
}
