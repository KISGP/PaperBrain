/**
 * @description 拖拽浮层页：置顶透明叠加层的唯一内容——页签 pill。
 * 位置由主进程逐帧推送，1:1 跟随光标（无旋转/无插值——任何动效都会以页签撬动的形式暴露），
 * 因此可以浮出阅读器窗口之外而不被裁切。
 * 样式自给：本页不引全局 themes/index.css（其 ：root { color-scheme } 会触发 Chromium 对
 * 透明窗根画布的不透明填充，叠加层整窗变白），仅加载各主题的 ghost.css；
 * 主题/字体/字号仍走全局初始化（只写 html 属性与内联变量），浮层经自有变量副本与
 * --font-pb 随之切换。
 */

import { initUiTypography } from '@renderer/lib/fonts'
import { initUiMotion } from '@renderer/lib/motion'
import { tabIconSrc } from '@renderer/lib/tabIcon'
import { initUiTheme } from '@renderer/themes/runtime'
import { type ReaderTabIcon } from '@shared/readerTabs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import '@renderer/themes/classic/ghost.css'
import '@renderer/themes/glass/ghost.css'

void initUiTypography()
void initUiTheme()
initUiMotion()

const pill = document.getElementById('pb-pill') as HTMLDivElement

/** 已渲染的 pill 内容键（标题/图标变化时才重建内容） */
let pillKey = ''

window.api.on('ghost-pill', (e) => {
  const p = e.payload
  if (!p) {
    pill.style.display = 'none'
    pillKey = ''
    return
  }
  const key = `${p.titles.join('\u0000')}\u0001${JSON.stringify(p.icons)}`
  if (key !== pillKey) {
    pillKey = key
    renderTitles(p.titles, p.icons)
  }
  pill.style.display = 'flex'
  pill.style.width = `${p.w}px`
  pill.style.transform = `translate(${p.x}px, ${p.y}px)`
})

/**
 * @description 重建 pill 内容：图标 + 双标题并排 + 羽化溢出（与标签条页签同一视觉语言）。
 */
function renderTitles(titles: string[], icons: ReaderTabIcon[]): void {
  pill.replaceChildren()
  titles.forEach((title, i) => {
    if (i > 0) {
      const sep = document.createElement('span')
      sep.className = 'pb-sep'
      pill.appendChild(sep)
    }
    pill.appendChild(buildIcon(icons[i]))
    const span = document.createElement('span')
    span.className = 'pb-title'
    span.textContent = title
    pill.appendChild(span)
  })
}

/**
 * @description 单枚页签图标：命中映射用彩色 SVG，否则回退描边文件图标（本页无 lucide，内联同形 SVG）。
 */
function buildIcon(icon: ReaderTabIcon | undefined): Element {
  const src = icon
    ? tabIconSrc(icon)
    : null
  if (src && typeof src !== 'string') {
    const template = document.createElement('template')
    template.innerHTML = renderToStaticMarkup(createElement(src.component, {
      'width': 16,
      'height': 16,
      'className': 'pb-icon pb-icon-whiteboard',
      'aria-hidden': true,
    }))
    const element = template.content.firstElementChild
    if (element)
      return element
  }
  if (!src || typeof src !== 'string') {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('viewBox', '0 0 24 24')
    svg.setAttribute('aria-hidden', 'true')
    svg.classList.add('pb-icon')
    svg.innerHTML = '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M15 2v5h5"/>'
    return svg
  }
  const img = document.createElement('img')
  img.src = src
  img.alt = ''
  img.draggable = false
  img.classList.add('pb-icon')
  return img
}
