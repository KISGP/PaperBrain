import { type ReactNode } from 'react'
import { ToolbarBackdrop } from './ButtonGroup'

export default function ToolbarGroup({ children }: { children: ReactNode }) {
  return (
    <div className="toolbar-group">
      <ToolbarBackdrop />
      {children}
    </div>
  )
}
