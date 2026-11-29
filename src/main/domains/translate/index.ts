export { resolveTranslateChoice } from './pipeline/engines'
// translate 域出口门面：跨域消费的编排入口、场景值解析与端点配置契约在此收敛，
// 其他域不得深入本域内部模块（pipeline/service 直引）。
export type { TranslateLlmConfig } from './pipeline/llm'
export { translate } from './service'
