/**
 * @description 设置页排版原语：设置行、分节标题与详情字段行；通用原语（开关/分段/图标钮/分组容器/说明气泡/输入外观）在 components/ui。
 */

import InfoTip from '@renderer/components/ui/InfoTip'
import { Input } from '@renderer/components/ui/Input'
import { cn } from '@renderer/lib/cn'
import { type ReactNode } from 'react'

/**
 * @description 详情字段行：左标签右输入，标签宽固定跨行对齐（展开详情编辑区用）。
 */
export function DetailField({
  label,
  labelWidth = 'w-16',
  className,
  ...input
}: {
  label: string
  /** 标签列宽（含长文案标签如 AccessKey Secret 时加宽）。 */
  labelWidth?: string
  className?: string
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'size'>) {
  return (
    <div className={cn('flex items-center gap-3 py-1.5', className)}>
      <span className={cn(labelWidth, 'flex-none text-sm text-muted')}>{label}</span>
      <Input {...input} className="min-w-0 flex-1" />
    </div>
  )
}

/**
 * @description 设置行：左列「标签 + 说明ⓘ」，右列控件；说明不进正文，只在气泡里显示。
 */
export function SettingRow({
  label,
  description,
  note,
  control,
}: {
  label: ReactNode
  description?: ReactNode
  /** 交互态反馈（录制提示、键位冲突），需要即时可见，直接显示在标签下方。 */
  note?: ReactNode
  control?: ReactNode
}) {
  return (
    <div className="flex items-center gap-6 py-3.5">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 text-md text-text">
          <span className="truncate">{label}</span>
          {description
            ? <InfoTip content={description} />
            : null}
        </div>
        {note
          ? <div className="mt-1 text-sm leading-normal text-muted">{note}</div>
          : null}
      </div>
      {control
        ? (
            <div className="flex w-55 flex-none items-center justify-end gap-2">{control}</div>
          )
        : null}
    </div>
  )
}

/**
 * @description 分节标题：较大的段标题，右侧接一条发丝线把段落内容与标题分隔；可选右侧操作。
 */
export function GroupCaption({
  children,
  action,
}: {
  children: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="mt-10 mb-1 flex items-center gap-3 first:mt-0">
      <span className="flex-none text-lg font-semibold text-text">{children}</span>
      <span className="h-px flex-1 bg-hairline" aria-hidden />
      {action
        ? <span className="flex-none">{action}</span>
        : null}
    </div>
  )
}
