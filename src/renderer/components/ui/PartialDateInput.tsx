// 出版日期输入：单框遮罩（YYYY/MM/DD 自动补斜杠，imask 模式 0000{/}00{/}00）+ 日历弹层
// （react-day-picker 只提供日网格）。年必填语义不变，月日可空；输入只到年/年月即有效
// 部分值，失焦补零不强制补全。弹层头部自绘三级导航：日视图标题 [年][月] 按钮 → 年网格 /
// 月网格；钻取即写回——点年写 YYYY、点月写 YYYY/MM（均不关弹层），点日写完整并关闭，
// 关闭保留已写值。
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { DayPicker } from 'react-day-picker'
import { IMaskInput } from 'react-imask'

export interface PartialDateValue {
  year: string
  month: string
  day: string
}

const INPUT_CLS
  = 'h-9 w-full rounded-md border border-panel-border bg-panel pl-2.5 pr-9 text-base tabular-nums text-text outline-none placeholder:text-faint focus:border-accent'

const YEAR_MIN = 1900
const YEAR_MAX = 2100
/**
 * @description 年网格每页年数（4 列 × 3 行）。
 */
const YEARS_PER_PAGE = 12

/**
 * @description 三段 → 显示文本：段间补斜杠，空段不产生斜杠（输入态不补零）。
 */
function displayOf(v: PartialDateValue): string {
  if (!v.month)
    return v.year
  if (!v.day)
    return `${v.year}/${v.month}`
  return `${v.year}/${v.month}/${v.day}`
}

/**
 * @description 显示文本 → 三段：只取数字，按 4/2/2 切分，超出截断。
 */
function parseDigits(text: string): PartialDateValue {
  const d = text.replace(/\D/g, '').slice(0, 8)
  return {
    year: d.slice(0, 4),
    month: d.slice(4, 6),
    day: d.slice(6, 8),
  }
}

/**
 * @description 失焦规范化：已有月/日补零到两位（2017/3/5 → 2017/03/05）。
 */
function paddedOf(v: PartialDateValue): PartialDateValue {
  return {
    year: v.year,
    month: v.month
      ? v.month.padStart(2, '0')
      : '',
    day: v.day
      ? v.day.padStart(2, '0')
      : '',
  }
}

/**
 * @description 完整且合法的日期才构造 Date（2017/02/30 这类非法组合视为无选中日）。
 */
function completeDateOf(v: PartialDateValue): Date | undefined {
  const y = Number(v.year)
  const m = Number(v.month)
  const d = Number(v.day)
  if (!v.year || !v.month || !v.day || !y || !m || !d)
    return undefined
  const date = new Date(y, m - 1, d)
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d
    ? date
    : undefined
}

/**
 * @description 日历初始显示的月份：当前值年月（夹到年网格范围），无有效年月取今天。
 */
function initialMonthOf(v: PartialDateValue): Date {
  const y = Number(v.year)
  const m = Number(v.month)
  const now = new Date()
  if (y >= 1) {
    const yy = Math.min(YEAR_MAX, Math.max(YEAR_MIN, y))
    return new Date(yy, m >= 1 && m <= 12
      ? m - 1
      : 0, 1)
  }
  return new Date(now.getFullYear(), now.getMonth(), 1)
}

const WEEKDAY_NAMES = ['日', '一', '二', '三', '四', '五', '六']

/* 日网格样式：头部/导航由自绘头部替代，库只渲染月表格 */
const CALENDAR_CLASSES = {
  root: 'relative select-none text-sm text-text',
  months: '',
  month: '',
  month_caption: 'hidden',
  month_grid: 'w-full border-collapse text-center',
  weekdays: '',
  weekday: 'h-6 w-8 text-xs font-normal text-faint',
  week: '',
  day: 'p-0 text-center align-middle [&>button]:cursor-pointer',
  /* 选中/今天样式落在日单元格上，经子选择器压到按钮（日历按钮无自身 class 钩子） */
  selected: '[&>button]:bg-primary [&>button]:font-medium [&>button]:text-primary-text',
  today: '[&>button]:ring-1 [&>button]:ring-inset [&>button]:ring-accent/60',
  outside: 'opacity-40',
  disabled: 'opacity-35',
  focused: '[&>button]:outline-none',
  hidden: 'invisible',
  day_button:
    'h-7 w-7 rounded-md border-0 bg-transparent text-sm text-text hover:bg-hover',
  week_number: 'hidden',
  week_number_header: 'hidden',
}

const HEADER_BTN
  = 'flex h-7 cursor-pointer items-center rounded-md border-0 bg-transparent px-1.5 text-sm text-text hover:bg-hover disabled:cursor-default disabled:text-faint disabled:hover:bg-transparent'
const NAV_BTN
  = 'flex h-7 w-7 flex-none cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-muted hover:bg-hover hover:text-text disabled:cursor-default disabled:text-faint/60 disabled:hover:bg-transparent'

/**
 * @description 隐藏日期面板的月份标题(仅年月选择,标题由输入框承担)。
 * @returns 空占位。
 */
function HideMonthCaption() {
  return <div />
}

export default function PartialDateInput({
  value,
  onChange,
  idPrefix,
  ariaLabel,
  className,
}: {
  value: PartialDateValue
  onChange: (next: PartialDateValue) => void
  idPrefix?: string
  /** 无障碍标签（缺省 = 出版日期语义） */
  ariaLabel?: string
  /** 覆盖默认字段外观（如属性卡的无边框形态）；缺省用统一字段样式 */
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<'days' | 'months' | 'years'>('days')
  /* 日历当前显示的月份（受控驱动日网格；月/年网格也以它为准） */
  const [month, setMonth] = useState<Date>(() => initialMonthOf(value))
  const wrapRef = useRef<HTMLDivElement | null>(null)

  const selected = completeDateOf(value)
  const y = month.getFullYear()
  const m = month.getMonth()

  /** 打开/收起弹层：每次打开都回到日视图并定位到当前值年月 */
  const toggleOpen = () => {
    if (!open) {
      setMonth(initialMonthOf(value))
      setView('days')
    }
    setOpen(v => !v)
  }

  /* 点外部 / Esc 关闭弹层 */
  useEffect(() => {
    if (!open)
      return
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node))
        setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape')
        setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  /* 年网格分页：以 1900 为锚的 12 年一页 */
  const pageStart = YEAR_MIN + Math.floor((y - YEAR_MIN) / YEARS_PER_PAGE) * YEARS_PER_PAGE
  const maxPageStart
    = YEAR_MIN + Math.floor((YEAR_MAX - YEAR_MIN) / YEARS_PER_PAGE) * YEARS_PER_PAGE
  const pageYears = useMemo(
    () =>
      Array.from({ length: YEARS_PER_PAGE }, (_, i) => pageStart + i).filter(
        yy => yy <= YEAR_MAX,
      ),
    [pageStart],
  )

  /** 头部翻页：日视图翻月、月视图翻年、年视图翻页（各自在边界禁用） */
  const atMonthStart = y === YEAR_MIN && m === 0
  const atMonthEnd = y === YEAR_MAX && m === 11
  const atYearStart = y === YEAR_MIN
  const atYearEnd = y === YEAR_MAX
  const prev = () => {
    if (view === 'days')
      setMonth(new Date(y, m - 1, 1))
    else if (view === 'months')
      setMonth(new Date(y - 1, m, 1))
    else setMonth(new Date(pageStart - 1, m, 1))
  }
  const next = () => {
    if (view === 'days')
      setMonth(new Date(y, m + 1, 1))
    else if (view === 'months')
      setMonth(new Date(y + 1, m, 1))
    else setMonth(new Date(pageStart + YEARS_PER_PAGE, m, 1))
  }
  const prevDisabled = view === 'days'
    ? atMonthStart
    : view === 'months'
      ? atYearStart
      : pageStart <= YEAR_MIN
  const nextDisabled = view === 'days'
    ? atMonthEnd
    : view === 'months'
      ? atYearEnd
      : pageStart >= maxPageStart

  const valueYear = Number(value.year)
  const valueMonth = Number(value.month)

  return (
    <div className="relative" ref={wrapRef}>
      {/* 遮罩 0000{/}00{/}00：数字段 4/2/2，lazy 分隔符=空段不产生斜杠，与 parseDigits 的
          只取数字语义一致（粘贴含分隔符文本同样落位） */}
      <IMaskInput
        id={idPrefix
          ? `${idPrefix}-date`
          : undefined}
        className={className ?? INPUT_CLS}
        mask="0000{/}00{/}00"
        value={displayOf(value)}
        placeholder="YYYY/MM/DD"
        inputMode="numeric"
        autoComplete="off"
        aria-label={ariaLabel ?? '出版日期：年必填，月日可选'}
        onAccept={(v: string) => onChange(parseDigits(v))}
        onBlur={() => {
          const padded = paddedOf(value)
          if (padded.month !== value.month || padded.day !== value.day)
            onChange(padded)
        }}
      />
      <button
        type="button"
        className={
          `absolute right-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent ${
            open ? 'bg-hover text-text' : 'text-muted hover:bg-hover hover:text-text'}`
        }
        aria-label={open ? '收起日历' : '选择日期'}
        title={open ? '收起日历' : '选择日期'}
        onClick={toggleOpen}
      >
        <CalendarDays size={14} />
      </button>
      {open
        ? (
            <div className="absolute right-0 top-full z-50 mt-1 rounded-lg border border-panel-border bg-panel p-2 shadow-pb-float">
              <div className="mb-1 flex items-center justify-between">
                <button
                  type="button"
                  className={NAV_BTN}
                  disabled={prevDisabled}
                  aria-label={view === 'days'
                    ? '上个月'
                    : view === 'months'
                      ? '上一年'
                      : '上一页'}
                  onClick={prev}
                >
                  <ChevronLeft size={14} />
                </button>
                <div className="flex items-center gap-0.5">
                  {view === 'years'
                    ? (
                        <span className="px-1.5 text-sm tabular-nums text-muted">
                          {pageStart}
                          {' '}
                          –
                          {pageYears[pageYears.length - 1]}
                        </span>
                      )
                    : (
                        <>
                          <button type="button" className={HEADER_BTN} onClick={() => setView('years')}>
                            {y}
                            年
                          </button>
                          {view === 'days'
                            ? (
                                <button type="button" className={HEADER_BTN} onClick={() => setView('months')}>
                                  {m + 1}
                                  月
                                </button>
                              )
                            : null}
                        </>
                      )}
                </div>
                <button
                  type="button"
                  className={NAV_BTN}
                  disabled={nextDisabled}
                  aria-label={view === 'days'
                    ? '下个月'
                    : view === 'months'
                      ? '下一年'
                      : '下一页'}
                  onClick={next}
                >
                  <ChevronRight size={14} />
                </button>
              </div>
              {view === 'days'
                ? (
                    <DayPicker
                      mode="single"
                      selected={selected}
                      onSelect={(d) => {
                        if (!d)
                          return
                        onChange({
                          year: String(d.getFullYear()),
                          month: String(d.getMonth() + 1),
                          day: String(d.getDate()),
                        })
                        setOpen(false)
                      }}
                      month={month}
                      onMonthChange={setMonth}
                      hideNavigation
                      components={{ MonthCaption: HideMonthCaption }}
                      weekStartsOn={1}
                      showOutsideDays={false}
                      startMonth={new Date(YEAR_MIN, 0, 1)}
                      endMonth={new Date(YEAR_MAX, 11, 31)}
                      classNames={CALENDAR_CLASSES}
                      formatters={{
                        formatWeekdayName: d => WEEKDAY_NAMES[d.getDay()],
                      }}
                    />
                  )
                : view === 'months'
                  ? (
                      <div className="grid w-[14rem] grid-cols-4 gap-1">
                        {Array.from({ length: 12 }, (_, i) => i).map((i) => {
                          const active = valueYear === y && valueMonth === i + 1
                          return (
                            <button
                              key={i}
                              type="button"
                              className={
                                `h-8 cursor-pointer rounded-md border-0 text-sm ${
                                  active
                                    ? 'bg-primary font-medium text-primary-text'
                                    : 'bg-transparent text-text hover:bg-hover'}`
                              }
                              onClick={() => {
                                onChange({
                                  year: String(y),
                                  month: String(i + 1),
                                  day: '',
                                })
                                setMonth(new Date(y, i, 1))
                                setView('days')
                              }}
                            >
                              {i + 1}
                              月
                            </button>
                          )
                        })}
                      </div>
                    )
                  : (
                      <div className="grid w-[14rem] grid-cols-4 gap-1">
                        {pageYears.map((yy) => {
                          const active = valueYear === yy
                          return (
                            <button
                              key={yy}
                              type="button"
                              className={
                                `h-8 cursor-pointer rounded-md border-0 tabular-nums text-sm ${
                                  active
                                    ? 'bg-primary font-medium text-primary-text'
                                    : 'bg-transparent text-text hover:bg-hover'}`
                              }
                              onClick={() => {
                                onChange({
                                  year: String(yy),
                                  month: '',
                                  day: '',
                                })
                                setMonth(new Date(yy, m, 1))
                                setView('months')
                              }}
                            >
                              {yy}
                            </button>
                          )
                        })}
                      </div>
                    )}
            </div>
          )
        : null}
    </div>
  )
}
