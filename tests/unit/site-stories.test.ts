import { describe, expect, it } from 'vitest'
import { storyPages, storyTheme } from '../../demo/site/storyPages'
import { checkInfographic, isInfographicConfig } from '../../packages/core/src'

describe('the homepage story pages', () => {
  it.each(storyPages.map(page => [page.id, page] as const))('%s is a page the library accepts, with every fact filled in', (_id, page) => {
    expect(isInfographicConfig(page.config)).toBe(true)
    const { errors, text } = checkInfographic(page.config, page.rows)
    expect(errors).toEqual([])
    expect(text.join(' ')).not.toMatch(/[{}?]/)
  })

  it('says what its sample rows say', () => {
    const says = Object.fromEntries(storyPages.map(page => [page.id, checkInfographic(page.config, page.rows).text.join(' ')]))
    expect(says.why).toContain('led by South')
    // The desk hours are written in the page's words, so they must match the rows.
    const clock = storyPages.find(page => page.id === 'clock')!
    expect(clock.rows.filter(row => row.desk === 'Open').map(row => row.hour)).toEqual(Array.from({ length: 10 }, (_, i) => `${i + 8}:00`))
    expect(says.clock).toContain('peak at 20:00')
    expect(says.launch).toContain('Yuzu went from nothing to the best seller')
    expect(says.swarm).toContain('Station')
  })

  it('gives each page its own theme, light and dark', () => {
    expect(new Set(storyPages.map(page => page.theme)).size).toBe(storyPages.length)
    expect(new Set(storyPages.map(page => storyTheme(page).isDark)).size).toBe(2)
  })
})
