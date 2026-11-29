// 面板内空态/提示块：设置页、任务列表、批注清单等卡片式提示的单点实现
// （原 panels.tsx 模块私有 EmptyHint 升级导出；25+ 处手写同构块的收敛落点）。
import { cn } from '@/lib/cn'

/**
 * @description 卡片式空态/提示块。
 * @param text 提示文案。
 * @param action 可选动作钮（如「重试」「去新建」）。
 * @param className 附加样式（覆盖默认内边距等）。
 */
export default function EmptyHint({
  text,
  action,
  className,
}: {
  text: string
  action?: { label: string, onClick: () => void }
  className?: string
}) {
  return (
    <div
      className={cn(
        'rounded-md border border-panel-border bg-panel px-3 py-4 text-sm text-faint',
        className,
      )}
    >
      {text}
      {action
        ? (
            <button
              type="button"
              className="ml-2 cursor-pointer rounded border-0 bg-transparent px-1 text-xs text-accent hover:underline"
              onClick={action.onClick}
            >
              {action.label}
            </button>
          )
        : null}
    </div>
  )
}
