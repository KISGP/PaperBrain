// rss feature 出口门面：跨 feature 消费的刷新偏好 API 在此收敛，
// 其他 feature 不得深入 rss 内部模块（refreshPref/store 直引）。
export { DEFAULT_REFRESH_HOURS, intervalHoursOf, REFRESH_TIERS, useRssRefreshPref } from './refreshPref'
