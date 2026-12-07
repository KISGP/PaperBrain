/**
 * @description RSS 内容过滤：从设置解析生效的正则清单（移除空白与非法正则）。
 */

import { getSettings } from '@main/domains/settings'
import { type Core } from '@main/infra/core'

/**
 * @description 疑似灾难性回溯的形态：量词组再叠量词（如 `(a+)+`、`(?:\w*)*`、`(ab+c){2,}`）；保守启发，宁可漏放不放炸弹。
 */
// eslint-disable-next-line regexp/no-super-linear-backtracking -- 检测器自身结构:两侧同集交替是检测对象
const REDOS_SHAPE = /\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)\s*(?:[+*]|\{\d)/

/**
 * @description 解析 settings.rssFilter 为生效的正则清单；清单类型不符、空白、语法非法或疑似灾难性回溯的正则一律剔除，有有效正则即自动生效。
 * @param core 存储上下文（设置双行读取）。
 * @returns 已校验可编译的过滤正则源串；无有效正则时为空数组（即过滤关闭）。
 * @remarks 不区分大小写由执行侧（SQLite regexp 函数）统一处理，此处只做可编译性与回溯风险校验。
 */
export function resolveRssFilter(core: Core): string[] {
  const raw = (getSettings(core) as Record<string, unknown>).rssFilter
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return []
  const obj = raw as { regexes?: unknown }
  if (!Array.isArray(obj.regexes))
    return []
  const out: string[] = []
  for (const v of obj.regexes) {
    if (typeof v !== 'string')
      continue
    const p = v.trim()
    if (!p)
      continue
    if (REDOS_SHAPE.test(p))
      continue
    try {
      // eslint-disable-next-line no-new -- 构造即校验用户正则合法性,结果丢弃
      new RegExp(p, 'i')
      out.push(p)
    }
    catch {
      /* 非法正则忽略 */
    }
  }
  return out
}
