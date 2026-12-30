/**
 * @description 基础输入框：全部文本字段的唯一外观来源，Select 触发器与 SearchField 外壳同源取 inputVariants。
 * size 六档：field 设置页与弹窗常规字段 / lg 新增论文弹窗系大字段 / inline 列表行与清单内就地编辑 /
 * prop 属性卡值列（无边框）/ bare 容器承担边框时的内嵌输入（输入卡、带图标外壳内）/
 * underline 选择器与名称输入的下划线形态（仅一条下框线，无图标）。
 */

import type * as React from 'react'
import { cn } from '@renderer/lib/cn'
import { Input as skin } from '@renderer/themes/parts/components'
import { cva, type VariantProps } from 'class-variance-authority'

const inputVariants = cva(
  `w-full min-w-0 disabled:pointer-events-none disabled:cursor-not-allowed ${skin.inputVariants}`,
  {
    variants: {
      size: {
        field: `h-(--control-height) ${skin.field}`,
        lg: `h-(--control-height-lg) ${skin.lg}`,
        inline: skin.inline,
        prop: skin.prop,
        bare: `h-auto ${skin.bare}`,
        underline: skin.underline,
      },
    },
    defaultVariants: {
      size: 'field',
    },
  },
)

function Input({
  className,
  size = 'field',
  type,
  ...props
}: Omit<React.ComponentProps<'input'>, 'size'> & VariantProps<typeof inputVariants>) {
  return (
    <input
      type={type}
      data-slot="input"
      data-size={size}
      // 单行输入行高压到字号本身：分数缩放下文字行框不触下边框；组件层添加，共享档保持多行 Textarea 的行距
      className={cn(skin.input, inputVariants({ size }), className)}
      {...props}
    />
  )
}

export { Input, inputVariants }
