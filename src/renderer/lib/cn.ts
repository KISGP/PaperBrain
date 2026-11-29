import type { ClassValue } from 'clsx'
import { clsx } from 'clsx'
import { twMerge } from 'tailwind-merge'

/**
 * @description 拼接 className：clsx 处理条件与对象、数组形式，tailwind-merge 合并冲突的 Tailwind 工具类（后者胜出）。
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}
