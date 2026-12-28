/** The download menu in the corner of a chart: PNG, SVG or the plotted numbers as CSV. */

export interface ChartMenuSource {
  /** The drawn chart as an SVG data URL */
  svg: () => string
  size: () => { width: number, height: number }
  surface: () => string
  table: () => Array<Array<string | number | null>>
}

function save(href: string, filename: string): void {
  const link = document.createElement('a')
  link.href = href
  link.download = filename
  link.click()
}

/** One CSV cell. Text that a spreadsheet would run as a formula gets a leading quote. */
export function csvCell(value: string | number | null): string {
  if (value === null)
    return ''
  if (typeof value === 'number')
    return String(value)
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

async function savePng(source: ChartMenuSource): Promise<void> {
  const { width, height } = source.size()
  const image = new Image()
  image.src = source.svg()
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = width * 2
  canvas.height = height * 2
  const ctx = canvas.getContext('2d')
  if (!ctx)
    return
  ctx.fillStyle = source.surface()
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
  save(canvas.toDataURL('image/png'), 'chart.png')
}

export function createChartMenu(source: ChartMenuSource): HTMLElement {
  const root = document.createElement('details')
  root.className = 'vpg-ec-menu'
  const summary = document.createElement('summary')
  summary.title = 'Download chart'
  summary.setAttribute('aria-label', 'Download chart')
  summary.textContent = '⋯'
  const list = document.createElement('div')
  list.className = 'vpg-ec-menu-list'
  const add = (label: string, run: () => void): void => {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = label
    button.addEventListener('click', () => {
      root.removeAttribute('open')
      run()
    })
    list.append(button)
  }
  add('PNG', () => {
    savePng(source).catch((error: unknown) => console.error('Could not save the chart as PNG', error))
  })
  add('SVG', () => save(source.svg(), 'chart.svg'))
  add('CSV', () => {
    const csv = source.table().map(row => row.map(csvCell).join(',')).join('\n')
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
    save(url, 'chart-data.csv')
    setTimeout(() => URL.revokeObjectURL(url), 5000)
  })
  root.append(summary, list)
  return root
}
