import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- 使用 Node 内置测试运行器，避免新增依赖。
import test from 'node:test'

import { validateReleaseVersion } from './release-version.mjs'

const packageJson = { version: '1.2.3' }
const packageLock = {
  version: '1.2.3',
  packages: {
    '': { version: '1.2.3' },
  },
}

test('接受 package.json 与锁文件一致的正式版标签', () => {
  assert.deepEqual(validateReleaseVersion('v1.2.3', packageJson, packageLock), {
    version: '1.2.3',
    prerelease: false,
  })
})

test('将 SemVer 预发布标签标记为 prerelease', () => {
  const prereleasePackageJson = { version: '1.2.3-beta.1' }
  const prereleasePackageLock = {
    version: '1.2.3-beta.1',
    packages: {
      '': { version: '1.2.3-beta.1' },
    },
  }

  assert.deepEqual(
    validateReleaseVersion('v1.2.3-beta.1', prereleasePackageJson, prereleasePackageLock),
    { version: '1.2.3-beta.1', prerelease: true },
  )
})

test('拒绝没有 v 前缀的标签', () => {
  assert.throws(() => validateReleaseVersion('1.2.3', packageJson, packageLock), /vX.Y.Z/)
})

test('拒绝不完整的 SemVer 标签', () => {
  assert.throws(() => validateReleaseVersion('v1.2', packageJson, packageLock), /vX.Y.Z/)
})

test('拒绝与 package.json 不一致的标签', () => {
  assert.throws(
    () => validateReleaseVersion('v1.2.4', packageJson, packageLock),
    /package.json/,
  )
})

test('拒绝与 package-lock.json 不一致的标签', () => {
  const mismatchedLock = {
    version: '1.2.3',
    packages: {
      '': { version: '1.2.4' },
    },
  }

  assert.throws(
    () => validateReleaseVersion('v1.2.3', packageJson, mismatchedLock),
    /package-lock.json/,
  )
})
