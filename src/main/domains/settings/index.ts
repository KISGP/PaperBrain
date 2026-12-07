/**
 * @description settings 域出口门面：设置读写在跨域消费面收敛，其他域不得深入本域内部模块。
 */

export { commands } from './commands'

export { getSettings, saveSettings } from '@main/domains/settings/service'
