/**
 * @description 远端历史清单的对象键前缀。
 */

export const MANIFEST_PREFIX = 'manifests/'

/**
 * @description 指向当前远端提交的对象键。
 */
export const MANIFEST_HEAD_KEY = 'manifest.json'

/**
 * @description 当前同步清单格式版本。
 */
export const MANIFEST_VERSION = 2

/**
 * @description 单页远端清单允许的近似字节上限。
 */
export const MANIFEST_PAGE_BYTES = 512 * 1024

/**
 * @description 大附件传输块的字节数；不超过此值的附件保持单对象。
 */
export const FILE_CHUNK_BYTES = 8 * 1024 * 1024
