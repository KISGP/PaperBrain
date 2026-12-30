export default {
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
}
