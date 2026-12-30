import { cn } from '@renderer/lib/cn'
import { SearchSkeleton as skin } from '@renderer/themes/parts/search'

const SKEL_LINE = `block h-[0.625rem] ${skin.SKELLINE}`
const SKELETON_ROW_KEYS = [
  'row-1',
  'row-2',
  'row-3',
  'row-4',
  'row-5',
  'row-6',
]

export default function SearchSkeleton() {
  return (
    <ul
      className={cn('list-none', skin.ul)}
      aria-hidden="true"
    >
      {SKELETON_ROW_KEYS.map(key => (
        <li
          className={cn('flex flex-col', skin.li)}
          key={key}
        >
          <span className={SKEL_LINE} />
          <span className={cn(SKEL_LINE, 'h-2 w-[36%]', skin.spanBgActive)} />
        </li>
      ))}
    </ul>
  )
}
