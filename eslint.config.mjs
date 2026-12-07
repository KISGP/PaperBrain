import fs from 'node:fs'
import path from 'node:path'
import antfu from '@antfu/eslint-config'
import tailwindcss from 'eslint-plugin-tailwindcss'
import typescriptEslint from 'typescript-eslint'

// 域门面集合：src/main 下所有 index.ts 所在目录（domains 递归 + tabs）。
const facadeDirList = ['src/main/tabs']
{
  const scan = (dir) => {
    let ents
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true })
    }
    catch {
      return
    }
    for (const ent of ents) {
      if (!ent.isDirectory())
        continue
      const sub = `${dir}/${ent.name}`
      try {
        if (fs.existsSync(`${sub}/index.ts`))
          facadeDirList.push(sub)
      }
      catch {}
      scan(sub)
    }
  }
  scan('src/main/domains')
  facadeDirList.sort((a, b) => b.length - a.length)
}

export default antfu(
  {
    stylistic: true,
    react: true,
    jsonc: false,
    yaml: false,
    markdown: false,
    toml: false,
    ignores: [
      '**/node_modules',
      'out/**',
      '.tmp/**',
      'resources/**',
      'vibe_images/**',
      '.agents/**',
      '.zcode/**',
    ],
  },
  {
    files: ['src/**/*.ts', 'src/**/*.tsx'],
    extends: [
      typescriptEslint.configs.recommendedTypeChecked,
      {
        rules: {
          '@typescript-eslint/no-unused-vars': 'off',
          '@typescript-eslint/no-base-to-string': 'off',
        },
      },
    ],
    languageOptions: {
      parserOptions: {
        project: ['tsconfig.web.json', 'tsconfig.node.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    rules: {
      'react-refresh/only-export-components': 'off',
      'import/consistent-type-specifier-style': ['error', 'inline'],
      'ts/no-import-type-side-effects': 'off',
      'import/no-duplicates': [
        'error',
        { 'prefer-inline': true },
      ],
      'e18e/prefer-array-fill': 'off',
      'node/prefer-global/process': 'off',
      'node/prefer-global/buffer': 'off',
      'no-control-regex': 'off',
      'jsdoc/check-param-names': [
        'warn',
        {
          checkDestructured: false,
        },
      ],
    },
  },
  {
    files: ['src/renderer/**/*.ts', 'src/renderer/**/*.tsx'],
    plugins: { tailwindcss },
    settings: {
      tailwindcss: {
        cssConfigPath: path.join(import.meta.dirname, 'src/renderer/styles/index.css'),
      },
    },
    rules: {
      'tailwindcss/classnames-order': 'warn',
      'tailwindcss/enforces-canonical-classname': 'warn',
      'tailwindcss/enforces-negative-arbitrary-values': 'warn',
      'tailwindcss/enforces-shorthand': 'warn',
      'tailwindcss/important-modifier-suffix': 'warn',
      'tailwindcss/no-contradicting-classname': 'warn',
    },
  },
  {
    // 导入边界：.. 相对路径一律别名化；域外不得深引门面内部模块；项目内禁 import *（第三方命名空间放行）。
    plugins: {
      paperbrain: {
        rules: {
          'imports-boundary': {
            meta: { schema: [] },
            create(context) {
              const relFile = path.relative(process.cwd(), context.filename).split(path.sep).join('/')
              const facadeOf = (source) => {
                if (!source.startsWith('@main/'))
                  return null
                for (const dir of facadeDirList) {
                  const prefix = `@main/${dir.slice('src/main/'.length)}`
                  if (source === prefix)
                    return null
                  if (source.startsWith(`${prefix}/`))
                    return { dir, facade: prefix }
                }
                return null
              }
              const checkSource = (sourceNode) => {
                const src = sourceNode.value
                if (typeof src !== 'string')
                  return
                if (src === '..' || src.startsWith('../'))
                  context.report({ node: sourceNode, message: '跨目录导入一律使用 @main/@renderer/@shared 别名，禁止 .. 相对路径' })
                const f = facadeOf(src)
                if (f) {
                  const own = relFile.startsWith(`${f.dir}/`)
                  if (!own)
                    context.report({ node: sourceNode, message: `跨模块不得深入内部模块，改走 ${f.facade} 门面` })
                }
              }
              return {
                ImportDeclaration: node => checkSource(node.source),
                ExportNamedDeclaration: (node) => {
                  if (node.source)
                    checkSource(node.source)
                },
                ImportExpression: node => checkSource(node.source),
                ImportNamespaceSpecifier: (node) => {
                  const src = node.parent.source?.value
                  if (typeof src === 'string' && /^(?:\.|@main\/|@renderer\/|@shared\/)/.test(src))
                    context.report({ node, message: '项目内禁用 import *，改为具名导入（第三方命名空间不受限）' })
                },
              }
            },
          },
          'file-comment': {
            meta: { schema: [] },
            create(context) {
              const sourceCode = context.sourceCode
              const isDirective = c => c.value.trim().startsWith('eslint-disable')
              return {
                Program: (program) => {
                  const body = program.body
                  if (!body.length)
                    return
                  const imports = body.filter(st => st.type === 'ImportDeclaration')
                  const comments = sourceCode.getAllComments().filter(c => !isDirective(c))
                  if (!comments.length)
                    return
                  // import 块内禁注释。
                  if (imports.length) {
                    const first = imports[0].range[0]
                    const last = imports[imports.length - 1].range[1]
                    for (const c of comments) {
                      if (c.range[0] > first && c.range[1] < last)
                        context.report({ node: c, message: 'import 块内禁止注释；文件说明移到文件顶部 /** @description */ 块' })
                    }
                  }
                  // 文件头注释：唯一且必须是含 @description 的首行 JSDoc 块。
                  const firstStmtStart = body[0].range[0]
                  const head = comments.filter(c => c.range[1] <= firstStmtStart)
                  if (!head.length)
                    return
                  const ok = head.length === 1
                    && head[0].type === 'Block'
                    && head[0].value.trim().startsWith('*')
                    && head[0].value.includes('@description')
                    && sourceCode.text.slice(0, head[0].range[0]).trim().length === 0
                  if (!ok) {
                    context.report({ node: head[0], message: '文件头注释必须且只能是首行 /** @description … */ 块' })
                    return
                  }

                  const { start, end } = head[0].loc
                  for (let line = start.line + 1; line < end.line; line++) {
                    const text = sourceCode.lines[line - 1].trim()
                    if (text === '' || text === '*') {
                      context.report({
                        loc: { line, column: 0 },
                        message: '文件头 JSDoc 块内不允许空行',
                      })
                    }
                  }
                },
              }
            },
          },
          'no-import-blank-lines': {
            meta: { schema: [] },
            create(context) {
              const sourceCode = context.sourceCode
              return {
                Program: (program) => {
                  const body = program.body
                  const imports = body.filter(st => st.type === 'ImportDeclaration')
                  for (let i = 1; i < imports.length; i++) {
                    const prev = imports[i - 1]
                    const cur = imports[i]
                    const gap = sourceCode.text.slice(prev.range[1], cur.range[0])
                    const NLc = String.fromCharCode(10)
                    if (gap.split(NLc).length - 1 >= 2) {
                      // 间隙含注释（含 eslint-disable 指令）时跳过，由注释规则管辖。
                      const hasComment = gap.split(NLc).some(l => l.trim() !== '')
                      if (hasComment)
                        continue
                      context.report({ node: cur, message: 'import 之间不允许空行' })
                    }
                  }
                },
              }
            },
          },
          'tailwind-relative-spacing': {
            meta: {
              fixable: 'code',
              messages: { useSpacing: '用 {{replacement}} 让 {{className}} 随根字号缩放' },
              schema: [],
            },
            create(context) {
              const sourceCode = context.sourceCode
              const pixelClass = /^(?<variants>(?:[\w-]+:)*)(?<negative>-?)(?<utility>(?:min-|max-)?[wh]|size|[mp][xysetrbl]?|gap(?:-[xy])?)-\[(?<pixels>-?\d+)px\](?<important>!?)$/u
              const checkString = (node) => {
                const text = sourceCode.getText(node).slice(1, -1)
                for (const { 0: className, index } of text.matchAll(/\S+/gu)) {
                  const groups = pixelClass.exec(className)?.groups
                  if (!groups)
                    continue

                  const { variants, negative, utility, pixels, important } = groups
                  const value = Number(pixels)
                  const isNegative = negative === '-' || value < 0
                  if (!Number.isSafeInteger(value) || (negative && value < 0) || (isNegative && !/^m[xysetrbl]?$/u.test(utility)))
                    continue

                  // 标准根字号为 16px，Tailwind 间距单位为 0.25rem。
                  const spacing = Math.abs(value) / 4
                  const sign = isNegative && spacing
                    ? '-'
                    : ''
                  const replacement = `${variants}${sign}${utility}-${spacing}${important}`
                  const start = node.range[0] + 1 + index
                  const end = start + className.length
                  context.report({
                    loc: {
                      start: sourceCode.getLocFromIndex(start),
                      end: sourceCode.getLocFromIndex(end),
                    },
                    messageId: 'useSpacing',
                    data: { className, replacement },
                    fix: fixer => fixer.replaceTextRange([start, end], replacement),
                  })
                }
              }
              const checkExpression = (node) => {
                switch (node?.type) {
                  case 'Literal':
                    if (typeof node.value === 'string')
                      checkString(node)
                    break
                  case 'TemplateLiteral':
                    if (!node.expressions.length)
                      checkString(node)
                    break
                  case 'ConditionalExpression':
                    checkExpression(node.consequent)
                    checkExpression(node.alternate)
                    break
                  case 'LogicalExpression':
                    if (node.operator !== '&&')
                      checkExpression(node.left)
                    checkExpression(node.right)
                    break
                  case 'ArrayExpression':
                    node.elements.forEach(checkExpression)
                    break
                  case 'ObjectExpression':
                    node.properties.forEach(property => checkExpression(property.key))
                    break
                }
              }
              return {
                'JSXAttribute[name.name="className"]': (node) => {
                  const expression = node.value?.type === 'JSXExpressionContainer'
                    ? node.value.expression
                    : node.value
                  checkExpression(expression)
                },
                'CallExpression[callee.name="cn"]': node => node.arguments.forEach(checkExpression),
                'CallExpression[callee.name="cva"]': node => checkExpression(node.arguments[0]),
              }
            },
          },
        },
      },
    },
    files: ['src/**/*.ts', 'src/**/*.tsx'],
    rules: {
      'paperbrain/imports-boundary': 'warn',
      'paperbrain/file-comment': 'error',
      'paperbrain/no-import-blank-lines': 'warn',
    },
  },
  {
    files: ['src/renderer/**/*.ts', 'src/renderer/**/*.tsx'],
    rules: { 'paperbrain/tailwind-relative-spacing': 'warn' },
  },
  {
    files: ['src/main/tabs/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^(?:\\.{1,2}/)+(?:[^/]+/)*domains(?:/|$)',
              message: '阅读窗壳的业务依赖由主进程装配层注入。',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/main/domains/cloudDocs/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^(?:\\.{1,2}/)+(?:[^/]+/)*tabs(?:/|$)',
              message: '云文档通过主进程装配层注入的标签端口操作阅读窗。',
            },
          ],
        },
      ],
    },
  },
  {
    // formula.ts 的 BabelDOC 字体表正则含百余个 .* 交替分支，
    // no-dupe-disjunctions 的交替项重叠分析在该结构上指数爆炸（其余正则规则不受影响）。
    files: ['src/main/domains/extract/pipeline/formula.ts'],
    rules: {
      'regexp/no-dupe-disjunctions': 'off',
    },
  },
)
