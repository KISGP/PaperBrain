export default {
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
}
