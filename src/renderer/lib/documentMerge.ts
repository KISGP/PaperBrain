interface Edit {
  start: number
  end: number
  lines: string[]
}

function changes(base: string[], next: string[]): Edit[] | null {
  let start = 0
  let a = base.length
  let b = next.length
  while (start < a && base[start] === next[start]) start++
  while (a > start && b > start && base[a - 1] === next[b - 1]) {
    a--
    b--
  }
  const width = b - start + 1
  // 限制最长公共子序列的内存，超出预算时保留双方内容交给用户。
  if ((a - start + 1) * width > 4000000)
    return null
  const table = new Uint32Array((a - start + 1) * width)
  const at = (i: number, j: number) => (i - start) * width + j - start
  for (let i = a - 1; i >= start; i--) {
    for (let j = b - 1; j >= start; j--) {
      table[at(i, j)] = base[i] === next[j]
        ? 1 + table[at(i + 1, j + 1)]
        : Math.max(table[at(i + 1, j)], table[at(i, j + 1)])
    }
  }
  const edits: Edit[] = []
  let i = start
  let j = start
  while (i < a || j < b) {
    if (i < a && j < b && base[i] === next[j]) {
      i++
      j++
      continue
    }
    const from = i
    const offset = j
    while (i < a || j < b) {
      if (i < a && j < b && base[i] === next[j])
        break
      if (j === b || (i < a && table[at(i + 1, j)] >= table[at(i, j + 1)]))
        i++
      else
        j++
    }
    edits.push({
      start: from,
      end: i,
      lines: next.slice(offset, j),
    })
  }
  return edits
}

/**
 * @description 将两边的行级修改映射到共同版本，冲突时返回空值。
 */
export function mergeDocument(base: string, local: string, disk: string): string | null {
  if (local === base || local === disk)
    return disk
  if (disk === base)
    return local
  const lines = base.split('\n')
  const left = changes(lines, local.split('\n'))
  const right = changes(lines, disk.split('\n'))
  if (!left || !right)
    return null
  const result: string[] = []
  let cursor = 0
  let previous: Edit | undefined
  for (const edit of [
    ...left,
    ...right,
  ].sort((x, y) => x.start - y.start)) {
    if (previous && previous.start === edit.start) {
      if (previous.end === edit.end && previous.lines.length === edit.lines.length && previous.lines.every((line, index) => line === edit.lines[index]))
        continue
      return null
    }
    if (edit.start < cursor)
      return null
    for (let i = cursor; i < edit.start; i++) result.push(lines[i])
    for (const line of edit.lines) result.push(line)
    cursor = edit.end
    previous = edit
  }
  return result.concat(lines.slice(cursor)).join('\n')
}
