/**
 * @description 菜单视觉契约：radix DropdownMenu/ContextMenu 与手写 portal 浮层共用一套面板/条目/
 * 分隔线外观，替代四套并存的自写样式串。z 层级由消费方按 OVERLAY_Z 登记。
 * 菜单内容面板：任意浮层菜单的容器外观（radix Content.className / 手写浮层同源）。
 */

export const MENU_PANEL_CLS
  = 'z-50 min-w-[9.25rem] rounded-md border border-panel-border bg-panel p-1 text-sm text-text shadow-pb-float'

/**
 * @description 菜单条目外观：radix 系（含 data-[highlighted] 键盘态）与手写按钮系共用。
 * @param active 是否选中态（aria-pressed / aria-checked 的视觉反馈）。
 * @returns className 串。
 */
export function menuItemCls(active: boolean): string {
  return (
    `flex w-full cursor-pointer select-none items-center gap-2 rounded px-2 py-1.5 text-left text-xs outline-none border-0 bg-transparent text-muted data-[highlighted]:bg-hover data-[highlighted]:text-text ${
      active ? 'bg-active text-text' : 'hover:bg-hover hover:text-text'}`
  )
}

/** 菜单分隔线：条目分组界（与 Divider 组件同视觉，此常量供 radix Item 类消费）。 */
export const MENU_SEPARATOR_CLS = 'my-1 h-px bg-hairline'
