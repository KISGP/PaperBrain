import { useLayoutEffect, useState } from 'react'
import GlassBackdrop from './GlassBackdrop'

// 普通部件直接使用 glass:surface-<预设>。共用结构、第三方菜单和随布局切换的宿主在这里适配。
const prefix = 'glass:surface-'
const adapters = {
  menu: ['.pb-menu', '[data-radix-popper-content-wrapper] > [role="menu"]'],
  toolbar: [
    '.glass-backdrop',
    '.session-tools',
    '.library-actions',
    '.wordbook-create > button',
    '.feed-actions',
    '.latex-tools',
    '.markdown-tools',
  ],
  panel: [
    '.agent-window-content',
    '.canvas-tools',
    '.pdf-sidebar',
    '.document-nav',
    '.latex-navigation[data-collapsed="false"]',
  ],
  rail: [
    '.workspace-rail[data-collapsed="false"]',
    '.workspace-rail[data-collapsed="true"] :is(.rail-navigation, .rail-footer)',
  ],
}
const rules = Object.entries(adapters).map(([name, selectors]) => ({
  name,
  selector: selectors.join(','),
}))
const surfaces = [
  `[class*="${prefix}"]`,
  ...rules.map(rule => rule.selector),
].join(',')

function presetFor(host: HTMLElement) {
  if (host.className.includes(prefix)) {
    for (const token of host.classList) {
      if (token.startsWith(prefix))
        return token.slice(prefix.length)
    }
  }
  return rules.find(rule => host.matches(rule.selector))?.name
}

function observeSurfaces(onChange: (hosts: Map<HTMLElement, number>) => void) {
  const active = new Map<HTMLElement, number>()
  let next = 0
  function sync(element: Element) {
    if (!(element instanceof HTMLElement))
      return
    const preset = element.isConnected && presetFor(element)
    if (!preset) {
      if (active.delete(element))
        delete element.dataset.glassSurface
    }
    else if (!active.has(element) || element.dataset.glassSurface !== preset) {
      element.dataset.glassSurface = preset
      // 预设可能只改变圆角，不触发尺寸观察器。
      active.set(element, ++next)
    }
  }
  function scan(node: Element) {
    if (node.matches(surfaces))
      sync(node)
    if (node.childElementCount)
      node.querySelectorAll(surfaces).forEach(sync)
  }
  scan(document.body)
  onChange(new Map(active))

  // 类名更新只检查宿主自身，避免虚拟列表滚动时反复扫描子树。
  const observer = new MutationObserver((records) => {
    const previous = next
    const size = active.size
    let removed = false
    for (const record of records) {
      if (record.attributeName === 'class' && record.target instanceof HTMLElement) {
        const host = record.target
        if (active.has(host) || host.matches(surfaces))
          sync(host)
      }
      else if (record.type === 'attributes' && record.target instanceof HTMLElement) {
        scan(record.target)
        removed = true
      }
      else {
        for (const node of record.addedNodes) {
          if (node instanceof HTMLElement)
            scan(node)
        }
        removed ||= record.removedNodes.length > 0
      }
    }
    if (removed) {
      for (const host of active.keys()) {
        if (!host.isConnected || !host.matches(surfaces))
          sync(host)
      }
    }
    if (previous !== next || size !== active.size)
      onChange(new Map(active))
  })
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributeFilter: ['class', 'data-collapsed'],
  })
  return () => {
    observer.disconnect()
    for (const host of active.keys())
      delete host.dataset.glassSurface
  }
}

export default function GlassSurfaces() {
  const [hosts, setHosts] = useState(() => new Map<HTMLElement, number>())
  useLayoutEffect(() => observeSurfaces(setHosts), [])

  return (
    <svg aria-hidden="true" className="pointer-events-none absolute size-0">
      <defs>
        {Array.from(hosts, ([host, key]) => <GlassBackdrop key={key} host={host} />)}
      </defs>
    </svg>
  )
}
