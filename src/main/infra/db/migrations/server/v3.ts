import { type MigrationStep } from '@main/infra/db/migrations/runner'

/** 文库持久保存论文标题译文。 */
export const serverV3: MigrationStep = {
  version: 3,
  description: '保存论文标题译文',
  up: raw => raw.exec('ALTER TABLE papers ADD COLUMN title_translation text'),
}
