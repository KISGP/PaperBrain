import { type MigrationStep } from '@main/infra/db/migrations/runner'

/**
 * @description 记录会话标题来源，保留已有名称。
 */
export const chatsV2: MigrationStep = {
  version: 2,
  description: '记录会话标题来源',
  up: raw => raw.exec(`
    ALTER TABLE chat_sessions ADD COLUMN title_source text NOT NULL DEFAULT 'default';
    UPDATE chat_sessions SET title_source = 'manual' WHERE title <> '新会话';
  `),
}
