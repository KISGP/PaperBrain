/**
 * @description translate 域出口门面：跨域消费的编排入口与服务实例在此收敛，
 */

export { commands } from './commands'

// 其他域不得深入本域内部模块（pipeline/service 直引）。
export { translate, TranslateService } from '@main/domains/translate/service'
