import BrandIcon from '@renderer/components/ui/BrandIcon'
import { GroupCaption } from '@renderer/features/settings/ui'
import { cn } from '@renderer/lib/cn'
import { type SvgIconSource } from '@renderer/lib/svgIcon'
import { LoaderCircle } from 'lucide-react'
import { type ReactNode } from 'react'

const ACCOUNT_STATUS = {
  loading: { label: '读取中', tone: 'text-muted' },
  error: { label: '状态读取失败', tone: 'text-danger-text' },
  connected: { label: '已授权', tone: 'text-green' },
  waiting: { label: '等待授权', tone: 'text-accent' },
  disconnected: { label: '未授权', tone: 'text-muted' },
} as const

/**
 * @description 云文档账号卡片的授权显示状态。
 */
export type CloudDocsAccountState = keyof typeof ACCOUNT_STATUS

export default function CloudDocsAccountCard({
  provider,
  icon,
  title,
  state,
  description,
  actions,
  children,
}: {
  provider: string
  icon: SvgIconSource
  title: string
  state: CloudDocsAccountState
  description?: ReactNode
  actions?: ReactNode
  children?: ReactNode
}) {
  const status = ACCOUNT_STATUS[state]

  return (
    <>
      <GroupCaption>
        <span className="inline-flex items-center gap-2">
          <BrandIcon source={icon} className="size-4 object-contain" />
          {provider}
        </span>
      </GroupCaption>
      <section className="@container overflow-hidden rounded-lg border border-panel-border bg-panel" aria-label={`${provider}连接`}>
        <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3.5 gap-y-2 px-4 py-3.5 @min-[27rem]:grid-cols-[auto_minmax(0,1fr)_auto]">
          <span className="grid size-10 place-items-center rounded-md bg-panel-soft">
            <BrandIcon source={icon} className="size-5 object-contain" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-md text-text">
              <span className="min-w-0 truncate" title={title}>{title}</span>
              <span aria-live="polite" className={cn('inline-flex items-center gap-1.5 text-sm font-normal', status.tone)}>
                {state === 'loading'
                  ? <LoaderCircle aria-hidden="true" className="size-3.5 animate-spin" />
                  : <span aria-hidden="true" className="size-1.25 rounded-full bg-current" />}
                {status.label}
              </span>
            </div>
            {description
              ? <div className="mt-0.5 text-sm leading-5 wrap-anywhere text-muted">{description}</div>
              : null}
          </div>
          {actions
            ? <div className="col-start-2 flex flex-wrap items-center gap-2 @min-[27rem]:col-start-auto @min-[27rem]:justify-end">{actions}</div>
            : null}
        </div>
        {children}
      </section>
    </>
  )
}
