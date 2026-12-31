import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const base = 'src/renderer'
const themes = ['classic', 'glass']
const slots = new Map()
const materials = fs.readFileSync(path.join(base, 'themes/glass/materials.css'), 'utf8')
const surfaceClasses = new Set(Array.from(materials.matchAll(/\[data-glass-surface="([\w-]+)"\]/g), match => `glass:surface-${match[1]}`))
const visual = /(?:^|:)!?(?:bg-|text-(?!left$|center$|right$|start$|end$)|font-|rounded(?:-|$)|shadow(?:-|$)|border(?:-|$)|ring(?:-|$)|opacity-|outline-|backdrop-|transition(?:-|$)|duration-|animate-|leading-|tracking-|gap-|[mp][xytrblse]?-(?![a-z]{2,}-))/

function report(file, line, reason) {
  console.error(`${base}/${file}:${line} ${reason}`)
  process.exitCode = 1
}

function checkParts(file, source, theme) {
  const keys = new Set()
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement))
      continue
    for (const field of statement.declarationList.declarations) {
      if (!field.initializer || !ts.isObjectLiteralExpression(field.initializer))
        continue
      for (const part of field.initializer.properties) {
        const line = source.getLineAndCharacterOfPosition(part.getStart()).line + 1
        if (!ts.isPropertyAssignment(part) || !ts.isStringLiteral(part.initializer)) {
          report(file, line, '部件样式需要静态字符串，供 Tailwind 扫描')
          continue
        }
        keys.add(`${field.name.getText()}.${part.name.getText()}`)
        const tokens = part.initializer.text.split(/\s+/)
        const surfaces = tokens.filter(token => token.startsWith('glass:surface-'))
        if (surfaces.length > 1)
          report(file, line, '一个部件只能使用一种玻璃材质预设')
        for (const surface of surfaces) {
          if (!surfaceClasses.has(surface))
            report(file, line, `materials.css 中没有对应的玻璃材质预设 ${surface}`)
        }
        if (surfaces.length && tokens.some(token => /^glass:!?(?:bg-|shadow(?:-|$)|backdrop-)/.test(token)))
          report(file, line, '玻璃材质的底色、阴影和滤镜由 materials.css 统一维护')
        for (const token of tokens) {
          if (token && !token.startsWith(`${theme}:`))
            report(file, line, `部件样式缺少 ${theme}: 前缀，发现 ${token}`)
        }
      }
    }
  }
  slots.set(file, keys)
}

function checkComponent(file, source) {
  function inspect(node) {
    if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) {
      const text = node.text
      const token = text.split(/\s+/).find(value => value.startsWith('glass:surface-') || (visual.test(value) && !/^pb-[a-z]/.test(value)))
      const comparison = ts.isBinaryExpression(node.parent) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(node.parent.operatorToken.kind)
      if (token && !comparison) {
        const context = ts.findAncestor(node, n => ts.isJsxAttribute(n) || ts.isCallExpression(n) || ts.isVariableDeclaration(n))
        const name = context && (ts.isCallExpression(context)
          ? context.expression
          : context.name).getText()
        if (name && /className|cls$|class$|^cn$|^cva$/i.test(name))
          report(file, source.getLineAndCharacterOfPosition(node.getStart()).line + 1, `视觉类 ${token} 应移到主题部件`)
      }
    }
    ts.forEachChild(node, inspect)
  }
  inspect(source)
}

for (const entry of fs.readdirSync(base, { recursive: true })) {
  const file = entry.split(path.sep).join('/')
  if (file.startsWith('styles/'))
    report(file, 1, '样式统一归入 themes，跨主题基础规则放在 themes/shared')
  const shared = file.startsWith('themes/shared/')
  const owner = themes.find(t => file.startsWith(`themes/${t}/`))
  if ((owner || shared) && file.endsWith('.css')) {
    const lines = fs.readFileSync(path.join(base, file), 'utf8').split('\n')
    lines.forEach((line, index) => {
      const name = line.match(/@keyframes\s+([\w-]+)/)?.[1]
      if (shared && (name || line.includes('data-ui-style')))
        report(file, index + 1, '共享样式不能定义主题关键帧或选择具体主题')
      if (owner && name && !name.startsWith(`${owner}-`))
        report(file, index + 1, `关键帧 ${name} 缺少 ${owner}- 前缀`)
      if (owner === 'glass' && file !== 'themes/glass/materials.css' && /(?:backdrop-filter|--glass-[\w-]+|--surface-tint)\s*:/.test(line))
        report(file, index + 1, '玻璃材质变量和背景滤镜统一放在 materials.css')
      if (themes.some(t => t !== owner && (line.includes(`data-ui-style="${t}"`) || line.includes(`../${t}/`))))
        report(file, index + 1, '主题样式跨目录引用或选择了另一套主题')
    })
  }
  if (!/\.tsx?$/.test(file))
    continue
  const source = ts.createSourceFile(file, fs.readFileSync(path.join(base, file), 'utf8'), ts.ScriptTarget.Latest, true)
  const theme = themes.find(t => file.startsWith(`themes/${t}/parts/`))
  if (theme)
    checkParts(file, source, theme)
  else if (shared || !file.startsWith('themes/'))
    checkComponent(file, source)
}

for (const [file, keys] of slots) {
  const [, theme] = file.split('/')
  const other = file.replace(`/${theme}/`, `/${themes.find(t => t !== theme)}/`)
  for (const key of keys) {
    if (!slots.get(other)?.has(key))
      report(other, 1, `缺少与 ${file} 对应的部件 ${key}`)
  }
}
if (!process.exitCode)
  process.stdout.write('主题部件键、作用域前缀、关键帧和组件中的静态视觉类检查通过。\n')
