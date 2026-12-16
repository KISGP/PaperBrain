import { attachTooltip, createHyperlinkPopover, editHyperlinkPopover, Hyperlink, type PreviewHyperlinkOptions, previewHyperlinkPopover } from '@docs.plus/extension-hyperlink'
import { isMediaUrl } from '@docs.plus/extension-hypermultimedia'
import { logger } from '@renderer/lib/logger'
import { paperIdFromReference } from '@shared/lib/paperReference'
import { type Editor } from '@tiptap/react'
import { ExternalLink } from 'lucide-react'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

// Hyperlink 在捕获阶段阻止默认导航，ProseMirror 会在首个 click 处理器后停止分发。
/**
 * @description 在链接扩展接管点击前滚动到编辑器内的脚注。
 */
export function handleFootnoteClick(event: React.MouseEvent<HTMLDivElement>) {
  if (!(event.target instanceof Element))
    return
  const href = event.target.closest('a')?.getAttribute('href')
  if (!href?.startsWith('#fn-'))
    return
  event.preventDefault()
  event.stopPropagation()
  event.currentTarget.querySelector(`#${CSS.escape(href.slice(1))}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
}

function linkIcon({ href }: { href: string }) {
  let url: URL
  try {
    url = new URL(href)
  }
  catch {
    return null
  }
  if (!['https:', 'http:'].includes(url.protocol))
    return null
  const icon = document.createElement('img')
  icon.alt = ''
  icon.hidden = true
  icon.onload = () => {
    icon.hidden = false
  }
  void window.api.linkIcon(url.origin).then((src) => {
    if (src)
      icon.src = src
  }).catch((error: unknown) => logger().warn('[md-link] 获取徽标失败', error))
  return icon
}

async function fetchLinkPreview(href: string, cover: boolean) {
  try {
    return await window.api.linkPreview(href, cover)
  }
  catch (error) {
    logger().warn('[md-link] 获取网页信息失败', error)
    return null
  }
}

function previewHyperlinkWithBrowser(options: PreviewHyperlinkOptions): HTMLElement {
  const popover = previewHyperlinkPopover(options)
  const link = popover.querySelector<HTMLAnchorElement>('a[href]')
  const href = link?.getAttribute('href')
  if (!link || !href || !/^https?:\/\//i.test(href))
    return popover

  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'open-browser'
  button.setAttribute('aria-label', '在默认浏览器中打开')
  const iconTemplate = document.createElement('template')
  iconTemplate.innerHTML = renderToStaticMarkup(createElement(ExternalLink, { size: 18 }))
  const icon = iconTemplate.content.firstElementChild
  if (icon) {
    icon.setAttribute('aria-hidden', 'true')
    button.append(icon)
  }
  attachTooltip(button, '在默认浏览器中打开')
  button.addEventListener('click', () => {
    void window.api.openExternal(href).catch((error: unknown) => {
      logger().warn('[md-link] 无法在默认浏览器中打开', error)
    })
  })
  link.after(button)
  return popover
}

/**
 * @description 配置链接预览、粘贴标题和外部导航。
 */
export function createMarkdownHyperlink(getEditor: () => Editor | null) {
  return Hyperlink.extend({
    parseMarkdown(token, helpers) {
      if (typeof token.href !== 'string' || !paperIdFromReference(token.href))
        return this.parent!(token, helpers)
      // 题名中的美元符号属于原文，公式节点再次序列化时会丢失链接标记。
      const tokens = (token.tokens ?? []).map(child => child.type === 'math_inline'
        ? { type: 'text', raw: child.raw, text: child.raw }
        : child)
      return this.parent!({ ...token, tokens }, helpers)
    },
  }).configure({
    linkIcon,
    hovercard: {
      siteIcon: linkIcon,
      shouldShow: ({ href }) => /^https?:\/\//i.test(href),
      fetchMetadata: async ({ href }) => {
        const preview = await fetchLinkPreview(href, true)
        if (preview?.title)
          return preview
        let title: string
        try {
          title = new URL(href).hostname
        }
        catch {
          title = href
        }
        return {
          title: title || href,
          description: '网页信息暂时无法读取',
        }
      },
    },
    pasteTitle: {
      shouldFetch: ({ href, editor }) => /^https?:\/\//i.test(href)
        && !isMediaUrl(href) && !editor.isActive('inlineCode') && !editor.isActive('codeBlock'),
      fetchTitle: async ({ href, signal }) => {
        const page = await fetchLinkPreview(href, false)
        return signal.aborted
          ? null
          : page?.title ?? null
      },
    },
    popovers: {
      createHyperlink: createHyperlinkPopover,
      editHyperlink: editHyperlinkPopover,
      previewHyperlink: previewHyperlinkWithBrowser,
    },
    shouldAutoLink: (url) => {
      const marks = getEditor()?.state.selection.$from.marks() ?? []
      return !isMediaUrl(url) && !marks.some(mark => mark.type.name === 'inlineCode')
    },
    navigate: (href) => {
      void window.api.openExternal(href).catch((error: unknown) => {
        logger().warn('[md-link] 无法打开链接', error)
      })
    },
  })
}
