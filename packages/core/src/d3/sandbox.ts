/**
 * Sandboxed Custom D3 / SVG Code Escape Hatch (`type: 'custom'` + `customSpec.code`).
 *
 * Executes arbitrary agent/user visualization code inside a strictly isolated
 * `<iframe sandbox="allow-scripts">` with an opaque `null` origin and a lockdown CSP
 * (`default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'`).
 * Zero access to parent DOM, cookies, storage, or network.
 *
 * Injects an offline D3-compatible SVG/scale/path helper toolkit (`d3`), the root
 * `<svg>` selection (`svg`), `data`, `width`, `height`, and full TinyPivot `theme` tokens.
 */
import type { D3ChartTheme } from '../chart/d3-theme.js'

export interface SandboxedD3Options {
  code: string
  data: Record<string, unknown>[]
  width: number
  height: number
  theme: D3ChartTheme
  onError?: (message: string) => void
}

const SANDBOX_RUNTIME_JS = String.raw`
const SVG_NS = 'http://www.w3.org/2000/svg';
const SVG_TAGS = new Set(['svg','g','path','rect','circle','ellipse','line','polyline','polygon','text','tspan','defs','clipPath','linearGradient','radialGradient','stop','marker','pattern','title','desc','use','filter','feDropShadow','feGaussianBlur']);

function createEl(tag) {
  return SVG_TAGS.has(tag) ? document.createElementNS(SVG_NS, tag) : document.createElement(tag);
}

class MiniSel {
  constructor(els, data) {
    this._els = els;
    this._data = data || els.map(() => undefined);
  }
  node() { return this._els[0] || null; }
  nodes() { return this._els; }
  empty() { return this._els.length === 0; }
  select(sel) {
    const out = [];
    for (const el of this._els) {
      const f = el && el.querySelector ? el.querySelector(sel) : null;
      if (f) out.push(f);
    }
    return new MiniSel(out);
  }
  selectAll(sel) {
    const out = [];
    for (const el of this._els) {
      if (el && el.querySelectorAll) out.push(...el.querySelectorAll(sel));
    }
    return new MiniSel(out);
  }
  append(tag) {
    const out = [];
    const outData = [];
    this._els.forEach((el, i) => {
      if (!el) return;
      const child = createEl(tag);
      child.__data__ = this._data[i];
      el.appendChild(child);
      out.push(child);
      outData.push(this._data[i]);
    });
    return new MiniSel(out, outData);
  }
  data(arr) {
    this._pendingData = Array.from(arr || []);
    return this;
  }
  join(tag) {
    const parent = this._els[0] ? this._els[0].parentNode : null;
    const host = this._host || parent || document.getElementById('tp-svg');
    const items = this._pendingData || [];
    const created = items.map((d) => {
      const el = createEl(tag);
      el.__data__ = d;
      host.appendChild(el);
      return el;
    });
    return new MiniSel(created, items);
  }
  attr(name, val) {
    if (arguments.length === 1) return this._els[0]?.getAttribute(name);
    this._els.forEach((el, i) => {
      const v = typeof val === 'function' ? val(el.__data__, i) : val;
      if (v === null || v === undefined) el.removeAttribute(name);
      else el.setAttribute(name, String(v));
    });
    return this;
  }
  style(name, val) {
    this._els.forEach((el, i) => {
      const v = typeof val === 'function' ? val(el.__data__, i) : val;
      if (el.style) el.style.setProperty(name, v == null ? '' : String(v));
    });
    return this;
  }
  text(val) {
    this._els.forEach((el, i) => {
      const v = typeof val === 'function' ? val(el.__data__, i) : val;
      el.textContent = v == null ? '' : String(v);
    });
    return this;
  }
  html(val) {
    this._els.forEach((el, i) => {
      const v = typeof val === 'function' ? val(el.__data__, i) : val;
      el.innerHTML = v == null ? '' : String(v);
    });
    return this;
  }
  on(event, fn) {
    this._els.forEach((el, i) => {
      el.addEventListener(event, (ev) => fn.call(el, ev, el.__data__, i));
    });
    return this;
  }
  each(fn) {
    this._els.forEach((el, i) => fn.call(el, el.__data__, i));
    return this;
  }
  remove() {
    this._els.forEach(el => el && el.parentNode && el.parentNode.removeChild(el));
    return this;
  }
}

function makeSelect(target) {
  const el = typeof target === 'string' ? document.querySelector(target) : target;
  const sel = new MiniSel(el ? [el] : []);
  const origSelectAll = sel.selectAll.bind(sel);
  sel.selectAll = (s) => {
    const child = origSelectAll(s);
    child._host = el;
    return child;
  };
  return sel;
}

function scaleLinear() {
  let dom = [0, 1], rng = [0, 1];
  const fn = (v) => {
    const span = dom[1] - dom[0] || 1;
    return rng[0] + ((v - dom[0]) / span) * (rng[1] - rng[0]);
  };
  fn.domain = (d) => { if (!d) return dom; dom = [Number(d[0]), Number(d[1])]; return fn; };
  fn.range = (r) => { if (!r) return rng; rng = [Number(r[0]), Number(r[1])]; return fn; };
  fn.nice = () => fn;
  fn.ticks = (n = 5) => {
    const out = [];
    const step = (dom[1] - dom[0]) / Math.max(1, n);
    for (let i = 0; i <= n; i++) out.push(dom[0] + step * i);
    return out;
  };
  return fn;
}

function scaleSqrt() {
  let dom = [0, 1], rng = [0, 1];
  const fn = (v) => {
    const span = Math.sqrt(Math.max(0, dom[1])) - Math.sqrt(Math.max(0, dom[0])) || 1;
    return rng[0] + ((Math.sqrt(Math.max(0, v)) - Math.sqrt(Math.max(0, dom[0]))) / span) * (rng[1] - rng[0]);
  };
  fn.domain = (d) => { if (!d) return dom; dom = [Number(d[0]), Number(d[1])]; return fn; };
  fn.range = (r) => { if (!r) return rng; rng = [Number(r[0]), Number(r[1])]; return fn; };
  return fn;
}

function scaleBand() {
  let dom = [], rng = [0, 1], pad = 0.1;
  const step = () => (rng[1] - rng[0]) / Math.max(1, dom.length + pad);
  const bw = () => Math.max(1, step() * (1 - pad));
  const fn = (k) => {
    const i = dom.indexOf(k);
    return i < 0 ? undefined : rng[0] + step() * (i + pad / 2);
  };
  fn.domain = (d) => { if (!d) return dom; dom = Array.from(d); return fn; };
  fn.range = (r) => { if (!r) return rng; rng = [Number(r[0]), Number(r[1])]; return fn; };
  fn.padding = (p) => { pad = Number(p); return fn; };
  fn.bandwidth = () => bw();
  return fn;
}

function scaleOrdinal(rng = []) {
  let dom = [], colors = Array.from(rng);
  const fn = (k) => {
    let i = dom.indexOf(k);
    if (i < 0) { dom.push(k); i = dom.length - 1; }
    return colors[i % Math.max(1, colors.length)];
  };
  fn.domain = (d) => { if (!d) return dom; dom = Array.from(d); return fn; };
  fn.range = (r) => { if (!r) return colors; colors = Array.from(r); return fn; };
  return fn;
}

function line() {
  let fx = (d) => d[0], fy = (d) => d[1];
  const fn = (pts) => (pts || []).map((d, i) => (i === 0 ? 'M' : 'L') + fx(d, i) + ',' + fy(d, i)).join(' ');
  fn.x = (f) => { fx = typeof f === 'function' ? f : () => f; return fn; };
  fn.y = (f) => { fy = typeof f === 'function' ? f : () => f; return fn; };
  return fn;
}

function area() {
  let fx = (d) => d[0], fy0 = () => 0, fy1 = (d) => d[1];
  const fn = (pts) => {
    const arr = pts || [];
    if (!arr.length) return '';
    const top = arr.map((d, i) => (i === 0 ? 'M' : 'L') + fx(d, i) + ',' + fy1(d, i)).join(' ');
    const bot = arr.slice().reverse().map((d, idx) => 'L' + fx(d, arr.length - 1 - idx) + ',' + fy0(d, arr.length - 1 - idx)).join(' ');
    return top + ' ' + bot + ' Z';
  };
  fn.x = (f) => { fx = typeof f === 'function' ? f : () => f; return fn; };
  fn.y0 = (f) => { fy0 = typeof f === 'function' ? f : () => f; return fn; };
  fn.y1 = (f) => { fy1 = typeof f === 'function' ? f : () => f; return fn; };
  return fn;
}

function pie() {
  let val = (d) => d;
  const fn = (arr) => {
    const items = Array.from(arr || []);
    const total = items.reduce((s, d) => s + Math.max(0, Number(val(d)) || 0), 0) || 1;
    let a = 0;
    return items.map((d, i) => {
      const v = Math.max(0, Number(val(d)) || 0);
      const startAngle = a;
      const endAngle = a + (v / total) * Math.PI * 2;
      a = endAngle;
      return { data: d, value: v, index: i, startAngle, endAngle };
    });
  };
  fn.value = (f) => { val = f; return fn; };
  return fn;
}

function arc() {
  let rIn = () => 0, rOut = () => 80;
  const fn = (d) => {
    const ri = rIn(d), ro = rOut(d);
    const a0 = (d.startAngle || 0) - Math.PI / 2;
    const a1 = (d.endAngle || 0) - Math.PI / 2;
    const large = (a1 - a0) > Math.PI ? 1 : 0;
    const x0 = Math.cos(a0) * ro, y0 = Math.sin(a0) * ro;
    const x1 = Math.cos(a1) * ro, y1 = Math.sin(a1) * ro;
    if (ri <= 0) return 'M0,0 L' + x0 + ',' + y0 + ' A' + ro + ',' + ro + ' 0 ' + large + ',1 ' + x1 + ',' + y1 + ' Z';
    const ix1 = Math.cos(a1) * ri, iy1 = Math.sin(a1) * ri;
    const ix0 = Math.cos(a0) * ri, iy0 = Math.sin(a0) * ri;
    return 'M' + x0 + ',' + y0 + ' A' + ro + ',' + ro + ' 0 ' + large + ',1 ' + x1 + ',' + y1 +
      ' L' + ix1 + ',' + iy1 + ' A' + ri + ',' + ri + ' 0 ' + large + ',0 ' + ix0 + ',' + iy0 + ' Z';
  };
  fn.innerRadius = (v) => { rIn = typeof v === 'function' ? v : () => v; return fn; };
  fn.outerRadius = (v) => { rOut = typeof v === 'function' ? v : () => v; return fn; };
  return fn;
}

const d3 = {
  select: makeSelect,
  scaleLinear,
  scaleSqrt,
  scaleBand,
  scaleOrdinal,
  line,
  area,
  pie,
  arc,
  min: (a, f) => Math.min(...a.map(f ? f : x => x)),
  max: (a, f) => Math.max(...a.map(f ? f : x => x)),
  extent: (a, f) => { const v = a.map(f ? f : x => x); return [Math.min(...v), Math.max(...v)]; },
  sum: (a, f) => a.reduce((s, d) => s + Number(f ? f(d) : d), 0),
  mean: (a, f) => (a.length ? d3.sum(a, f) / a.length : 0),
  range: (n) => Array.from({ length: n }, (_, i) => i),
  group: (a, f) => {
    const m = new Map();
    for (const d of a) { const k = f(d); if (!m.has(k)) m.set(k, []); m.get(k).push(d); }
    return m;
  },
};

window.addEventListener('message', (ev) => {
  const msg = ev.data;
  if (!msg || msg.type !== 'tp-render') return;
  const svgEl = document.getElementById('tp-svg');
  const errEl = document.getElementById('tp-err');
  errEl.style.display = 'none';
  svgEl.innerHTML = '';
  const { data, width, height, theme } = msg;
  document.body.style.background = theme.surface;
  document.body.style.color = theme.ink;
  document.body.style.fontFamily = theme.font;
  svgEl.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
  svgEl.setAttribute('width', String(width));
  svgEl.setAttribute('height', String(height));
  try {
    const svg = d3.select(svgEl);
    if (typeof window.__tpRun !== 'function') throw new Error('Sandbox chart script did not load.');
    window.__tpRun({ svg, d3, data, width, height, theme });
    window.parent.postMessage({ type: 'tp-sandbox-ready' }, '*');
  } catch (err) {
    const text = err && err.message ? err.message : String(err);
    errEl.textContent = 'Custom D3 sandbox error: ' + text;
    errEl.style.display = 'block';
    window.parent.postMessage({ type: 'tp-sandbox-error', message: text }, '*');
  }
});
`

function escapeInlineScript(code: string): string {
  return code.replace(/<\/script/gi, '<\\/script')
}

export function buildSandboxSrcdoc(code = ''): string {
  const safeCode = escapeInlineScript(code)
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:;" />
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }
  svg { display: block; width: 100%; height: 100%; }
  #tp-err { display: none; padding: 12px 14px; font-size: 12px; font-family: monospace; color: #ef4444; }
</style>
</head>
<body>
<div id="tp-err"></div>
<svg id="tp-svg" role="img" aria-label="Custom sandboxed D3 chart"></svg>
<script>${SANDBOX_RUNTIME_JS}</script>
<script>
window.__tpRun = function(ctx) {
  const { svg, d3, data, width, height, theme } = ctx;
${safeCode}
};
</script>
</body>
</html>`
}

export function mountSandboxedD3(container: HTMLElement, opts: SandboxedD3Options): () => void {
  const iframe = document.createElement('iframe')
  iframe.className = 'vpg-d3-sandbox-frame'
  iframe.setAttribute('sandbox', 'allow-scripts')
  iframe.setAttribute('title', 'Sandboxed custom D3 visualization')
  iframe.style.width = '100%'
  iframe.style.height = `${Math.max(180, opts.height)}px`
  iframe.style.border = '0'
  iframe.style.display = 'block'
  iframe.style.background = opts.theme.surface
  iframe.srcdoc = buildSandboxSrcdoc(opts.code)

  const onMessage = (ev: MessageEvent) => {
    if (ev.source !== iframe.contentWindow)
      return
    if (ev.data?.type === 'tp-sandbox-error' && typeof ev.data.message === 'string')
      opts.onError?.(ev.data.message)
  }

  const sendPayload = () => {
    iframe.contentWindow?.postMessage({
      type: 'tp-render',
      data: opts.data,
      width: opts.width,
      height: opts.height,
      theme: opts.theme,
    }, '*')
  }

  iframe.addEventListener('load', sendPayload)
  if (typeof window !== 'undefined')
    window.addEventListener('message', onMessage)
  container.appendChild(iframe)

  return () => {
    iframe.removeEventListener('load', sendPayload)
    if (typeof window !== 'undefined')
      window.removeEventListener('message', onMessage)
    iframe.remove()
  }
}
