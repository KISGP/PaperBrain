// 拖拽浮层页：置顶透明叠加层的唯一内容——页签 pill（+ 拖出预览态下的缩略图预览卡）。
// 位置由主进程逐帧推送，1:1 跟随光标（无旋转/无插值——任何动效都会以页签撬动的形式暴露），
// 因此可以浮出阅读器窗口之外而不被裁切。
// 样式自给：本页不引全局 styles/index.css（其 ：root { color-scheme } 会触发 Chromium 对
// 透明窗根画布的不透明填充，叠加层整窗变白），元素样式全部内联在 ghost.html；
// 主题/字体/字号仍走全局初始化（只写 html 属性与内联变量），浮层经自有变量副本与
// --font-pb 随之切换。
import type { ReaderTabIcon } from '@shared/readerTabs'
import { initUiTypography } from '@/lib/fonts'
import { initUiMotion } from '@/lib/motion'
import { tabIconSrc } from '@/lib/tabIcon'
import { initUiTheme } from '@/lib/theme'

void initUiTypography()
void initUiTheme()
initUiMotion()

const pill = document.getElementById('pb-pill') as HTMLDivElement
const card = document.getElementById('pb-card') as HTMLDivElement
const thumb = document.getElementById('pb-thumb') as HTMLImageElement

/** 已渲染的 pill 内容键（标题/图标变化时才重建内容） */
let pillKey = ''

window.api.on('ghost-pill', (e) => {
  const p = e.payload
  if (!p) {
    pill.style.display = 'none'
    card.style.display = 'none'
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
  if (card.style.display === 'block')
    card.style.transform = `translate(${p.x}px, ${p.y + 40}px)`
})

window.api.on('ghost-preview', (e) => {
  const pl = e.payload
  const img = typeof pl.img === 'string' && pl.img.length > 0
    ? pl.img
    : null
  if (!img) {
    card.style.display = 'none'
    return
  }
  if (thumb.getAttribute('src') !== img)
    thumb.src = img
  card.style.display = 'block'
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
  if (!src) {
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
