import { type ReactNode, useLayoutEffect, useRef, useState } from 'react'

const GROUP_SIZE = 16

function RowGroup({ initial, pinned, estimate, render }: {
  initial: boolean
  pinned: boolean
  estimate: number
  render: () => ReactNode
}) {
  const ref = useRef<HTMLLIElement>(null)
  const [visible, setVisible] = useState(initial)
  const [height, setHeight] = useState(estimate)
  const [focused, setFocused] = useState(false)
  const mounted = pinned || visible || focused
  useLayoutEffect(() => {
    const element = ref.current!
    let root = element.parentElement
    while (root && !/auto|scroll/.test(getComputedStyle(root).overflowY))
      root = root.parentElement
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), {
      root,
      rootMargin: '640px 0px',
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    if (!mounted)
      return
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.height)
        setHeight(entry.contentRect.height)
    })
    observer.observe(ref.current!)
    return () => observer.disconnect()
  }, [mounted])
  return (
    <li
      ref={ref}
      role="presentation"
      style={mounted
        ? undefined
        : { height }}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={() => setFocused(false)}
    >
      {mounted
        ? <ul role="presentation" className="flex flex-col">{render()}</ul>
        : null}
    </li>
  )
}

export function VirtualRows<T>({ items, rowHeight, keep, children }: {
  items: T[]
  rowHeight: number
  keep: (item: T) => boolean
  children: (item: T) => ReactNode
}) {
  if (items.length <= GROUP_SIZE)
    return items.map(children)
  const groups: ReactNode[] = []
  for (let start = 0; start < items.length; start += GROUP_SIZE) {
    const rows = items.slice(start, start + GROUP_SIZE)
    groups.push(
      <RowGroup
        key={start}
        initial={start === 0}
        estimate={rows.length * rowHeight}
        pinned={rows.some(keep)}
        render={() => rows.map(children)}
      />,
    )
  }
  return groups
}
