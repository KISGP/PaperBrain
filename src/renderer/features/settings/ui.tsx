/**
 * @description 设置页排版原语：设置行、分节标题与详情字段行；通用原语（开关/分段/图标钮/分组容器/说明气泡/输入外观）在 components/ui。
 */

import InfoTip from '@renderer/components/ui/InfoTip'
import { Input } from '@renderer/components/ui/Input'
import { cn } from '@renderer/lib/cn'
import { ui as skin } from '@renderer/themes/parts/settings'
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
    <div className={cn(`flex items-center ${skin.container}`, className)}>
      <span className={cn(labelWidth, `flex-none ${skin.secondary}`)}>{label}</span>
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
    <div className={cn('flex items-center', skin.container2)}>
      <div className="min-w-0 flex-1">
        <div className={cn('flex items-center', skin.container3)}>
          <span className={skin.label}>{label}</span>
          {description
            ? <InfoTip content={description} />
            : null}
        </div>
        {note
          ? <div className={skin.secondary2}>{note}</div>
          : null}
      </div>
      {control
        ? (
            <div className={cn('flex w-55 flex-none items-center justify-end', skin.container4)}>{control}</div>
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
    <div className={cn('flex items-center', skin.container5)}>
      <span className={cn('flex-none', skin.heading)}>{children}</span>
      <span className={cn('h-px flex-1', skin.spanBgHairline)} aria-hidden />
      {action
        ? <span className="flex-none">{action}</span>
        : null}
    </div>
  )
}
