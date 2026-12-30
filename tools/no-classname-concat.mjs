import ts from 'typescript'

export default {
  meta: {
    schema: [],
    messages: { concat: '类名禁止使用模板字符串或字符串相加。静态类名用普通字符串，多个类名用 cn() 分别传入。' },
  },
  create(context) {
    const services = context.sourceCode.parserServices
    function check(node) {
      switch (node?.type) {
        case 'BinaryExpression': {
          if (node.operator !== '+')
            return
          const type = services.program.getTypeChecker().getTypeAtLocation(services.esTreeNodeToTSNodeMap.get(node))
          if (!(type.flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.BigIntLike)))
            context.report({ node, messageId: 'concat' })
          break
        }
        case 'TemplateLiteral':
          context.report({ node, messageId: 'concat' })
          break
        case 'ConditionalExpression':
          check(node.consequent)
          check(node.alternate)
          break
        case 'LogicalExpression':
          if (node.operator !== '&&')
            check(node.left)
          check(node.right)
          break
        case 'ArrayExpression':
          node.elements.forEach(check)
          break
        case 'ObjectExpression':
          for (const property of node.properties) {
            check(property.type === 'SpreadElement'
              ? property.argument
              : property.key)
          }
          break
        case 'SpreadElement':
          check(node.argument)
          break
        case 'TSAsExpression':
        case 'TSSatisfiesExpression':
        case 'TSNonNullExpression':
        case 'TSTypeAssertion':
          check(node.expression)
          break
      }
    }
    return {
      'JSXAttribute[name.name="className"] > JSXExpressionContainer': node => check(node.expression),
      'CallExpression[callee.name="cn"]': node => node.arguments.forEach(check),
    }
  },
}
