import { cn } from '@renderer/lib/cn'
import { Spinner as skin } from '@renderer/themes/parts/components'
import { Loader } from 'lucide-react'

function Spinner({ className, ...props }: React.ComponentProps<'svg'>) {
  return (
    <Loader
      data-slot="spinner"
      role="status"
      aria-label="Loading"
      className={cn(skin.Loader, className)}
      {...props}
    />
  )
}

export { Spinner }
