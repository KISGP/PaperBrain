export default {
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
}
