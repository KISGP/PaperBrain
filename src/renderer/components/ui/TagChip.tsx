import { Button } from '@renderer/components/ui/Button'
import { cn } from '@renderer/lib/cn'
import { tagPathIn } from '@shared/lib/paperOrder'
import { effectiveTagColor, tagChipFace } from '@shared/lib/tagColor'
import { type Tag } from '@shared/types'
import { X } from 'lucide-react'

interface TagChipProps {
  tag: Tag
  // 标签索引（buildTagIndex 产物）：全路径与有效色用
  tagIndex: Map<string, Tag>
  // 显示移除按钮；仅用户可移除的挂载传 true
  removable?: boolean
  // 移除按钮的可访问名称与悬停提示
  removeLabel?: string
  removeDisabled?: boolean
  onRemove?: () => void
  className?: string
}

function TagChip({ tag, tagIndex, removable = false, removeLabel, removeDisabled = false, onRemove, className }: TagChipProps) {
  const path = tagPathIn(tagIndex, tag.id)
  // 叶名的起点 = 最后一个「 / 」之后；父段弱色、分隔符更弱，父链只用于区分同名标签。
  const cut = path.lastIndexOf(' / ')
  return (
    <span
      className={cn(
        'inline-flex max-w-full items-center gap-1.25 rounded-full px-2.5 py-1.25 text-xs whitespace-nowrap',
        removable && 'pr-1.25',
        className,
      )}
      style={tagChipFace(effectiveTagColor(tag, tagIndex))}
      title={path}
    >
      {cut >= 0
        ? (
            <>
              <span className="min-w-0 truncate text-muted">{path.slice(0, cut)}</span>
              <span className="text-faint">/</span>
            </>
          )
        : null}
      <span className="min-w-0 truncate">{tag.name}</span>
      {removable
        ? (
            <Button
              variant="ghost"
              size="icon-2xs"
              type="button"
              className="shrink-0 rounded-full text-faint hover:bg-danger-soft hover:text-danger-text [&_svg]:size-2.5"
              aria-label={removeLabel}
              title={removeLabel}
              disabled={removeDisabled}
              onClick={onRemove}
            >
              <X />
            </Button>
          )
        : null}
    </span>
  )
}

export { TagChip }
