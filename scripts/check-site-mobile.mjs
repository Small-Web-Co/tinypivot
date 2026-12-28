#!/usr/bin/env node
/**
 * Mobile layout check for the built marketing site (run after `pnpm build:demo`).
 *
 * Serves dist-demo/ with `vite preview`, opens every URL in sitemap.xml at
 * 375×812 and fails when:
 *  - the page is wider than the viewport (sideways scrolling), or
 *  - a button, link or field is cut off by a box that cannot scroll to it, or is
 *    stretched far past the height of a control, or
 *  - on `/`, the hero install "Copy" button is below the first screen.
 *
 * On `/ui` the live grid is checked in each of its views, not only the first.
 *
 * Uses playwright-core with the locally installed Chrome (or CHROME_PATH).
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { preview } from 'vite'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const VIEWPORT = { width: 375, height: 812 }
/** Problems listed per page; one broken row can hold dozens of controls. */
const SHOWN = 12

function sitemapPaths() {
  const xml = readFileSync(resolve(ROOT, 'dist-demo/sitemap.xml'), 'utf-8')
  return [...xml.matchAll(/<loc>https:\/\/tiny-pivot\.com([^<]*)<\/loc>/g)].map(m => m[1] || '/')
}

async function launchBrowser() {
  const executablePath = process.env.CHROME_PATH
  return executablePath
    ? chromium.launch({ executablePath })
    : chromium.launch({ channel: 'chrome' })
}

/** Controls a finger cannot reach: clipped by a box that hides its overflow, or stretched out of shape. */
function findBrokenControls() {
  const problems = []
  for (const el of document.querySelectorAll('main :is(button, a, select, input)')) {
    const rect = el.getBoundingClientRect()
    if (!rect.width || !rect.height || !el.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
      continue
    const name = `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') || el.title || el.textContent).trim().replace(/\s+/g, ' ').slice(0, 40)}"`
    if (/^(?:BUTTON|SELECT|INPUT)$/.test(el.tagName) && rect.height > 160)
      problems.push(`${name} is ${Math.round(rect.height)}px tall`)
    for (let box = el.parentElement; box; box = box.parentElement) {
      const overflow = getComputedStyle(box).overflowX
      if (overflow === 'auto' || overflow === 'scroll')
        break
      const edge = box.getBoundingClientRect().right
      if (overflow !== 'visible' && rect.right > edge + 1) {
        problems.push(`${name} is cut off by ${Math.round(rect.right - edge)}px`)
        break
      }
    }
  }
  return problems
}

/** Opens each view of the live grid on /ui and checks its controls there. */
async function checkLiveGrid(page) {
  const problems = []
  await page.waitForSelector('#demo .vpg-view-btn')
  for (const view of ['Grid', 'Pivot', 'Chart']) {
    await page.locator('#demo .vpg-view-btn', { hasText: view }).click()
    await page.waitForTimeout(300)
    problems.push(...(await page.evaluate(findBrokenControls)).map(p => `${view} view: ${p}`))
  }
  return problems
}

async function checkPage(page, baseUrl, path) {
  await page.goto(baseUrl + path, { waitUntil: 'networkidle' })
  const layout = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    copyBottom: document.querySelector('#install .cmd-copy')?.getBoundingClientRect().bottom ?? null,
  }))
  const problems = []
  if (layout.scrollWidth > layout.clientWidth)
    problems.push(`page is ${layout.scrollWidth}px wide in a ${layout.clientWidth}px viewport`)
  if (path === '/' && (layout.copyBottom === null || layout.copyBottom > VIEWPORT.height))
    problems.push(`install Copy button is not on the first screen (bottom: ${layout.copyBottom})`)
  problems.push(...(path === '/ui' ? await checkLiveGrid(page) : await page.evaluate(findBrokenControls)))
  return problems
}

async function main() {
  const server = await preview({ configFile: resolve(ROOT, 'vite.demo.config.ts'), preview: { port: 0 } })
  const baseUrl = server.resolvedUrls.local[0].replace(/\/$/, '')
  const browser = await launchBrowser()
  const page = await browser.newPage({ viewport: VIEWPORT, isMobile: true, hasTouch: true })

  let failures = 0
  try {
    for (const path of sitemapPaths()) {
      const problems = await checkPage(page, baseUrl, path)
      failures += problems.length
      console.log(`${problems.length ? '✗' : '✓'} ${path}${problems.slice(0, SHOWN).map(p => `\n    ${p}`).join('')}${problems.length > SHOWN ? `\n    …and ${problems.length - SHOWN} more` : ''}`)
    }
  }
  finally {
    await browser.close()
    await new Promise(done => server.httpServer.close(done))
  }

  if (failures) {
    console.error(`\n${failures} mobile layout problem(s).`)
    process.exit(1)
  }
  console.log('\nAll pages fit a 375px viewport, with every control in reach.')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
