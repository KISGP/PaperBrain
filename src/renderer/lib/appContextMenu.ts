/**
 * @description 自定义右键菜单（纯工具项）：
 * document 捕获 contextmenu（bubble 段——React 领域菜单如批注色板先 preventDefault，此处跳过）→
 * 汇总各工具 provider 的追加项；仅当存在工具项时 preventDefault 并弹菜单，其余右键不拦（Electron
 * 默认无菜单，即无反应）。外部网页（预览子视图无 preload，加载任意 http）不经此模块。
 */

import { MENU_SEPARATOR_CLS } from '@renderer/styles/menu'

/**
 * @description 菜单项：可点项或分隔线。
 */
export type ContextMenuItem
  = | { label: string, enabled?: boolean, onSelect: () => void }
    | 'separator'

/**
 * @description 菜单构建上下文。
 */
export interface ContextMenuContext {
  /** 右键时刻的选中文本（未选中为空串） */
  selectionText: string
}

/**
 * @description 菜单项提供器：返回本场景的工具项；空数组表示本场景无菜单。
 */
type MenuProvider = (ctx: ContextMenuContext) => ContextMenuItem[]

const providers: MenuProvider[] = []

/**
 * @description 注册菜单项提供器（工具在其宿主窗口调用，返回退订函数）。
 * @param provider 提供器（菜单每次打开时以当前上下文调用）。
 * @returns 退订函数。
 */
export function registerContextMenuItems(provider: MenuProvider): () => void {
  providers.push(provider)
  return () => {
    const i = providers.indexOf(provider)
    if (i >= 0)
      providers.splice(i, 1)
  }
}

/**
 * @description 关闭当前打开的菜单（移除 DOM 与全局监听）。
 */
function closeMenu(): void {
  document.getElementById('pb-context-menu')?.remove()
  document.removeEventListener('keydown', onKeydown, true)
}

/**
 * @description Escape 关闭（capture 段优先于页面快捷键）。
 */
function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    e.stopPropagation()
    closeMenu()
  }
}

/**
 * @description 打开菜单：固定定位 + 视口夹紧；点任意处/右键/Escape 关闭。
 */
function openMenu(x: number, y: number, items: ContextMenuItem[]): void {
  closeMenu()
  const root = document.createElement('div')
  root.id = 'pb-context-menu'
  root.className = 'fixed inset-0 z-80'
  root.onmousedown = () => closeMenu()
  root.oncontextmenu = (e) => {
    e.preventDefault()
    closeMenu()
  }
  const panel = document.createElement('div')
  panel.className = 'absolute min-w-[8.5rem] rounded-md border border-panel-border bg-chipbg p-1 text-sm shadow-pb-float'
  for (const item of items) {
    if (item === 'separator') {
      const sep = document.createElement('div')
      sep.className = MENU_SEPARATOR_CLS
      panel.appendChild(sep)
      continue
    }
    const btn = document.createElement('button')
    btn.type = 'button'
    const enabled = item.enabled !== false
    btn.className
      = `flex w-full items-center rounded px-2.5 py-1.5 text-left text-sm ${
        enabled
          ? 'cursor-pointer text-muted hover:bg-hover hover:text-text'
          : 'cursor-default text-faint opacity-50'}`
    btn.textContent = item.label
    btn.onmousedown = e => e.stopPropagation()
    btn.onclick = () => {
      closeMenu()
      if (enabled)
        item.onSelect()
    }
    panel.appendChild(btn)
  }
  root.appendChild(panel)
  document.body.appendChild(root)
  // 渲染后按实际尺寸夹紧（右/下缘留 8px）
  const w = panel.offsetWidth
  const h = panel.offsetHeight
  panel.style.left = `${Math.max(8, Math.min(x, window.innerWidth - w - 8))}px`
  panel.style.top = `${Math.max(8, Math.min(y, window.innerHeight - h - 8))}px`
  document.addEventListener('keydown', onKeydown, true)
}

/**
 * @description 安装自定义右键菜单（各窗口入口调用一次；领域菜单以 preventDefault 优先）。
 */
export function installAppContextMenu(): void {
  document.addEventListener('contextmenu', (e) => {
    if (e.defaultPrevented)
      return
    const selectionText = window.getSelection()?.toString() ?? ''
    const items = providers.flatMap(p => p({ selectionText }))
    // 无工具项不弹（Electron 默认无菜单，右键无反应）
    if (items.length === 0)
      return
    e.preventDefault()
    openMenu(e.clientX, e.clientY, items)
  })
}
