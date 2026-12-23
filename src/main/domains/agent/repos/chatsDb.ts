/**
 * @description chats.sqlite 独立库：会话历史（全局 + 论文绑定）单独一份文件——主库结构升级与重建不影响聊天记录。
 * 建库与版本迁移走 infra 迁移引擎（ddl.ts 由下方 drizzle 表定义生成）。
 */

import { join } from 'node:path'
import { closeSqlite, type DbHandle, openSqlite } from '@main/infra/db/client'
import { CHATS_SCHEMA_VERSION, chatsMigrations, ensureSchema } from '@main/infra/db/migrations'
import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { mkdirSync } from 'fs-extra'

/**
 * @description 会话表（paper_id/file_name 为空的行 = 全局聊天页会话，带值为论文绑定会话）。
 */
export const chatSessions = sqliteTable('chat_sessions', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  titleSource: text('title_source', {
    enum: [
      'default',
      'message',
      'agent',
      'manual',
    ],
  }).notNull().default('default'),
  agentId: text('agent_id').notNull(),
  acpSessionId: text('acp_session_id'),
  contextSeedPending: integer('context_seed_pending', { mode: 'boolean' }).notNull().default(false),
  cwd: text('cwd').notNull(),
  paperId: text('paper_id'),
  fileName: text('file_name'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

/**
 * @description 消息表（(session_id, seq) 复合主键；行与渲染层消息一一对应）。
 */
export const chatMessages = sqliteTable(
  'chat_messages',
  {
    id: text('id').notNull(),
    sessionId: text('session_id')
      .notNull()
      .references(() => chatSessions.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    role: text('role').notNull(),
    text: text('text').notNull(),
    toolCallId: text('tool_call_id'),
    output: text('output'),
    inputParts: text('input_parts'),
    incomplete: integer('incomplete', { mode: 'boolean' }).notNull().default(false),
    startedAt: integer('started_at'),
    dur: integer('dur'),
    createdAt: text('created_at').notNull(),
  },
  t => [
    primaryKey({
      columns: [t.sessionId, t.seq],
    }),
  ],
)

/**
 * @description 历史恢复提示的消息边界和关闭状态。
 */
export const chatRecoveryMarkers = sqliteTable(
  'chat_recovery_markers',
  {
    sessionId: text('session_id').notNull().references(() => chatSessions.id, { onDelete: 'cascade' }),
    beforeSeq: integer('before_seq').notNull(),
    pending: integer('pending', { mode: 'boolean' }).notNull().default(true),
    dismissed: integer('dismissed', { mode: 'boolean' }).notNull().default(false),
  },
  t => [
    primaryKey({
      columns: [t.sessionId, t.beforeSeq],
    }),
  ],
)

/**
 * @description 打开 chats 库连接（走 infra 统一装配）并确保建表与版本就绪；目录不存在则创建。
 * @remarks 建表或迁移失败时关闭已打开的连接并原样抛出（SchemaGateError 由启动层阻断）。
 */
export function openChatsConn(dataDir: string): DbHandle {
  mkdirSync(dataDir, { recursive: true })
  const handle = openSqlite(join(dataDir, 'chats.sqlite'))
  try {
    ensureSchema(handle, [chatSessions, chatMessages, chatRecoveryMarkers], chatsMigrations, CHATS_SCHEMA_VERSION)
    return handle
  }
  catch (error) {
    closeSqlite(handle.raw)
    throw error
  }
}
