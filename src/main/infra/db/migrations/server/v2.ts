import { type MigrationStep } from '@main/infra/db/migrations/runner'

/**
 * @description 保存出处查询失败记录、论文最后阅读时间和本机检索队列。
 */
export const serverV2: MigrationStep = {
  version: 2,
  description: '保存出处查询失败记录、论文最后阅读时间和本机检索队列',
  up: raw => raw.exec(`
    CREATE TABLE venue_easyscholar_failures(
      id text PRIMARY KEY,
      venue_id text NOT NULL,
      publication_name text NOT NULL,
      FOREIGN KEY(venue_id) REFERENCES venues(id) ON DELETE CASCADE
    );
    CREATE INDEX idx_venue_easyscholar_failures_venue_name ON venue_easyscholar_failures(venue_id, publication_name);
    ALTER TABLE reading_trace ADD COLUMN last_read_at text;
    CREATE TABLE library_search_pending(
      paper_id text NOT NULL,
      attachment_id text NOT NULL,
      revision text NOT NULL,
      PRIMARY KEY(paper_id, attachment_id)
    );
  `),
}
