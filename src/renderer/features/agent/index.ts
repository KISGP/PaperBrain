export { default as AgentPanel } from './components/AgentPanel'
export { useAgentBridge } from './hooks/useAgentBridge'
export { collectAnchoredPages } from './lib/pdfText'
// agent feature 出口门面：文档壳（reader）跨 feature 消费的 store/hook/组件/工具在此收敛，
// 其他 feature 不得深入 agent 内部模块路径。
export { type AgentStore, type ChatSnapshot, defaultAgentIdOf, useAgentStore } from './store/index'
