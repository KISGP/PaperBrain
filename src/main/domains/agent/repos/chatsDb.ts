/**
 * @description chats.sqlite 独立库：会话历史（全局 + 论文绑定）单独一份文件——开发期主库删库重建不影响聊天记录。
 * schema 就地 hand-written DDL（IF NOT EXISTS）；加列等变更按当前开发期规则删本文件重建。
 */

import type { DbHandle } from '@main/infra/db/client'
import { join } from 'node:path'
import { closeSqlite, openSqlite } from '@main/infra/db/client'
import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { mkdirSync } from 'fs-extra'

/**
 * @description 会话表（paper_id/file_name 为空的行 = 全局聊天页会话，带值为论文绑定会话）。
 */
export const chatSessions = sqliteTable('chat_sessions', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  agentId: text('agent_id').notNull(),
  acpSessionId: text('acp_session_id'),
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

const DDL = `
CREATE TABLE IF NOT EXISTS chat_sessions(
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  acp_session_id TEXT,
  cwd TEXT NOT NULL,
  paper_id TEXT,
  file_name TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_messages(
  id TEXT NOT NULL,
  session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  role TEXT NOT NULL,
  text TEXT NOT NULL,
  tool_call_id TEXT,
  output TEXT,
  started_at INTEGER,
  dur INTEGER,
  created_at TEXT NOT NULL,
  PRIMARY KEY(session_id, seq)
);
`

/**
 * @description 打开 chats 库连接（走 infra 统一装配）并确保建表；目录不存在则创建。
 * @remarks 建表失败时关闭已打开的连接并抛出建表错误。
 */
export function openChatsConn(dataDir: string): DbHandle {
  mkdirSync(dataDir, { recursive: true })
  const handle = openSqlite(join(dataDir, 'chats.sqlite'))
  try {
    handle.raw.exec(DDL)
    return handle
  }
  catch (error) {
    closeSqlite(handle.raw)
    throw error
  }
}
