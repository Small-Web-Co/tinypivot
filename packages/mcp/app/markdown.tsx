import type { Claim } from '../src/studio-protocol'
import type { StudioStep } from './runs'
import React from 'react'
import { markClaims } from './runs'

/**
 * General Markdown & GFM/Obsidian callout renderer for Studio prose (Agent Chat & Notebook).
 * Preserves claim-verification highlighting order across inline formatting, tables, lists,
 * blockquotes, and generic `> [!TYPE]` callout cards.
 */

const INLINE_MARKDOWN = /(\*\*(?:[^*\n]|\*(?!\*))+\*\*|~~(?:[^~\n]|~(?!~))+~~|(?<!\*)\*[^*\n]+\*(?!\*)|`[^`\n]+`|\[[^\]\n]+\]\([^)\s]+\))/g
const ITALIC_MARKDOWN = /(?<!\*)\*([^*\n]+)\*(?!\*)/g
const LINK_MARKDOWN = /^\[([^\]\n]+)\]\(([^)\s]+)\)$/
const FENCED_CODE_BLOCK = /```[\w-]*\n([\s\S]*?)```/g

const TABLE_DIVIDER_RE = /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/
const HEADING_RE = /^(#{1,6})\s+(.+)$/
const BULLET_RE = /^\s*[-*•]\s+(.+)$/
const ORDERED_RE = /^\s*\d+\.\s+(.+)$/
const QUOTE_RE = /^\s*>\s?(.*)$/
const CALLOUT_OPEN_RE = /^\[!([a-z][\w-]*)\][+-]?(?:\s+(.*))?$/i
const KEY_VALUE_LINE_RE = /^[a-z][a-z\s]{0,24}:\s+\S/i
const HR_RE = /^\s*(?:---+|\*\*\*+)\s*$/
const MAX_BLOCK_DEPTH = 3

export type CalloutTone = 'info' | 'tip' | 'important' | 'warning' | 'caution' | 'muted'

const CALLOUT_TONES: Record<string, CalloutTone> = {
  NOTE: 'info',
  INFO: 'info',
  SUMMARY: 'info',
  ABSTRACT: 'info',
  TLDR: 'info',
  BLUF: 'info',
  EXAMPLE: 'info',
  QUOTE: 'info',

  TIP: 'tip',
  HINT: 'tip',
  SUCCESS: 'tip',
  CHECK: 'tip',
  DONE: 'tip',
  RECOMMENDATION: 'tip',
  RECOMMENDATIONS: 'tip',
  ACTION: 'tip',

  IMPORTANT: 'important',
  KEY: 'important',
  HIGHLIGHT: 'important',

  WARNING: 'warning',
  WARN: 'warning',
  ATTENTION: 'warning',
  CAVEAT: 'warning',
  CAVEATS: 'warning',
  QUESTION: 'warning',
  FAQ: 'warning',

  CAUTION: 'caution',
  DANGER: 'caution',
  ERROR: 'caution',
  FAILURE: 'caution',
  FAIL: 'caution',
  BUG: 'caution',
  ALERT: 'caution',

  SOURCE: 'muted',
  SOURCES: 'muted',
  PROVENANCE: 'muted',
  REFERENCE: 'muted',
  REFERENCES: 'muted',
  FOOTNOTE: 'muted',
  FOLLOWUP: 'muted',
  META: 'muted',
}

const UPPERCASE_ACRONYMS = new Set(['BLUF', 'FAQ', 'KPI', 'SQL', 'API', 'ROI', 'YOY', 'MOM'])

function isSafeHref(url: string): boolean {
  return /^(?:https?:\/\/|mailto:)/i.test(url.trim())
}

export function resolveCalloutTone(rawToken: string): CalloutTone {
  return CALLOUT_TONES[rawToken.toUpperCase()] ?? 'info'
}

export function formatCalloutTitle(rawToken: string): string {
  const upper = rawToken.toUpperCase()
  if (upper === 'TLDR')
    return 'TL;DR'
  if (UPPERCASE_ACRONYMS.has(upper))
    return upper
  return rawToken
    .split(/[_-]+/)
    .filter(Boolean)
    .map(word => (UPPERCASE_ACRONYMS.has(word.toUpperCase())
      ? word.toUpperCase()
      : word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()))
    .join(' ')
}

function isCustomCalloutTitle(trailing: string, hasFollowingBody: boolean): boolean {
  if (!trailing || !hasFollowingBody)
    return false
  if (trailing.length > 64)
    return false
  if (/[.?!]$/.test(trailing))
    return false
  if (/\*\*|~~|`|\]\(/.test(trailing))
    return false
  if (KEY_VALUE_LINE_RE.test(trailing))
    return false
  return true
}

function ClaimMark({ claim }: { claim: Claim }) {
  if (claim.status !== 'found')
    return <span className="tp-claim-neutral">{claim.text}</span>
  const title = `Verified in data: ${claim.where}`
  return <mark className="tp-claim tp-claim-found" title={title}>{claim.text}</mark>
}

function renderInlineSegment(
  segment: string,
  index: number,
  renderPlain: (part: string, key: number) => React.ReactNode,
): React.ReactNode {
  if (segment.startsWith('**')) {
    const inner = segment.slice(2, -2)
    return (
      <strong key={index}>
        {inner.split(ITALIC_MARKDOWN).map((sub, i) => (
          i % 2 === 1
            ? <em key={i}>{renderPlain(sub, index * 100 + i)}</em>
            : <React.Fragment key={i}>{renderPlain(sub, index * 100 + i)}</React.Fragment>
        ))}
      </strong>
    )
  }
  if (segment.startsWith('~~'))
    return <del key={index}>{renderPlain(segment.slice(2, -2), index)}</del>
  if (segment.startsWith('*'))
    return <em key={index}>{renderPlain(segment.slice(1, -1), index)}</em>
  if (segment.startsWith('`'))
    return <code key={index}>{segment.slice(1, -1)}</code>
  const link = LINK_MARKDOWN.exec(segment)
  if (link) {
    const label = link[1]
    const href = link[2]
    if (isSafeHref(href)) {
      return (
        <a key={index} className="tp-run-link" href={href} target="_blank" rel="noopener noreferrer">
          {renderPlain(label, index)}
        </a>
      )
    }
    return <React.Fragment key={index}>{renderPlain(segment, index)}</React.Fragment>
  }
  return <React.Fragment key={index}>{renderPlain(segment, index)}</React.Fragment>
}

/** Bold, italic, strikethrough, inline code, and safe links. */
export function renderInline(text: string): React.ReactNode[] {
  return text.split(INLINE_MARKDOWN).map((part, index) => (
    index % 2 === 0
      ? part
      : renderInlineSegment(part, index, plain => plain)
  ))
}

/**
 * Answer prose with inline Markdown and each quoted number marked. Marks go inside the
 * Markdown so a number in bold, strikethrough, or a link keeps its formatting intact.
 */
function answerProse(text: string, queue: Claim[]): React.ReactNode[] {
  const mark = (part: string, key: number): React.ReactNode[] => {
    const here: Claim[] = []
    let rest = part
    while (queue.length > 0 && rest.includes(queue[0].text)) {
      rest = rest.slice(rest.indexOf(queue[0].text) + queue[0].text.length)
      here.push(queue.shift()!)
    }
    return markClaims(part, here).map((piece, index) => (
      typeof piece === 'string' ? piece : <ClaimMark key={`${key}-${index}`} claim={piece} />
    ))
  }
  return text.split(INLINE_MARKDOWN).map((segment, index) => (
    index % 2 === 0
      ? <React.Fragment key={index}>{mark(segment, index)}</React.Fragment>
      : renderInlineSegment(segment, index, mark)
  ))
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return trimmed.split('|').map(cell => cell.trim())
}

function tableAlignments(dividerLine: string): Array<'left' | 'center' | 'right'> {
  return splitTableRow(dividerLine).map((cell) => {
    const starts = cell.startsWith(':')
    const ends = cell.endsWith(':')
    if (starts && ends)
      return 'center'
    if (ends)
      return 'right'
    return 'left'
  })
}

function isTableStart(lines: string[], idx: number): boolean {
  if (idx + 1 >= lines.length)
    return false
  return lines[idx].includes('|') && TABLE_DIVIDER_RE.test(lines[idx + 1])
}

function renderQuoteOrCallout(
  qLines: string[],
  queue: Claim[],
  keyRef: { n: number },
  depth: number,
): React.ReactNode {
  const firstTrimmed = (qLines[0] ?? '').trim()
  const calloutMatch = CALLOUT_OPEN_RE.exec(firstTrimmed)

  if (calloutMatch) {
    const rawToken = calloutMatch[1]
    const trailing = (calloutMatch[2] ?? '').trim()
    const restLines = qLines.slice(1)
    const hasFollowingBody = restLines.some(line => line.trim().length > 0)
    const useCustomTitle = isCustomCalloutTitle(trailing, hasFollowingBody)

    const title = useCustomTitle ? trailing : formatCalloutTitle(rawToken)
    const bodyLines = useCustomTitle
      ? restLines
      : trailing
        ? [trailing, ...restLines]
        : restLines
    const tone = resolveCalloutTone(rawToken)
    const bodyText = bodyLines.join('\n').trim()

    return (
      <aside
        key={keyRef.n++}
        className={`tp-run-callout is-${tone}`}
        data-callout={rawToken.toLowerCase()}
        role="note"
      >
        <div className="tp-run-callout-title">{title}</div>
        {bodyText && (
          <div className="tp-run-callout-body">
            {depth < MAX_BLOCK_DEPTH
              ? renderMarkdownChunk(bodyText, queue, keyRef, depth + 1)
              : <p>{answerProse(bodyText, queue)}</p>}
          </div>
        )}
      </aside>
    )
  }

  const bodyText = qLines.join('\n').trim()
  return (
    <blockquote key={keyRef.n++} className="tp-run-quote">
      {depth < MAX_BLOCK_DEPTH
        ? renderMarkdownChunk(bodyText, queue, keyRef, depth + 1)
        : answerProse(bodyText, queue)}
    </blockquote>
  )
}

/** Parses one prose chunk (between fenced code blocks) into full Markdown blocks, preserving claim order. */
function renderMarkdownChunk(
  chunk: string,
  queue: Claim[],
  keyRef: { n: number },
  depth = 0,
): React.ReactNode[] {
  const lines = chunk.split('\n')
  const out: React.ReactNode[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      i++
      continue
    }

    // GFM pipe table
    if (isTableStart(lines, i)) {
      const headers = splitTableRow(lines[i])
      const aligns = tableAlignments(lines[i + 1])
      i += 2
      const bodyRows: string[][] = []
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
        bodyRows.push(splitTableRow(lines[i]))
        i++
      }
      out.push(
        <div key={keyRef.n++} className="tp-run-table-wrap">
          <table className="tp-run-table">
            <thead>
              <tr>
                {headers.map((cell, ci) => (
                  <th key={ci} style={{ textAlign: aligns[ci] ?? 'left' }}>{answerProse(cell, queue)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {bodyRows.map((row, ri) => (
                <tr key={ri}>
                  {headers.map((_, ci) => (
                    <td key={ci} style={{ textAlign: aligns[ci] ?? 'left' }}>{answerProse(row[ci] ?? '', queue)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      )
      continue
    }

    // Horizontal rule
    if (HR_RE.test(line)) {
      out.push(<hr key={keyRef.n++} className="tp-run-hr" />)
      i++
      continue
    }

    // Heading (# .. ######)
    const heading = HEADING_RE.exec(line.trim())
    if (heading) {
      out.push(<h4 key={keyRef.n++} className={`tp-run-h tp-run-h${heading[1].length}`}>{answerProse(heading[2], queue)}</h4>)
      i++
      continue
    }

    // Blockquote or generic GFM/Obsidian `[!TYPE]` callout
    if (QUOTE_RE.test(line)) {
      const qLines: string[] = []
      while (i < lines.length && QUOTE_RE.test(lines[i])) {
        const inner = QUOTE_RE.exec(lines[i])?.[1] ?? ''
        // A new `> [!TYPE]` header starts a fresh sibling callout instead of merging.
        if (qLines.length > 0 && CALLOUT_OPEN_RE.test(inner.trim()))
          break
        qLines.push(inner)
        i++
      }
      out.push(renderQuoteOrCallout(qLines, queue, keyRef, depth))
      continue
    }

    // Unordered list
    if (BULLET_RE.test(line)) {
      const items: string[] = []
      while (i < lines.length && BULLET_RE.test(lines[i])) {
        items.push(BULLET_RE.exec(lines[i])?.[1] ?? '')
        i++
      }
      out.push(
        <ul key={keyRef.n++} className="tp-run-list">
          {items.map((item, idx) => <li key={idx}>{answerProse(item, queue)}</li>)}
        </ul>,
      )
      continue
    }

    // Ordered list
    if (ORDERED_RE.test(line)) {
      const items: string[] = []
      while (i < lines.length && ORDERED_RE.test(lines[i])) {
        items.push(ORDERED_RE.exec(lines[i])?.[1] ?? '')
        i++
      }
      out.push(
        <ol key={keyRef.n++} className="tp-run-list tp-run-olist">
          {items.map((item, idx) => <li key={idx}>{answerProse(item, queue)}</li>)}
        </ol>,
      )
      continue
    }

    // Regular paragraph: gather consecutive plain lines until blank line or block starter.
    const paraLines: string[] = []
    while (
      i < lines.length
      && lines[i].trim() !== ''
      && !isTableStart(lines, i)
      && !HEADING_RE.test(lines[i].trim())
      && !BULLET_RE.test(lines[i])
      && !ORDERED_RE.test(lines[i])
      && !QUOTE_RE.test(lines[i])
      && !HR_RE.test(lines[i])
    ) {
      paraLines.push(lines[i])
      i++
    }
    if (paraLines.length > 0)
      out.push(<p key={keyRef.n++}>{answerProse(paraLines.join('\n'), queue)}</p>)
  }

  return out
}

/** Splits an answer into Markdown blocks (tables, lists, headings, callouts, quotes, paragraphs) and fenced code blocks while preserving claim order. */
export function renderAnswerBlocks(text: string, claims: Claim[]): React.ReactNode[] {
  const queue = [...claims]
  const blocks: React.ReactNode[] = []
  let lastIndex = 0
  const keyRef = { n: 0 }
  for (const match of text.matchAll(FENCED_CODE_BLOCK)) {
    const start = match.index ?? 0
    const before = text.slice(lastIndex, start).trim()
    if (before)
      blocks.push(...renderMarkdownChunk(before, queue, keyRef))
    const code = (match[1] ?? '').trimEnd()
    blocks.push(<pre key={keyRef.n++} className="tp-run-code"><code>{code}</code></pre>)
    lastIndex = start + match[0].length
  }
  const tail = text.slice(lastIndex).trim()
  if (tail)
    blocks.push(...renderMarkdownChunk(tail, queue, keyRef))
  else if (blocks.length === 0)
    blocks.push(<p key={keyRef.n++}>{answerProse('', queue)}</p>)
  return blocks
}

/** The agent's answer, with matched data values subtly annotated (hard-number breakdown lives in the Data Check modal). */
export function AnswerText({ step }: { step: StudioStep }) {
  const claims = step.claims ?? []
  return (
    <div className="tp-run-answer">
      {renderAnswerBlocks(step.why ?? '', claims)}
    </div>
  )
}
