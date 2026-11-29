// ID → 文件系统安全串唯一事实源：非法字符替换为 _，保留字母数字与 -、_。
// 消费方：主进程附件夹命名、arXiv 下载文件名（shared/arxiv）、extract 路径构造。

/**
 * @description 将任意 id 归一为文件系统安全串：逐码点把字母数字与 -、_ 之外的字符替换为 _。
 * @param id 原始 id。
 * @param fallback 归一后为空串时的回落值（调用方按语义给定，如附件夹名用 "item"）。
 * @returns 安全串；入参归一为空时返回 fallback。
 */
export function sanitizeId(id: string, fallback = ''): string {
  const s = [...id].map(c => (/[\w\-]/.test(c)
    ? c
    : '_')).join('')
  return s || fallback
}
