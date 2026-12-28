import { Spinner } from '@renderer/components/ui/Spinner'

export default function ReaderLoading({ label = '正在加载文档…' }: { label?: string }) {
  return (
    <div role="status" className="flex h-full min-w-0 flex-col items-center justify-center gap-2.5 px-3 text-center text-sm text-muted">
      <Spinner aria-hidden="true" className="size-6 text-accent" />
      <span>{label}</span>
    </div>
  )
}
