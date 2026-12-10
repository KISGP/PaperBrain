import { type MigrationStep } from '@main/infra/db/migrations/runner'

/**
 * @description 创建文库出处查询失败记录并保存论文最后阅读时间。
 */
export const serverV2: MigrationStep = {
  version: 2,
  description: '保存出处查询失败记录与论文最后阅读时间',
  up: raw => raw.exec(`
    CREATE TABLE venue_easyscholar_failures(
      id text PRIMARY KEY,
      venue_id text NOT NULL,
      publication_name text NOT NULL,
      FOREIGN KEY(venue_id) REFERENCES venues(id) ON DELETE CASCADE
    );
    CREATE INDEX idx_venue_easyscholar_failures_venue_name
      ON venue_easyscholar_failures(venue_id, publication_name);
    ALTER TABLE reading_trace ADD COLUMN last_read_at text;
  `),
}
