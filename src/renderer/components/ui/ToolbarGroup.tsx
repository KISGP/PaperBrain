import { useThemeLayout } from '@renderer/themes/layout'
import { type ReactNode } from 'react'

export function ToolbarBackdrop() {
  return useThemeLayout().toolbarBackdrop
}

export default function ToolbarGroup({ children }: { children: ReactNode }) {
  return (
    <div className="toolbar-group">
      <ToolbarBackdrop />
      {children}
    </div>
  )
}
