/**
 * @description 云文档上传提示的宽度限制。
 */

export const CLOUD_DOCS_UPLOAD_TOAST_CLS = 'w-sm max-w-[calc(100vw-2rem)]'

/**
 * @description 云文档页面内容的内边距与工具栏间距。
 */
export const CLOUD_DOCS_BODY_CLS = 'flex min-h-0 min-w-0 flex-1 flex-col gap-3 px-5 pt-4 pb-5'

/**
 * @description 云文档列表滚动面板及其内容高度。
 */
export const CLOUD_DOCS_LIST_CLS = 'min-h-0 min-w-0 flex-1 rounded-lg border border-hairline bg-panel [&_[data-radix-scroll-area-viewport]>div]:flex! [&_[data-radix-scroll-area-viewport]>div]:min-h-full'

/**
 * @description 云文档操作按钮的键盘焦点外观。
 */
export const CLOUD_DOCS_FOCUS_CLS = 'focus-visible:ring-2 focus-visible:ring-accent-line focus-visible:ring-inset'

/**
 * @description 云文档文件行的布局与整体悬停区域。
 */
export const CLOUD_DOCS_ROW_CLS = 'group/entry flex min-w-0 items-center gap-1 rounded-md px-1 hover:bg-hover'

/**
 * @description 云文档文件行中打开文件或文件夹的按钮外观。
 */
export const CLOUD_DOCS_ROW_BUTTON_CLS = `min-w-0 flex-1 justify-start text-text hover:bg-transparent ${CLOUD_DOCS_FOCUS_CLS}`
