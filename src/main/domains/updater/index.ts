/**
 * @description updater 域出口门面：跨域消费只经此处，不得深入内部模块。
 */

export { commands } from './commands'
export { scheduleStartupCheck, startUpdater } from './service'
