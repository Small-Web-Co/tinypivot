const SCALAR_LITERAL_RE = /^(?:'(?:''|[^'])*'|-?\d+(?:\.\d+)?|TRUE|FALSE|NULL)$/i

/**
 * Splits a parenthesised SQL literal list into individual scalar tokens, returning `null` if the
 * body contains anything other than comma-separated scalar literals (e.g. a subquery or call).
 */
function parseScalarList(body: string): string[] | null {
  const items: string[] = []
  let i = 0
  const len = body.length
  while (i < len) {
    while (i < len && /\s/.test(body[i]))
      i++
    if (i >= len)
      break
    let token = ''
    if (body[i] === '\'') {
      let j = i + 1
      while (j < len) {
        if (body[j] === '\'' && body[j + 1] === '\'') {
          j += 2
          continue
        }
        if (body[j] === '\'') {
          j++
          break
        }
        j++
      }
      if (j > len || body[j - 1] !== '\'')
        return null
      token = body.slice(i, j)
      i = j
    }
    else {
      let j = i
      while (j < len && body[j] !== ',' && !/\s/.test(body[j]))
        j++
      token = body.slice(i, j)
      i = j
    }
    if (!SCALAR_LITERAL_RE.test(token))
      return null
    items.push(token)
    while (i < len && /\s/.test(body[i]))
      i++
    if (i < len) {
      if (body[i] !== ',')
        return null
      i++
    }
  }
  return items.length >= 2 ? items : null
}

/**
 * Wraps long `IN (...)` scalar literal lists horizontally (up to `maxWidth` chars per line)
 * instead of putting each value on its own vertical line. Subqueries and expressions are untouched.
 */
export function compactSqlInLists(sql: string, maxWidth = 88): string {
  return sql.replace(/\b(IN)\s*\(([^()]+)\)/gi, (match, kw: string, body: string, offset: number, full: string) => {
    const items = parseScalarList(body)
    if (!items)
      return match
    const lineStart = full.lastIndexOf('\n', offset - 1) + 1
    const prefixBeforeIn = full.slice(lineStart, offset)
    const indentMatch = /^(\s*)/.exec(prefixBeforeIn)
    const baseIndent = indentMatch ? indentMatch[1] : ''
    const singleLine = `${kw.toUpperCase()} (${items.join(', ')})`
    if (prefixBeforeIn.length + singleLine.length <= maxWidth)
      return singleLine

    const itemIndent = `${baseIndent}  `
    const lines: string[] = []
    let current = itemIndent
    for (let idx = 0; idx < items.length; idx++) {
      const piece = idx < items.length - 1 ? `${items[idx]},` : items[idx]
      const sep = current === itemIndent ? '' : ' '
      if (current !== itemIndent && current.length + sep.length + piece.length > maxWidth) {
        lines.push(current)
        current = `${itemIndent}${piece}`
      }
      else {
        current += `${sep}${piece}`
      }
    }
    if (current.trim().length > 0)
      lines.push(current)
    return `${kw.toUpperCase()} (\n${lines.join('\n')}\n${baseIndent})`
  })
}
