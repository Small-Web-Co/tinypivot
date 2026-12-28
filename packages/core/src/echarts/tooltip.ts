export interface TooltipLine {
  label: string
  value: string
  color?: string
}

function el(className: string, content = ''): HTMLElement {
  const node = document.createElement('div')
  node.className = className
  node.textContent = content
  return node
}

/** Tooltip body as DOM nodes: labels come from the user's data, so they are only ever set as text. */
export function tooltipNode(title: string, lines: TooltipLine[], notes: string[] = []): HTMLElement {
  const root = el('vpg-ec-tip')
  root.append(el('vpg-ec-tip-title', title))
  for (const line of lines) {
    const row = el('vpg-ec-tip-row')
    const dot = el('vpg-ec-tip-dot')
    if (line.color)
      dot.style.background = line.color
    else
      dot.hidden = true
    row.append(dot, el('vpg-ec-tip-label', line.label), el('vpg-ec-tip-value', line.value))
    root.append(row)
  }
  for (const note of notes)
    root.append(el('vpg-ec-tip-note', note))
  return root
}
