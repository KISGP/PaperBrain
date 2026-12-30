import { Spinner } from '@renderer/components/ui/Spinner'
import { cn } from '@renderer/lib/cn'
import { ReaderLoading as skin } from '@renderer/themes/parts/components'

export default function ReaderLoading({ label = '正在加载文档…' }: { label?: string }) {
  return (
    <div role="status" className={cn('flex h-full min-w-0 flex-col items-center justify-center text-center', skin.secondary)}>
      <Spinner aria-hidden="true" className={skin.Spinner} />
      <span>{label}</span>
    </div>
  )
}
