/**
 * @description rss 域出口门面：过滤解析与订阅/条目清单读取在跨域消费面收敛，其他域不得深入本域内部模块。
 */

export { commands } from './commands'
export { resolveRssFilter } from '@main/domains/rss/filter'

export { listFeeds, listItems } from '@main/domains/rss/repos'
