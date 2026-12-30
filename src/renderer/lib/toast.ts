import { type DefaultToastOptions } from 'react-hot-toast'

/**
 * @description 双主题通用的吐司选项（duration 各入口自定）。
 */
export const themedToastOptions: DefaultToastOptions = {
  className: 'pb-toast',
  success: {
    iconTheme: { primary: 'var(--toast-success)', secondary: 'var(--toast-icon)' },
  },
  error: {
    iconTheme: { primary: 'var(--toast-error)', secondary: 'var(--toast-icon)' },
  },
}
