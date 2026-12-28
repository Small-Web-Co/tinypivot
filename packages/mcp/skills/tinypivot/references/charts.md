# TinyPivot chart reference

Read this for event marks and highlights, a specialised chart type, small multiples, an infographic, or a custom chart. Plain bars, lines and pies need none of it.

## Specialised types, facets and custom charts

- Chart `type` accepts loose names too (`map`, `spike map`, `bubble map`, `waterfall`, `lollipop`, `dumbbell`, `marimekko`, `sankey`, `alluvial`, `streamgraph`, `100% area`, `boxplot`, `violin`, `beeswarm`, `bump`, `rank`, `calendar`, `network`, `force`, `scatter`, `bubble`, `bullet`, `slope`, `custom`, `dual axis`, `histogram`, `density`, `combo`, `ribbon`); unknown names return the full list.
- **Layout-algorithm D3 types**:
  - `geoSpike` (columns rising from 0 on US/world maps), `geoBubble` (area bubbles on maps), `choropleth` (shaded regions).
  - `sankey`: proportional flow ribbons (`xAxisField` source → `seriesField` target, weighted by `yAxisField`; supports multi-stage switching & funnels).
  - `streamgraph`: 100% stacked share area (`stackMode: "normalize"`, default), stacked volume (`"zero"`), or silhouette stream (`"wiggle"`).
  - `boxplot`: Tukey quartiles, median, whiskers, outliers & beeswarm points (`yAxisField` raw numeric column, optional `xAxisField` group).
  - `bump`: brand/payer/rep rank trajectories over time (`xAxisField` period, `yAxisField` metric, `seriesField` entity).
  - `calendar`: daily calendar heatmap grid (`xAxisField` date, `yAxisField` value) that visibly flags missing feed days.
  - `network`: force-directed relationship graph (`xAxisField` source ↔ `seriesField` target, optional `yAxisField` weight).
  - `waterfall` (GTN/MRR bridge), `lollipop` (ranked stems or dumbbell with `targetField` / 2-value `seriesField`), `marimekko` (variable-width 100% mosaic).
- **Universal Small Multiples (`facetField` on `configure_chart`)**: add `facetField` to *any* chart (`line`, `bar`, `stackedBar`, `area`, `scatter`, etc.) to split it into a responsive trellis grid with shared zero-based Y-axes.
- **Shape the chart to the user's problem (`marks` and `highlight` on `configure_chart`)**, on `bar`, `stackedBar`, `line`, `area`, `scatter` and `bubble`:
  - `{ "at": "2026-08", "label": "Price rise" }` marks an event. On one series (or one highlighted series) TinyPivot also draws and states the average before and after it.
  - `{ "at": "2026-10-05", "to": "2026-10-14", "label": "Outage" }` shades a range, `{ "y": 30000, "label": "Target" }` draws a target line and counts how often it was reached, and `at` + `y` notes one point.
  - `highlight: ["South"]` keeps the named series or categories in colour and greys the rest; it works on every chart type.
  - Use them whenever the question is about a cause, a launch, a goal or one segment. Take dates and targets from the user or the data, never invent them, and remember that a change after an event does not prove the event caused it.
- **Composable Grammar of Graphics (`type: "custom"` + `customSpec`)**:
  - `layers: [{ mark: "bar" | "line" | "area" | "point" | "rule" | "rect" | "tick" | "text" | "spike", x?, x2?, y?, y2?, color?, size?, label?, yAxis?: "left" | "right", stack?: "zero" | "normalize", transform?: "bin" | "density" | "movingAvg" | "cumulative", bins?, window?, yValue?, yValue2?, xValue?, xValue2?, arrow?, dashed?, opacity? }]`
  - Supports **dual Y-axes** (e.g. volume `bar` on `left` + share `%` `line` on `right` + `rightYTitle`), **histograms** (`transform: "bin"`), **density curves** (`transform: "density"`), **moving averages**, **shaded target bands**, **connected scatter arrows**, **faceting** (`customSpec.facet`), and **geo basemaps** (`customSpec.geography`).
- **Tailored infographics (`configure_chart` + `customSpec`)**, for a question that deserves a page rather than a chart:
  - `{ "story": "why" }` explains a change (x = period, y = measure, series = group); `{ "story": "leak" }` shows where people drop out (x = step, y = count). TinyPivot writes the headline, numbers and text from the data.
  - Call once with `{ "help": true }` before composing your own page of `blocks` (text, big numbers, charts, 100 dots, dot swarms, sandboxed HTML or D3 `code`). Write numbers as facts such as `{sum revenue}`, never by hand, and change a page with `patch` rather than resending it.
- Charts carry a computed takeaway line ("Takeaway (computed from the data): …"). Quote it rather than restating numbers yourself.

## Charting well

After Duke University Libraries' *Chart Dos and Don'ts*. TinyPivot already starts bars at zero, draws no 3D or exploded slices, and shades maps in one hue. The rest is up to you:

- **Fix what "Chart advice" flags before you answer.** TinyPivot checks each chart against the data and says when it has too many series, slices too close to compare, missing months or quarters, or too many bars.
- **Six colours at most.** More series than that: keep the top five and group the rest as `Other`, or split the chart. Colour separates categories; for a numeric range use a sequential map or heatmap, never a rainbow.
- **Don't make the reader do visual math.** Wedges or bubbles of similar size cannot be compared by eye: use bars, or compute the difference or ratio and chart that.
- **Keep the time axis honest.** Every month or quarter in the range gets a row, with zero where nothing happened, so the spacing stays even. Lines may start above zero; bars may not.
- **Don't overload one chart.** Too many bars, series or labels means the reader goes element by element: show the top N, change the chart type, or split it.
- **One style across a series of charts.** When you chart the same measure several ways, keep the theme, colours and axes the same so the differences that show are in the data.
- **Let the main point survive a squint.** Use `title` for the finding, not the field names. The marks the takeaway is about stand out by default.
