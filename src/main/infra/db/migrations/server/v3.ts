import { type MigrationStep } from '@main/infra/db/migrations/runner'

/** 旧阅读证据没有日期与设备归属，保留用于进度评分。 */
export const serverV3: MigrationStep = {
  version: 3,
  description: '保存论文标题译文和每日阅读时长',
  up: raw => raw.exec(`
    ALTER TABLE papers ADD COLUMN title_translation text;
    CREATE TABLE reading_daily(
      item_id text NOT NULL,
      day text NOT NULL,
      device_id text NOT NULL,
      seconds integer NOT NULL,
      updated_at text,
      deleted integer NOT NULL DEFAULT 0,
      PRIMARY KEY(item_id, day, device_id),
      FOREIGN KEY(item_id) REFERENCES papers(id) ON DELETE CASCADE
    );
  `),
}
