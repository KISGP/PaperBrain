import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- 使用 Node 内置测试运行器。
import test from 'node:test'
import { ESLint } from 'eslint'

const eslint = new ESLint({
  overrideConfig: {
    languageOptions: {
      // 测试复用真实文件路径，避免 CI 单次运行模式从磁盘读取语法树。
      parserOptions: { disallowAutomaticSingleRunInference: true },
    },
  },
})
const filePath = 'src/main/app/ipc.ts'

test('跨域导入和转出必须经过门面', async () => {
  for (const code of [
    'export * from \'@main/domains/papers/service\'',
    'import { x } from \'../domains/papers\'',
    'import * as papers from \'@main/domains/papers\'',
    'void import(\'@main/domains/papers/service\')',
  ]) {
    const [result] = await eslint.lintText(code, { filePath })
    assert.ok(result.messages.some(m => m.ruleId === 'paperbrain/imports-boundary' && m.severity === 2), code)
  }
})

test('门面和第三方命名空间可用，导入之间禁止空行', async () => {
  const imports = ['import * as fs from \'node:fs\'', 'import { x } from \'@main/domains/papers\'']
  for (const separator of ['\n', '\r\n\r\n']) {
    const [result] = await eslint.lintText(imports.join(separator), { filePath })
    assert.equal(result.fatalErrorCount, 0)
    assert.deepEqual(result.messages.filter(m => m.ruleId?.startsWith('paperbrain/')).map(m => [m.ruleId, m.severity]), separator === '\n'
      ? []
      : [
          ['paperbrain/no-import-blank-lines', 2],
        ])
  }
})
