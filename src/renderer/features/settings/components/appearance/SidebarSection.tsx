/**
 * @description 设置页外观侧边栏块：导航项与内容区块的排序、显隐。
 */

import { closestCenter, DndContext, type DragEndEvent, KeyboardSensor, PointerSensor, useSensor, useSensors } from '@dnd-kit/core'
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useApp } from '@renderer/app/hooks/useApp'
import { NumberInput } from '@renderer/components/ui/NumberInput'
import SectionCard from '@renderer/components/ui/SectionCard'
import Switch from '@renderer/components/ui/Switch'
import { GroupCaption, SettingRow } from '@renderer/features/settings/ui'
import { cn } from '@renderer/lib/cn'
import { saveSetting } from '@renderer/lib/settings'
import { readHiddenNav, readSidebarNavOrder, SIDEBAR_NAV, type SidebarNavId } from '@renderer/lib/sidebarNav'
import { readSidebarOrder, SIDEBAR_SECTIONS, type SidebarSectionId } from '@renderer/lib/sidebarSections'
import { normalizeSidebarRecentLimit, SIDEBAR_RECENT_LIMIT } from '@shared/lib/settingsMeta'
import { useQueryClient } from '@tanstack/react-query'
import { GripVertical } from 'lucide-react'
import { useState } from 'react'
import toast from 'react-hot-toast'

/**
 * @description 侧边栏条目的一行（导航项或内容区块）：拖拽手柄 + 名称 + 「显示」开关。
 * @param id 条目配置。
 * @param id.id 条目 id（dnd-kit sortable id）。
 * @param id.label 条目显示名。
 * @param id.show 是否在侧边栏显示。
 * @param id.onToggle 切换显示状态。
 */
function SidebarSectionRow({
  id,
  label,
  show,
  onToggle,
}: {
  id: string
  label: string
  show: boolean
  onToggle: (v: boolean) => void
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id,
  })
  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
      }}
      className={cn(
        'flex items-center gap-2 rounded-lg border border-chipborder bg-panel px-3 py-2',
        isDragging && 'z-10 opacity-70 shadow-sm',
      )}
    >
      <span
        className="flex h-5 w-4 flex-none cursor-grab touch-none items-center justify-center text-faint active:cursor-grabbing"
        aria-label={`拖动排序 ${label}`}
        {...attributes}
        {...listeners}
      >
        <GripVertical size={14} />
      </span>
      <span className="min-w-0 flex-1 truncate text-base text-text">
        {label}
      </span>
      <Switch
        checked={show}
        label={`显示${label}`}
        onChange={() => onToggle(!show)}
      />
    </div>
  )
}

/**
 * @description 最近访问条数输入框，失焦或按回车时保存合法值。
 */
function RecentLimitInput({
  value,
  onCommit,
}: {
  value: number
  onCommit: (value: number) => Promise<boolean>
}) {
  const [draft, setDraft] = useState(String(value))

  const commit = async (input: HTMLInputElement): Promise<void> => {
    const raw = input.value
    const parsed = Number(raw)
    const next = raw.trim() && Number.isFinite(parsed)
      ? normalizeSidebarRecentLimit(parsed)
      : value
    setDraft(String(next))
    if (next !== value && !await onCommit(next))
      setDraft(String(value))
  }

  return (
    <NumberInput
      aria-label="最近访问条数"
      min={SIDEBAR_RECENT_LIMIT.min}
      max={SIDEBAR_RECENT_LIMIT.max}
      step={1}
      value={draft}
      onChange={event => setDraft(event.currentTarget.value)}
      onBlur={event => void commit(event.currentTarget)}
      onKeyDown={(event) => {
        if (event.key === 'Enter')
          event.currentTarget.blur()
      }}
      className="w-36"
    />
  )
}

/**
 * @description 外观侧边栏块：导航项与内容区块的拖拽排序与显示开关。
 */
export default function SidebarSection() {
  const { settings } = useApp()
  const qc = useQueryClient()
  const sidebarOrder = readSidebarOrder(settings.sidebarOrder)
  const showGroups = settings.showGroups !== false
  const showTags = settings.showTags !== false
  const showRecent = settings.showRecent !== false
  const recentPaperLimit = normalizeSidebarRecentLimit(settings.sidebarRecentLimit)
  const navOrder = readSidebarNavOrder(settings.sidebarNavOrder)
  const hiddenNav = readHiddenNav(settings.hiddenNav)
  const sidebarSensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 5 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  )

  // 侧边栏设置：顺序与两个独立显示开关都即时落库并刷新配置
  const saveSidebar = (patch: Record<string, unknown>) => {
    void saveSetting(patch)
  }

  const saveSidebarOrder = (patch: Record<string, unknown>) => {
    qc.setQueryData<Record<string, unknown>>(['config'], current => ({
      ...(current ?? {}),
      ...patch,
    }))
    saveSidebar(patch)
  }

  /** 拖拽结束：写入新区块顺序 */
  const handleSidebarDragEnd = (event: DragEndEvent): void => {
    const { active, over } = event
    if (!over || active.id === over.id)
      return
    const from = sidebarOrder.indexOf(String(active.id) as SidebarSectionId)
    const to = sidebarOrder.indexOf(String(over.id) as SidebarSectionId)
    if (from < 0 || to < 0)
      return
    saveSidebarOrder({
      sidebarOrder: arrayMove(sidebarOrder, from, to),
    })
  }

  /** 拖拽结束：写入新导航项顺序 */
  const handleNavDragEnd = (event: DragEndEvent): void => {
    const { active, over } = event
    if (!over || active.id === over.id)
      return
    const from = navOrder.indexOf(String(active.id) as SidebarNavId)
    const to = navOrder.indexOf(String(over.id) as SidebarNavId)
    if (from < 0 || to < 0)
      return
    saveSidebarOrder({
      sidebarNavOrder: arrayMove(navOrder, from, to),
    })
  }

  /** 切换导航项显隐：隐藏不能把最后一项也关掉 */
  const toggleNav = (id: SidebarNavId, show: boolean): void => {
    if (show) {
      saveSidebar({
        hiddenNav: hiddenNav.filter(x => x !== id),
      })
      return
    }
    const next = [
      ...hiddenNav.filter(x => x !== id),
      id,
    ]
    const remaining = navOrder.filter(n => !next.includes(n)).length
    if (remaining < 1) {
      toast('至少保留一个导航项')
      return
    }
    saveSidebar({ hiddenNav: next })
  }

  return (
    <>
      <GroupCaption>侧边栏</GroupCaption>
      <SectionCard>
        <div className="py-2">
          <div className="px-1 pb-1.5 text-sm font-medium text-muted">
            导航项
          </div>
          <DndContext
            sensors={sidebarSensors}
            collisionDetection={closestCenter}
            onDragEnd={handleNavDragEnd}
          >
            <SortableContext
              items={navOrder}
              strategy={verticalListSortingStrategy}
            >
              <div className="flex flex-col gap-2">
                {navOrder.map((id) => {
                  const show = !hiddenNav.includes(id)
                  return (
                    <SidebarSectionRow
                      key={id}
                      id={id}
                      label={SIDEBAR_NAV.find(n => n.id === id)?.label ?? id}
                      show={show}
                      onToggle={v => toggleNav(id, v)}
                    />
                  )
                })}
              </div>
            </SortableContext>
          </DndContext>

          <div className="px-1 pt-4 pb-1.5 text-sm font-medium text-muted">
            内容区块
          </div>
          <DndContext
            sensors={sidebarSensors}
            collisionDetection={closestCenter}
            onDragEnd={handleSidebarDragEnd}
          >
            <SortableContext
              items={sidebarOrder}
              strategy={verticalListSortingStrategy}
            >
              <div className="flex flex-col gap-2">
                {sidebarOrder.map((id) => {
                  const meta = SIDEBAR_SECTIONS.find(s => s.id === id)
                  const show = id === 'groups'
                    ? showGroups
                    : id === 'tags'
                      ? showTags
                      : showRecent
                  return (
                    <SidebarSectionRow
                      key={id}
                      id={id}
                      label={meta?.label ?? id}
                      show={show}
                      onToggle={v => saveSidebar(
                        id === 'groups'
                          ? { showGroups: v }
                          : id === 'tags'
                            ? { showTags: v }
                            : { showRecent: v },
                      )}
                    />
                  )
                })}
              </div>
            </SortableContext>
          </DndContext>

          <div className="mt-4 border-t border-hairline pt-1">
            <SettingRow
              label="最近访问条数"
              description={`侧边栏最多显示的最近访问论文数量（${SIDEBAR_RECENT_LIMIT.min}–${SIDEBAR_RECENT_LIMIT.max}）。`}
              control={(
                <RecentLimitInput
                  key={recentPaperLimit}
                  value={recentPaperLimit}
                  onCommit={value => saveSetting({ sidebarRecentLimit: value })}
                />
              )}
            />
          </div>
        </div>
      </SectionCard>
    </>
  )
}
