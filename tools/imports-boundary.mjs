import fs from 'node:fs'
import path from 'node:path'

// 域门面集合：src/main 下所有 index.ts 所在目录（domains 递归 + tabs）。
const facadeDirList = ['src/main/tabs']
{
  const scan = (dir) => {
    const ents = fs.readdirSync(dir, { withFileTypes: true })
    for (const ent of ents) {
      if (!ent.isDirectory())
        continue
      const sub = `${dir}/${ent.name}`
      if (fs.existsSync(`${sub}/index.ts`))
        facadeDirList.push(sub)
      scan(sub)
    }
  }
  scan('src/main/domains')
  facadeDirList.sort((a, b) => b.length - a.length)
}

// 导入边界：.. 相对路径一律别名化；域外不得深引门面内部模块；项目内禁 import *（第三方命名空间放行）。
export default {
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
      ExportAllDeclaration: node => checkSource(node.source),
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
}
