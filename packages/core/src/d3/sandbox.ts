/**
 * The sandbox for visuals an agent writes itself (`customSpec.code`, and the `html` and `code`
 * blocks of an infographic).
 *
 * Code and markup run inside `<iframe sandbox="allow-scripts">` with an opaque `null` origin and a
 * locked-down CSP (`default-src 'none'`): no access to the page, cookies, storage or network.
 * D3 travels inside the frame. The frame tells the page three things: its content height, an
 * error, and a picture of itself when an export asks for one.
 */
import type { D3ChartTheme } from '../chart/d3-theme.js'

export interface SandboxOptions {
  /** JavaScript run with `({ root, svg, d3, data, width, height, theme, fmt })` */
  code?: string
  /** Markup placed in `root` before the code runs */
  html?: string
  css?: string
  data: Record<string, unknown>[]
  width: number
  height: number
  theme: D3ChartTheme
  /** Let the frame grow and shrink with its content instead of keeping `height` */
  autoHeight?: boolean
  onError?: (message: string) => void
}

export interface SandboxHandle {
  destroy: () => void
  /** What the frame shows right now, as XHTML; `null` when it does not answer */
  snapshot: () => Promise<string | null>
}

const MIN_HEIGHT = 40
const MAX_HEIGHT = 6000
const SNAPSHOT_TIMEOUT_MS = 1500

const SANDBOX_RUNTIME_JS = String.raw`
(function () {
  var say = function (type, body) { window.parent.postMessage(Object.assign({ type: type }, body), '*'); };
  var root = document.getElementById('tp-root');
  var svgEl = document.getElementById('tp-svg');
  var errEl = document.getElementById('tp-err');
  var markup = root.innerHTML;
  var fail = function (err) {
    var text = err && err.message ? err.message : String(err);
    errEl.textContent = 'This visual could not be drawn: ' + text;
    errEl.style.display = 'block';
    say('tp-sandbox-error', { message: text });
  };
  var size = function () { say('tp-size', { height: Math.ceil(document.getElementById('tp-page').getBoundingClientRect().height) }); };
  window.addEventListener('error', function (ev) { fail(ev.error || ev.message); });
  window.addEventListener('unhandledrejection', function (ev) { fail(ev.reason); });
  new ResizeObserver(size).observe(document.getElementById('tp-page'));

  var compact = function (n, digits) {
    return new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: digits == null ? 1 : digits }).format(n);
  };
  var fmt = {
    number: compact,
    currency: function (n) { return (n < 0 ? '−$' : '$') + compact(Math.abs(n)); },
    percent: function (n) { return (n * 100).toFixed(Math.abs(n) < 0.1 ? 1 : 0) + '%'; },
  };

  var render = function (msg) {
    errEl.style.display = 'none';
    root.innerHTML = markup;
    svgEl.innerHTML = '';
    var theme = msg.theme;
    var vars = document.documentElement.style;
    var colors = theme.palette || [];
    Object.entries({ ink: theme.ink, muted: theme.muted, accent: theme.accent, surface: theme.surface, grid: theme.grid, title: theme.title })
      .forEach(function (entry) { vars.setProperty('--' + entry[0], entry[1]); });
    for (var i = 0; i < 8; i++) vars.setProperty('--c' + (i + 1), colors[i % Math.max(1, colors.length)] || theme.accent);
    vars.setProperty('--sans', msg.fonts.sans);
    vars.setProperty('--serif', msg.fonts.serif);
    vars.setProperty('--mono', msg.fonts.mono);
    svgEl.setAttribute('viewBox', '0 0 ' + msg.width + ' ' + msg.height);
    svgEl.setAttribute('width', String(msg.width));
    svgEl.setAttribute('height', String(msg.height));
    svgEl.style.display = 'block';
    try {
      if (typeof window.__tpRun === 'function')
        window.__tpRun({ root: root, svg: d3.select(svgEl), d3: d3, data: msg.data, width: msg.width, height: msg.height, theme: theme, fmt: fmt });
      else if (window.__tpHasCode)
        throw new Error('the code has a syntax error');
      say('tp-sandbox-ready', {});
    } catch (err) {
      fail(err);
    }
    // Drawn into root only: the empty SVG would leave a hole.
    if (!svgEl.childNodes.length) svgEl.style.display = 'none';
    size();
  };

  var snapshot = function (id) {
    var page = document.getElementById('tp-page');
    var copy = page.cloneNode(true);
    copy.querySelectorAll('script,#tp-err').forEach(function (el) { el.remove(); });
    // A drawing on canvas is lost in a copy, so it goes along as an image.
    var canvases = page.querySelectorAll('canvas');
    copy.querySelectorAll('canvas').forEach(function (el, i) {
      var img = document.createElement('img');
      img.src = canvases[i].toDataURL();
      img.setAttribute('style', (el.getAttribute('style') || '') + ';width:' + canvases[i].clientWidth + 'px;height:' + canvases[i].clientHeight + 'px');
      el.replaceWith(img);
    });
    var holder = document.createElement('div');
    holder.setAttribute('style', document.documentElement.getAttribute('style') || '');
    holder.className = 'tp-body';
    document.querySelectorAll('style').forEach(function (el) { holder.appendChild(el.cloneNode(true)); });
    holder.appendChild(copy);
    say('tp-snapshot', { id: id, markup: new XMLSerializer().serializeToString(holder) });
  };

  window.addEventListener('message', function (ev) {
    var msg = ev.data;
    if (ev.source !== window.parent || !msg) return;
    if (msg.type === 'tp-render') render(msg);
    if (msg.type === 'tp-snapshot') {
      try { snapshot(msg.id); } catch (err) { say('tp-snapshot', { id: msg.id, markup: null }); }
    }
  });
})();
`

/** Editorial defaults, so a visual written in a few tokens already sits in the page's type and colours. */
const SANDBOX_CSS = `
html, body { margin: 0; padding: 0; background: transparent; }
body, .tp-body { color: var(--ink); font: 14px/1.5 var(--sans); }
#tp-page { overflow: auto; }
#tp-root > :first-child { margin-top: 0; }
#tp-root > :last-child { margin-bottom: 0; }
#tp-svg { max-width: 100%; }
h1, h2, h3 { margin: 0 0 .3em; color: var(--title); font-family: var(--serif); line-height: 1.15; text-wrap: balance; }
p { margin: 0 0 .8em; }
.big { margin: 0 0 .15em; font: 700 44px/1 var(--serif); }
.muted, small { color: var(--muted); }
.accent { color: var(--accent); }
table { border-collapse: collapse; width: 100%; }
td, th { padding: 6px 8px; border-bottom: 1px solid var(--grid); text-align: left; }
#tp-err { display: none; padding: 12px 14px; font: 12px var(--mono, monospace); color: #ef4444; }
`

function escapeInlineScript(code: string): string {
  return code.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--')
}

/** The frame's page. `d3Source` is the bundled D3; without it only `html` and plain code work. */
export function buildSandboxSrcdoc(code = '', { html = '', css = '', d3Source = '' }: { html?: string, css?: string, d3Source?: string } = {}): string {
  const run = code.trim()
    ? `<script>window.__tpHasCode = true;</script>
<script>
window.__tpRun = function(ctx) {
  const { root, svg, d3, data, width, height, theme, fmt } = ctx;
${escapeInlineScript(code)}
};
</script>`
    : ''
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:;" />
<style>${SANDBOX_CSS}</style>
<style>${css.replace(/<\/style/gi, '<\\/style')}</style>
</head>
<body>
<div id="tp-page"><div id="tp-err"></div><div id="tp-root">${html}</div><svg id="tp-svg" role="img" aria-label="Custom visual"></svg></div>
<script>${d3Source || 'var d3 = { select: function (el) { return el } };'}</script>
<script>${SANDBOX_RUNTIME_JS}</script>
${run}
</body>
</html>`
}

const FONT_SERIF = '"Iowan Old Style", Charter, "Source Serif Pro", Georgia, "Times New Roman", serif'

let snapshotCount = 0

export function mountSandbox(container: HTMLElement, opts: SandboxOptions): SandboxHandle {
  const iframe = document.createElement('iframe')
  iframe.className = 'vpg-d3-sandbox-frame'
  iframe.setAttribute('sandbox', 'allow-scripts')
  iframe.setAttribute('title', 'Custom visual')
  iframe.style.width = '100%'
  iframe.style.height = `${opts.autoHeight ? MIN_HEIGHT : Math.max(180, opts.height)}px`
  iframe.style.border = '0'
  iframe.style.display = 'block'
  iframe.style.colorScheme = 'normal'

  const waiting = new Map<number, (markup: string | null) => void>()
  const onMessage = (ev: MessageEvent): void => {
    if (ev.source !== iframe.contentWindow)
      return
    const { type, message, height, id, markup } = ev.data ?? {}
    if (type === 'tp-sandbox-error' && typeof message === 'string')
      opts.onError?.(message.slice(0, 500))
    if (type === 'tp-size' && opts.autoHeight && Number.isFinite(height))
      iframe.style.height = `${Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, height))}px`
    if (type === 'tp-snapshot') {
      waiting.get(id)?.(typeof markup === 'string' ? markup : null)
      waiting.delete(id)
    }
  }
  window.addEventListener('message', onMessage)

  let loads = 0
  const onLoad = (): void => {
    // A second load means the code sent the frame to another address: take it off the page.
    if (++loads > 1) {
      iframe.remove()
      opts.onError?.('the visual tried to leave the page')
      return
    }
    const sans = getComputedStyle(container).fontFamily || 'sans-serif'
    iframe.contentWindow?.postMessage({
      type: 'tp-render',
      data: opts.data,
      width: opts.width,
      height: opts.height,
      theme: opts.theme,
      fonts: { sans, serif: FONT_SERIF, mono: opts.theme.fontMono },
    }, '*')
  }
  iframe.addEventListener('load', onLoad)

  let destroyed = false
  const start = (d3Source: string): void => {
    if (destroyed)
      return
    iframe.srcdoc = buildSandboxSrcdoc(opts.code, { html: opts.html, css: opts.css, d3Source })
    // Added with its page set, so the first load is ours and not an empty frame's.
    container.appendChild(iframe)
  }
  if (opts.code?.trim())
    import('./sandbox-d3.generated.js').then(m => start(m.SANDBOX_D3_SOURCE), () => opts.onError?.('could not load D3'))
  else
    start('')

  return {
    destroy() {
      destroyed = true
      iframe.removeEventListener('load', onLoad)
      window.removeEventListener('message', onMessage)
      iframe.remove()
    },
    snapshot() {
      return new Promise((resolve) => {
        if (!iframe.contentWindow)
          return resolve(null)
        const id = ++snapshotCount
        waiting.set(id, resolve)
        iframe.contentWindow.postMessage({ type: 'tp-snapshot', id }, '*')
        setTimeout(() => {
          waiting.delete(id)
          resolve(null)
        }, SNAPSHOT_TIMEOUT_MS)
      })
    },
  }
}
