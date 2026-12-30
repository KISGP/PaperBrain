import { Button } from '@renderer/components/ui/Button'
import { Chip } from '@renderer/components/ui/Chip'
import { Input } from '@renderer/components/ui/Input'
import { TagChip } from '@renderer/components/ui/TagChip'
import { cn } from '@renderer/lib/cn'
import { VenueTags as skin } from '@renderer/themes/parts/tags'
import { isPlaceholderVenue, type VenueTagChange } from '@shared/easyScholar'
import { buildTagIndex, tagPathIn } from '@shared/lib/paperOrder'
import { type Tag, type Venue } from '@shared/types'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, RefreshCw } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'

export default function VenueTags({ venue, tags, onEditingChange }: {
  venue: Venue
  tags: Tag[]
  onEditingChange: (editing: boolean) => void
}) {
  const qc = useQueryClient()
  const [draft, setDraft] = useState<string | null>(null)
  const submittingRef = useRef(false)
  const tagIndex = useMemo(() => buildTagIndex(tags), [tags])
  const queryKey = ['easyScholar', 'venue', venue.id]
  const status = useQuery({
    queryKey,
    queryFn: () => window.api.easyScholarVenueStatus(venue.id),
    refetchInterval: query => query.state.data?.pending ? 1000 : 5000,
  })
  const refresh = useMutation({
    mutationFn: () => window.api.easyScholarRefresh(venue.id),
    onSuccess: () => qc.invalidateQueries({
      queryKey: ['easyScholar'],
    }),
    onError: error => toast.error(error.message),
  })
  const changeTag = useMutation({
    mutationFn: (change: VenueTagChange) => window.api.changeVenueTag(venue.id, change),
    onSuccess: () => qc.invalidateQueries({ queryKey }),
  })
  const data = status.data
  const manualTagIds = new Set(data?.manualTagIds)
  const refreshing = data?.pending || refresh.isPending
  const canRefresh = data?.configured && !isPlaceholderVenue(venue.name)
  const checkedAt = Number(data?.checkedAt ?? Number.NaN)
  const lastResult = Number.isFinite(checkedAt)
    ? `最近查询：${new Date(checkedAt).toLocaleString('zh-CN')} · ${data?.metrics.length ? '已匹配' : '无匹配结果'}`
    : undefined

  const closeInput = () => {
    setDraft(null)
    onEditingChange(false)
  }

  const commitTag = async (value: string, fromBlur: boolean) => {
    if (submittingRef.current || draft === null)
      return
    const path = value.trim()
    if (!path) {
      if (fromBlur)
        closeInput()
      return
    }
    submittingRef.current = true
    try {
      const { changed } = await changeTag.mutateAsync({ action: 'add', path })
      closeInput()
      if (!changed)
        toast('标签已绑定')
    }
    catch (error) {
      toast.error(error instanceof Error
        ? error.message
        : '无法保存期刊标签。')
    }
    finally {
      submittingRef.current = false
    }
  }

  return (
    <section className={skin.section} aria-labelledby="venue-tags-title">
      <div className={cn('flex min-h-7 items-center justify-between', skin.container)}>
        <h3 id="venue-tags-title" className={skin.h3} title={canRefresh ? undefined : lastResult}>
          期刊标签
        </h3>
        {canRefresh && (
          <Button type="button" variant="ghost" size="sm" title={lastResult} aria-label={refreshing ? '正在刷新期刊标签' : '刷新期刊标签'} disabled={refreshing} onClick={() => refresh.mutate()}>
            <RefreshCw />
            {refreshing ? '查询中' : '刷新'}
          </Button>
        )}
      </div>
      <div className={cn('flex max-h-44 flex-wrap items-center overflow-y-auto', skin.container2)}>
        {data?.tagIds.map((id) => {
          const tag = tagIndex.get(id)
          if (!tag)
            return null
          return (
            <TagChip
              key={id}
              tag={tag}
              tagIndex={tagIndex}
              removable={manualTagIds.has(id)}
              removeLabel={`解除手动绑定 ${tagPathIn(tagIndex, id)}`}
              removeDisabled={draft !== null || changeTag.isPending}
              onRemove={() => changeTag.mutate({ action: 'remove', tagId: id }, {
                onError: error => toast.error(error.message),
              })}
            />
          )
        })}
        {draft === null
          ? (
              <Chip
                className={skin.Chip}
                disabled={changeTag.isPending}
                onClick={() => {
                  setDraft('')
                  onEditingChange(true)
                }}
              >
                <Plus />
                新建标签
              </Chip>
            )
          : (
              <Input
                autoFocus
                size="inline"
                value={draft}
                onChange={e => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229)
                    return
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    void commitTag(e.currentTarget.value, false)
                  }
                  if (e.key === 'Escape') {
                    e.preventDefault()
                    e.stopPropagation()
                    if (!submittingRef.current)
                      closeInput()
                  }
                }}
                onBlur={e => void commitTag(e.currentTarget.value, true)}
                readOnly={changeTag.isPending}
                aria-label="新建标签"
                spellCheck={false}
                placeholder="新标签名，支持 a/b"
                className={cn('h-pane-label w-44', skin.Input)}
              />
            )}
      </div>
    </section>
  )
}
