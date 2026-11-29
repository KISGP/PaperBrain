// 表单输入统一外观；宽度由调用方通过 className 指定。

/**
 * @description 输入框统一外观类：与字段同高同边框，悬停描边过渡、聚焦 accent 描边。
 */
export const FIELD_CLS
  = 'h-8 rounded-md border border-chipborder bg-panel px-2.5 text-base text-text outline-none transition-colors placeholder:text-faint hover:border-accent-line focus:border-accent'

/**
 * @description 大字段外观（新增论文弹窗系）：h-9 高、panel-border 边，其余同 FIELD_CLS。
 */
export const FIELD_LG_CLS
  = 'h-9 rounded-md border border-panel-border bg-panel px-3 text-base text-text outline-none transition-colors placeholder:text-faint hover:border-accent-line focus:border-accent'

/**
 * @description 行内就地编辑输入（列表行/标注清单内嵌）：accent 边、贴行紧凑。
 * @remarks 5 处手写的收敛点（bg 统一为 panel——原 GroupView 一处 bg-win 漂移一并归正）。
 */
export const INLINE_INPUT_CLS
  = 'rounded border border-accent bg-panel px-1 py-0.5 text-base text-text outline-none'

/**
 * @description 属性卡字段外观（无边框）：透明底，悬停/聚焦以底色提示可编辑区，供属性行值列使用。
 */
export const PROP_FIELD_CLS
  = 'w-full rounded bg-transparent px-2 py-1.5 text-base text-text outline-none transition-colors placeholder:text-faint hover:bg-hover focus:bg-chipbg'
