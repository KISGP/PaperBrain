// 句子切分纯函数（无 pdf.js / DOM 依赖）：worker 文本流与渲染进程文本层 DOM 流共用，
// 保证两边的锚点句序号指向同一句（锚定语义单一事实源）。

/**
 * @description 常见缩写（去点、小写）：其后的「.」不作句末。
 */
const ABBREVIATIONS = new Set([
  'eg',
  'ie',
  'al',
  'fig',
  'figs',
  'eq',
  'eqs',
  'tab',
  'tabs',
  'sec',
  'secs',
  'ref',
  'refs',
  'no',
  'nos',
  'vs',
  'etc',
  'cf',
  'dr',
  'mr',
  'ms',
  'prof',
  'approx',
  'resp',
  'st',
  'vol',
  'pp',
  'p',
])

/**
 * @description 「.」是否为句末（排除小数点/缩写/单个首字母缩写；须后接空白或结尾，且下一句以大写/中文/引号/括号起）。
 */
function isDotBoundary(norm: string, i: number): boolean {
  const next = norm[i + 1] ?? ''
  if (next !== '' && !/\s/.test(next))
    return false
  let s = i - 1
  while (s >= 0 && /[A-Z.]/i.test(norm[s])) s--
  const word = norm.slice(s + 1, i).toLowerCase().replace(/\./g, '')
  // 单字母缩写（如 A./U.）不切；空词（前为「)」「]」「"」等）视为合法句末
  if (word.length === 1)
    return false
  if (word.length >= 2 && ABBREVIATIONS.has(word))
    return false
  let j = i + 1
  while (j < norm.length && /\s/.test(norm[j])) j++
  if (j >= norm.length)
    return true
  return /[A-Z"'“（(]/.test(norm[j]) || /[\u4E00-\u9FFF]/.test(norm[j])
}

/**
 * @description 该位置是否为句末标点（含英文句点判定）。
 */
function isTerminatorAt(norm: string, i: number): boolean {
  const c = norm[i]
  if (c === '\n' || '。！？；;…!?'.includes(c))
    return true
  return c === '.' && isDotBoundary(norm, i)
}

/**
 * @description 含可读字符（字母或中文）；用于丢弃纯编号/标点噪声句。
 */
function hasWord(s: string): boolean {
  return /[A-Z\u4E00-\u9FFF]/i.test(s)
}

/**
 * @description 把规范化文本切成句子区间（字符下标闭区间）。覆盖中英文句末标点（英文排除小数/缩写），
 *              并对无标点的超长段落按空白附近二次切分，保证锚点粒度到「句」而非「段」。
 */
export function splitSentences(norm: string): Array<{ from: number, to: number }> {
  const raw: Array<{ from: number, to: number }> = []
  let start = 0
  for (let i = 0; i < norm.length; i++) {
    if (!isTerminatorAt(norm, i))
      continue
    let end = i
    // 连续句末标点（如「！？」）并入同一句；换行不并入
    while (end + 1 < norm.length && norm[end + 1] !== '\n' && isTerminatorAt(norm, end + 1)) end++
    raw.push({ from: start, to: end })
    start = end + 1
    i = end
  }
  if (start < norm.length)
    raw.push({ from: start, to: norm.length - 1 })

  const out: Array<{ from: number, to: number }> = []
  const push = (f0: number, t0: number): void => {
    let f = f0
    let t = t0
    while (f <= t && /\s/.test(norm[f])) f++
    while (t >= f && /\s/.test(norm[t])) t--
    if (t >= f && hasWord(norm.slice(f, t + 1)))
      out.push({ from: f, to: t })
  }
  const MAX_LEN = 220
  for (const s of raw) {
    let cur = s.from
    // 无标点超长段落：按空白处回退切分，避免整段成为一个锚点
    while (s.to - cur + 1 > MAX_LEN) {
      let cut = cur + MAX_LEN
      while (cut > cur && !/\s/.test(norm[cut])) cut--
      if (cut <= cur)
        cut = cur + MAX_LEN
      push(cur, cut - 1)
      cur = cut + 1
      while (cur <= s.to && /\s/.test(norm[cur])) cur++
    }
    push(cur, s.to)
  }
  return out
}
