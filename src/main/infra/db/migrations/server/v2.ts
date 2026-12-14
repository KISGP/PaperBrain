import { type MigrationStep } from '@main/infra/db/migrations/runner'

/**
 * @description 保存出处查询失败记录、论文最后阅读时间和本机检索队列。
 */
export const serverV2: MigrationStep = {
  version: 2,
  description: '保存出处查询失败记录、论文最后阅读时间和本机检索队列，补齐论文、公式和订阅索引',
  up: raw => raw.exec(`
    CREATE INDEX idx_attachments_file_name ON attachments(file_name);
    CREATE TABLE venue_easyscholar_failures(
      id text PRIMARY KEY,
      venue_id text NOT NULL,
      publication_name text NOT NULL,
      FOREIGN KEY(venue_id) REFERENCES venues(id) ON DELETE CASCADE
    );
    CREATE INDEX idx_venue_easyscholar_failures_venue_name ON venue_easyscholar_failures(venue_id, publication_name);
    ALTER TABLE reading_trace ADD COLUMN last_read_at text;
    CREATE INDEX idx_papers_pinned ON papers(pinned, id);
    CREATE INDEX idx_formulas_attachment_page ON formulas(attachment_id, page);
    CREATE INDEX idx_feed_items_published ON feed_items(published_at, fetched_at);
    CREATE INDEX idx_feed_items_feed_published ON feed_items(feed_id, published_at, fetched_at);
    CREATE INDEX idx_feed_items_unread_published ON feed_items(unread, published_at, fetched_at);
    CREATE TABLE library_search_pending(
      paper_id text NOT NULL,
      attachment_id text NOT NULL,
      revision text NOT NULL,
      PRIMARY KEY(paper_id, attachment_id)
    );
  `),
}
