import { chatsV2 } from '@main/infra/db/migrations/chats/v2'
import { localV2 } from '@main/infra/db/migrations/local/v2'
import { type MigrationStep } from '@main/infra/db/migrations/runner'
import { serverV2 } from '@main/infra/db/migrations/server/v2'
import { serverV3 } from '@main/infra/db/migrations/server/v3'

export { ensureSchema, type MigrationStep, SchemaGateError } from '@main/infra/db/migrations/runner'

/**
 * @description 三库冻结建库结构的起始版本。
 */
export const BASELINE_SCHEMA_VERSION = 1

/**
 * @description 文库按目标版本顺序登记的迁移步骤。
 */
export const serverMigrations: readonly MigrationStep[] = [serverV2, serverV3]

/**
 * @description 设备库按目标版本顺序登记的迁移步骤。
 */
export const localMigrations: readonly MigrationStep[] = [localV2]

/**
 * @description 会话库按目标版本顺序登记的迁移步骤。
 */
export const chatsMigrations: readonly MigrationStep[] = [chatsV2]

/**
 * @description 文库当前结构版本，同时用于远端同步清单。
 */
export const SERVER_SCHEMA_VERSION = serverMigrations.at(-1)?.version ?? BASELINE_SCHEMA_VERSION

/**
 * @description 设备库当前结构版本。
 */
export const LOCAL_SCHEMA_VERSION = localMigrations.at(-1)?.version ?? BASELINE_SCHEMA_VERSION

/**
 * @description 会话库当前结构版本。
 */
export const CHATS_SCHEMA_VERSION = chatsMigrations.at(-1)?.version ?? BASELINE_SCHEMA_VERSION
