import { type MigrationStep } from '@main/infra/db/migrations/runner'

/**
 * @description 增加提取任务索引与逐行同步基准。旧基准在首次成功同步时原子转换。
 */
export const localV2: MigrationStep = {
  version: 2,
  description: '增加提取任务索引与逐行同步基准',
  up: raw => raw.exec(`
    CREATE INDEX idx_search_cache_fetched_at ON search_cache(fetched_at);
    CREATE INDEX idx_translation_cache_created_at ON translation_cache(created_at);
    CREATE INDEX idx_extract_tasks_seq ON extract_tasks(seq);
    CREATE INDEX idx_extract_tasks_paper ON extract_tasks(paper_id, kind);
    CREATE INDEX idx_extract_tasks_attachment ON extract_tasks(attachment_id, kind, seq);
    CREATE TABLE sync_baseline_records(
      target_id text NOT NULL,
      record_id text NOT NULL,
      hash text NOT NULL,
      payload text NOT NULL,
      PRIMARY KEY(target_id, record_id)
    );
  `),
}
