import { type MigrationStep } from '@main/infra/db/migrations/runner'

/**
 * @description 记录会话标题来源、历史注入状态和恢复提示。
 */
export const chatsV2: MigrationStep = {
  version: 2,
  description: '记录会话标题来源、历史注入状态和恢复提示',
  up: raw => raw.exec(`
    ALTER TABLE chat_sessions ADD COLUMN title_source text NOT NULL DEFAULT 'default';
    UPDATE chat_sessions SET title_source = 'manual' WHERE title <> '新会话';
    ALTER TABLE chat_sessions ADD COLUMN context_seed_pending integer NOT NULL DEFAULT 0;
    ALTER TABLE chat_messages ADD COLUMN input_parts text;
    ALTER TABLE chat_messages ADD COLUMN incomplete integer NOT NULL DEFAULT 0;
    CREATE TABLE chat_recovery_markers (
      session_id text NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
      before_seq integer NOT NULL,
      pending integer NOT NULL DEFAULT 1,
      dismissed integer NOT NULL DEFAULT 0,
      PRIMARY KEY(session_id, before_seq)
    );
  `),
}
