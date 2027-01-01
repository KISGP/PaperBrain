import path from 'node:path'
import antfu from '@antfu/eslint-config'
import tailwindcss from 'eslint-plugin-tailwindcss'
import typescriptEslint from 'typescript-eslint'
import fileComment from './tools/file-comment.mjs'
import importsBoundary from './tools/imports-boundary.mjs'
import noClassnameConcat from './tools/no-classname-concat.mjs'
import noImportBlankLines from './tools/no-import-blank-lines.mjs'
import tailwindRelativeSpacing from './tools/tailwind-relative-spacing.mjs'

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
      'src/renderer/vendor/liquid-glass/**',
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
        cssConfigPath: path.join(import.meta.dirname, 'src/renderer/themes/index.css'),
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
    plugins: {
      paperbrain: {
        rules: {
          'imports-boundary': importsBoundary,
          'no-classname-concat': noClassnameConcat,
          'file-comment': fileComment,
          'no-import-blank-lines': noImportBlankLines,
          'tailwind-relative-spacing': tailwindRelativeSpacing,
        },
      },
    },
    files: ['src/**/*.ts', 'src/**/*.tsx'],
    rules: {
      'paperbrain/imports-boundary': 'error',
      'paperbrain/file-comment': 'error',
      'paperbrain/no-import-blank-lines': 'error',
    },
  },
  {
    files: ['src/renderer/**/*.ts', 'src/renderer/**/*.tsx'],
    rules: {
      'paperbrain/no-classname-concat': 'error',
      'paperbrain/tailwind-relative-spacing': 'warn',
    },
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
