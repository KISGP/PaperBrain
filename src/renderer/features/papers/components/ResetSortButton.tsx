import { Button } from '@renderer/components/ui/Button'
import { useListColumnsStore } from '@renderer/features/papers/store/listColumns'
import { ArrowUpDown } from 'lucide-react'

export default function ResetSortButton() {
  const sortKey = useListColumnsStore(s => s.sortKey)
  if (!sortKey)
    return null

  return (
    <Button
      variant="ghost"
      type="button"
      size="icon-sm"
      onClick={() => useListColumnsStore.getState().clearSort()}
      aria-label="重置全部排序"
      title="重置全部排序"
      className="flex-none [-webkit-app-region:no-drag]"
    >
      <ArrowUpDown />
    </Button>
  )
}
