/**
 * @description Agent 消息流中的系统提示与错误提示。
 */

import { Marker, MarkerContent, MarkerIcon } from '@renderer/components/ui/marker'
import { cn } from '@renderer/lib/cn'
import { chatNotice as skin } from '@renderer/themes/parts/agent'
import { CircleAlert, Info } from 'lucide-react'

export function ChatNotice({ kind, text }: { kind: 'system' | 'error', text: string }) {
  return (
    <Marker className={cn(
      'items-start select-text',
      skin.Marker,
      kind === 'error'
        ? skin.Marker2
        : skin.Marker3,
    )}
    >
      <MarkerIcon className={skin.MarkerIcon}>
        {kind === 'error'
          ? <CircleAlert size={14} />
          : <Info size={14} />}
      </MarkerIcon>
      <MarkerContent className="wrap-break-word whitespace-pre-wrap">{text}</MarkerContent>
    </Marker>
  )
}
