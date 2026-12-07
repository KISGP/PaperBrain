/**
 * @description 分组容器：透明无框，仅承载分节标题下的设置行，靠标题与留白划界。
 */

import type { ReactNode } from 'react'

/**
 * @description 分组容器：无边框、无填充；行以自身内边距分隔，段间靠分节标题与留白区隔。
 */
export default function SectionCard({ children }: { children: ReactNode }) {
  return <div className="mb-2">{children}</div>
}
