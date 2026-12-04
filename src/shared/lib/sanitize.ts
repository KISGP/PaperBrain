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

/**
 * @description Windows 保留字符与控制字符判定（含路径分隔符；供文件名净化与路径片段校验共用）。
 * @param s 待测串。
 * @returns 含任一保留字符时为 true。
 */
export function hasReservedFileChar(s: string): boolean {
  return /[<>:"/\\|?*\u0000-\u001F]/.test(s)
}

/**
 * @description 人类可读名 → 文件名基串：保留字符与控制字符统一替换，剥离结尾点号与空格
 *  （Windows 对结尾点号/空格的文件名不合法）。
 * @param value 原始名。
 * @param opts.replacement 保留字符的替换串（如 '_' 或 ' '）。
 * @param opts.collapseWhitespace 连续空白折叠为单空格（标题系文件名用）。
 * @returns 净化后的基串；可能为空串，调用方按语义回落。
 */
export function sanitizeFileBase(
  value: string,
  opts: { replacement?: string, collapseWhitespace?: boolean } = {},
): string {
  let s = value.replace(/[<>:"/\\|?*\u0000-\u001F]/g, opts.replacement ?? '_')
  if (opts.collapseWhitespace)
    s = s.replace(/\s+/g, ' ')
  return s.replace(/[. ]+$/g, '').trim()
}
