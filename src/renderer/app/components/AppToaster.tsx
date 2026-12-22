import { Button } from '@renderer/components/ui/Button'
import { X } from 'lucide-react'
import toast, { ToastBar, Toaster, type ToasterProps } from 'react-hot-toast'

export default function AppToaster(props: Omit<ToasterProps, 'children'>) {
  return (
    <Toaster {...props}>
      {item => (
        <ToastBar toast={item} position={item.position ?? props.position}>
          {({ icon, message }) => (
            <>
              {icon}
              <div className="min-w-0 flex-1 wrap-anywhere select-text">
                {message}
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="ml-1 text-muted [-webkit-app-region:no-drag]"
                aria-label="关闭通知"
                onClick={() => toast.dismiss(item.id)}
              >
                <X aria-hidden="true" />
              </Button>
            </>
          )}
        </ToastBar>
      )}
    </Toaster>
  )
}
