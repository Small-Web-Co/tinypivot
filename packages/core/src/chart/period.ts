/** Readable names for ISO period labels, so an axis says "Jan" and a sentence says "Jan 2026". */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const ISO_PERIOD_RE = /^(\d{4})-(\d{2})(?:-(\d{2})(?:[T ]00:00(?::00(?:\.0+)?)?(?:Z|\+00(?::?00)?)?)?)?$/

interface IsoPeriod {
  year: string
  month: string
  day: number | null
}

function parseIsoPeriod(label: string): IsoPeriod | null {
  const match = ISO_PERIOD_RE.exec(label.trim())
  const month = match ? MONTHS[Number(match[2]) - 1] : undefined
  return match && month ? { year: match[1], month, day: match[3] ? Number(match[3]) : null } : null
}

/** "2026-01" → "Jan 2026", "2026-01-05" → "Jan 5, 2026"; any other label comes back unchanged. */
export function formatPeriodLabel(label: string): string {
  const period = parseIsoPeriod(label)
  if (!period)
    return label
  return period.day === null ? `${period.month} ${period.year}` : `${period.month} ${period.day}, ${period.year}`
}

/**
 * Axis text for the labels at `shown` (every `step`-th one): the month or day, with the year on
 * a second line only where it changes. Labels that are not all ISO periods are left alone.
 */
export function periodAxisLabels(labels: readonly string[], step = 1): string[] {
  const periods = labels.map(parseIsoPeriod)
  if (periods.length === 0 || periods.includes(null))
    return [...labels]
  let lastYear = ''
  return (periods as IsoPeriod[]).map((period, i) => {
    const text = period.day === null ? period.month : `${period.month} ${period.day}`
    if (i % step !== 0)
      return text
    const newYear = period.year !== lastYear
    lastYear = period.year
    return newYear ? `${text}\n${period.year}` : text
  })
}
