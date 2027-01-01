/**
 * @description 期刊/出处选择器：输入过滤已有出处 + 下拉点选 + 无匹配时「新建」行。
 * 选项来自库内聚合字典，按引用论文数降序（同频按名称）；新名字直接写回表单，
 * 落库时由后端 upsert 字典行。
 */

import type React from 'react'
import { Input, inputVariants } from '@renderer/components/ui/Input'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import { cn } from '@renderer/lib/cn'
import { VenueCombobox as skin } from '@renderer/themes/parts/papers'
import Surface from '@renderer/themes/Surface'
import { type Venue } from '@shared/types'
import { useMemo, useState } from 'react'

export default function VenueCombobox({
  id,
  value,
  venues,
  onChange,
  placeholder,
  className,
}: {
  id?: string
  value: string
  venues: Venue[]
  /** 选中已有项传其名字；「新建」与自由输入传当前文本 */
  onChange: (name: string) => void
  placeholder?: string
  /** 覆盖默认字段外观（如属性卡的无边框形态，用 inputVariants({ size }) 给出）；缺省用 lg 字段样式 */
  className?: string
}) {
  const [open, setOpen] = useState(false)
  /** 高亮项下标：0..n-1 为过滤后的已有项，n 为「新建」行（不可见时忽略） */
  const [hi, setHi] = useState(0)

  const sorted = useMemo(
    () =>
      venues
        .slice()
        .sort(
          (a, b) =>
            (b.count ?? 0) - (a.count ?? 0)
            || a.name.localeCompare(b.name, 'zh'),
        ),
    [venues],
  )
  const q = value.trim().toLowerCase()
  const filtered = useMemo(
    () => (q
      ? sorted.filter(v => v.name.toLowerCase().includes(q))
      : sorted),
    [sorted, q],
  )
  /** 已存在同名（忽略大小写）则不出「新建」行，点选已有项沿用原写法 */
  const createName = value.trim()
  const canCreate
    = !!createName && !filtered.some(v => v.name.toLowerCase() === q)
  const rows = filtered.length + (canCreate ? 1 : 0)

  const pick = (name: string) => {
    onChange(name)
    setOpen(false)
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      setOpen(false)
      return
    }
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'Enter') {
        e.preventDefault()
        setOpen(true)
      }
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setHi(h => (rows
        ? (h + 1) % rows
        : 0))
    }
    else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setHi(h => (rows
        ? (h - 1 + rows) % rows
        : 0))
    }
    else if (e.key === 'Enter') {
      e.preventDefault()
      if (hi < filtered.length)
        pick(filtered[hi].name)
      else if (canCreate)
        pick(createName)
    }
  }

  return (
    <div className="relative">
      <Input
        id={id}
        className={cn(className ?? inputVariants({ size: 'lg' }), 'w-full')}
        value={value}
        placeholder={placeholder}
        autoComplete="off"
        onChange={(e) => {
          onChange(e.target.value)
          setHi(0)
          setOpen(true)
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
        role="combobox"
        aria-expanded={open}
        aria-controls={id
          ? `${id}-list`
          : undefined}
      />
      {open
        ? (
            <div
              id={id
                ? `${id}-list`
                : undefined}
              role="listbox"
              className={cn('absolute inset-x-0 top-full z-50', skin.container)}
              onMouseDown={e => e.preventDefault()}
            >
              <Surface variant="menu" />
              <ScrollPane className="max-h-[14rem] **:data-radix-scroll-area-viewport:max-h-[14rem]">
                {filtered.map((v, i) => (
                  <div
                    key={v.id}
                    role="option"
                    aria-selected={i === hi}
                    className={cn(
                      'flex cursor-pointer items-center justify-between',
                      skin.container2,
                      i === hi
                        ? skin.container3
                        : skin.action,
                    )}
                    onMouseEnter={() => setHi(i)}
                    onClick={() => pick(v.name)}
                  >
                    <span className={cn('min-w-0', skin.label)}>{v.name}</span>
                    {v.count
                      ? (
                          <span className={cn('flex-none', skin.hint)}>
                            {v.count}
                          </span>
                        )
                      : null}
                  </div>
                ))}
              </ScrollPane>
              {canCreate
                ? (
                    <div
                      role="option"
                      aria-selected={hi === filtered.length}
                      className={cn(
                        'flex cursor-pointer items-center',
                        skin.accent,
                        hi === filtered.length
                          ? skin.container3
                          : skin.action,
                      )}
                      onMouseEnter={() => setHi(filtered.length)}
                      onClick={() => pick(createName)}
                    >
                      <span className="flex-none">＋</span>
                      <span className={cn('min-w-0', skin.label)}>
                        新建「
                        {createName}
                        」
                      </span>
                    </div>
                  )
                : null}
              {rows === 0
                ? (
                    <div className={skin.hint2}>
                      暂无出处，输入新名字即可新建
                    </div>
                  )
                : null}
            </div>
          )
        : null}
    </div>
  )
}
