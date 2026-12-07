/**
 * @description canvas 域出口门面：跨域消费只经此处，不得深入内部模块。
 */

export { commands } from './commands'
export { createCanvasService } from './service'
export type { CanvasService } from './service'
