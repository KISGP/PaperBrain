/**
 * @description 展示格式化助手（跨域共用单一实现；fmtBytes 实现单点在 shared）。
 */

export { fmtBytes } from '@shared/lib/fmtBytes'

/**
 * @description 字节数 → 人话大小（下载/复制行、附件尺寸等共用）：B 整数、KB 10KB 以下一位小数、
 *  MB/GB 一位小数；null/非数返回空串（调用方按无数据显示）。
 */
