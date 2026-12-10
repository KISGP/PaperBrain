import { type MigrationStep } from '@main/infra/db/migrations/runner'

/**
 * @description 创建文库出处的 EasyScholar 无有效指标查询记录。
 */
export const serverV2: MigrationStep = {
  version: 2,
  description: '保存 EasyScholar 无有效指标查询记录',
  up: raw => raw.exec(`
    CREATE TABLE venue_easyscholar_failures(
      id text PRIMARY KEY,
      venue_id text NOT NULL,
      publication_name text NOT NULL,
      FOREIGN KEY(venue_id) REFERENCES venues(id) ON DELETE CASCADE
    );
    CREATE INDEX idx_venue_easyscholar_failures_venue_name
      ON venue_easyscholar_failures(venue_id, publication_name);
  `),
}
