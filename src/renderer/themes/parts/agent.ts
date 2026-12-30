import {
  AgentPanel as classic_AgentPanel,
  agentSelector as classic_agentSelector,
  bubble as classic_bubble,
  chainOfThought as classic_chainOfThought,
  chatInputCard as classic_chatInputCard,
  chatInputImages as classic_chatInputImages,
  chatInputLight as classic_chatInputLight,
  ChatMessages as classic_ChatMessages,
  chatNotice as classic_chatNotice,
  ChatPage as classic_ChatPage,
  CodeBlock as classic_CodeBlock,
  ContextUsageMeter as classic_ContextUsageMeter,
  message as classic_message,
  messageScroller as classic_messageScroller,
  modelReasoningMenu as classic_modelReasoningMenu,
  permissionPrompt as classic_permissionPrompt,
  ReasoningEffort as classic_ReasoningEffort,
  recoveryMarker as classic_recoveryMarker,
  replyActions as classic_replyActions,
  response as classic_response,
  SearchCards as classic_SearchCards,
  streamingResponse as classic_streamingResponse,
  trace as classic_trace,
} from '@renderer/themes/classic/parts/agent'
import {
  AgentPanel as glass_AgentPanel,
  agentSelector as glass_agentSelector,
  bubble as glass_bubble,
  chainOfThought as glass_chainOfThought,
  chatInputCard as glass_chatInputCard,
  chatInputImages as glass_chatInputImages,
  chatInputLight as glass_chatInputLight,
  ChatMessages as glass_ChatMessages,
  chatNotice as glass_chatNotice,
  ChatPage as glass_ChatPage,
  CodeBlock as glass_CodeBlock,
  ContextUsageMeter as glass_ContextUsageMeter,
  message as glass_message,
  messageScroller as glass_messageScroller,
  modelReasoningMenu as glass_modelReasoningMenu,
  permissionPrompt as glass_permissionPrompt,
  ReasoningEffort as glass_ReasoningEffort,
  recoveryMarker as glass_recoveryMarker,
  replyActions as glass_replyActions,
  response as glass_response,
  SearchCards as glass_SearchCards,
  streamingResponse as glass_streamingResponse,
  trace as glass_trace,
} from '@renderer/themes/glass/parts/agent'
import { pairParts } from '@renderer/themes/pairParts'

export const AgentPanel = pairParts(classic_AgentPanel, glass_AgentPanel)

export const ChatMessages = pairParts(classic_ChatMessages, glass_ChatMessages)

export const ChatPage = pairParts(classic_ChatPage, glass_ChatPage)

export const ContextUsageMeter = pairParts(classic_ContextUsageMeter, glass_ContextUsageMeter)

export const SearchCards = pairParts(classic_SearchCards, glass_SearchCards)

export const agentSelector = pairParts(classic_agentSelector, glass_agentSelector)

export const bubble = pairParts(classic_bubble, glass_bubble)

export const chainOfThought = pairParts(classic_chainOfThought, glass_chainOfThought)

export const chatInputCard = pairParts(classic_chatInputCard, glass_chatInputCard)

export const chatInputImages = pairParts(classic_chatInputImages, glass_chatInputImages)

export const chatInputLight = pairParts(classic_chatInputLight, glass_chatInputLight)

export const chatNotice = pairParts(classic_chatNotice, glass_chatNotice)

export const CodeBlock = pairParts(classic_CodeBlock, glass_CodeBlock)

export const messageScroller = pairParts(classic_messageScroller, glass_messageScroller)

export const message = pairParts(classic_message, glass_message)

export const modelReasoningMenu = pairParts(classic_modelReasoningMenu, glass_modelReasoningMenu)

export const permissionPrompt = pairParts(classic_permissionPrompt, glass_permissionPrompt)

export const ReasoningEffort = pairParts(classic_ReasoningEffort, glass_ReasoningEffort)

export const recoveryMarker = pairParts(classic_recoveryMarker, glass_recoveryMarker)

export const replyActions = pairParts(classic_replyActions, glass_replyActions)

export const response = pairParts(classic_response, glass_response)

export const streamingResponse = pairParts(classic_streamingResponse, glass_streamingResponse)

export const trace = pairParts(classic_trace, glass_trace)
