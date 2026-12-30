import BrandIcon from '@renderer/components/ui/BrandIcon'
import { GroupCaption } from '@renderer/features/settings/ui'
import { cn } from '@renderer/lib/cn'
import { type SvgIconSource } from '@renderer/lib/svgIcon'
import { CloudDocsAccountCard as skin } from '@renderer/themes/parts/cloudDocs'
import { LoaderCircle } from 'lucide-react'
import { type ReactNode } from 'react'

const ACCOUNT_STATUS = {
  loading: { label: '读取中', tone: skin.tone },
  error: { label: '状态读取失败', tone: skin.tone2 },
  connected: { label: '已授权', tone: skin.tone3 },
  waiting: { label: '等待授权', tone: skin.tone4 },
  disconnected: { label: '未授权', tone: skin.tone },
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
        <span className={cn('inline-flex items-center', skin.label)}>
          <BrandIcon source={icon} className={cn('object-contain', skin.BrandIcon)} />
          {provider}
        </span>
      </GroupCaption>
      <section className={cn('@container overflow-hidden', skin.sectionRoundedLg)} aria-label={`${provider}连接`}>
        <div className={cn('grid grid-cols-[auto_minmax(0,1fr)] items-center @min-[27rem]:grid-cols-[auto_minmax(0,1fr)_auto]', skin.container)}>
          <span className={cn('grid place-items-center', skin.label2)}>
            <BrandIcon source={icon} className={cn('object-contain', skin.BrandIcon2)} />
          </span>
          <div className="min-w-0">
            <div className={cn('flex flex-wrap items-center', skin.container2)}>
              <span className={cn('min-w-0', skin.label3)} title={title}>{title}</span>
              <span aria-live="polite" className={cn(`inline-flex items-center ${skin.spanFontNormal}`, status.tone)}>
                {state === 'loading'
                  ? <LoaderCircle aria-hidden="true" className={skin.LoaderCircle} />
                  : <span aria-hidden="true" className={skin.label4} />}
                {status.label}
              </span>
            </div>
            {description
              ? <div className={cn('wrap-anywhere', skin.secondary)}>{description}</div>
              : null}
          </div>
          {actions
            ? <div className={cn('col-start-2 flex flex-wrap items-center @min-[27rem]:col-start-auto @min-[27rem]:justify-end', skin.container3)}>{actions}</div>
            : null}
        </div>
        {children}
      </section>
    </>
  )
}
