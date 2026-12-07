/**
 * @description 吐司主题化样式：颜色读令牌变量（内联样式取 var() 即随 data-theme 切换），
 * 主窗/阅读窗共用一份避免漂移；图标配色画在彩色圆底上，双主题不变。
 */

import { type DefaultToastOptions } from 'react-hot-toast'

/**
 * @description 双主题通用的吐司选项（duration 各入口自定）。
 */
export const themedToastOptions: DefaultToastOptions = {
  style: {
    background: 'var(--color-panel)',
    color: 'var(--color-text)',
    border: '1px solid var(--color-panel-border)',
    boxShadow: 'var(--shadow-pb-float)',
    borderRadius: '8px',
    fontSize: '0.8125rem',
    padding: '8px 12px',
  },
  success: {
    iconTheme: { primary: '#2f9e63', secondary: '#faf9f7' },
  },
  error: {
    iconTheme: { primary: '#eb5757', secondary: '#faf9f7' },
  },
}
