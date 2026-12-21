import { type MigrationStep } from '@main/infra/db/migrations/runner'

/**
 * @description 记录会话标题来源，保留已有名称。
 */
export const chatsV2: MigrationStep = {
  version: 2,
  description: '记录会话标题来源并支持聊天上下文重建',
  up: raw => raw.exec(`
    ALTER TABLE chat_sessions ADD COLUMN title_source text NOT NULL DEFAULT 'default';
    UPDATE chat_sessions SET title_source = 'manual' WHERE title <> '新会话';
    ALTER TABLE chat_sessions ADD COLUMN context_seed_pending integer NOT NULL DEFAULT 0;
    ALTER TABLE chat_messages ADD COLUMN input_parts text;
    ALTER TABLE chat_messages ADD COLUMN incomplete integer NOT NULL DEFAULT 0;
  `),
}
