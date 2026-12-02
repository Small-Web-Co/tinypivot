# TinyPivot

Renders TinyPivot charts and pivot tables natively inside Paseo agent timelines on desktop, web, iOS, and Android.

## How it works

A client timeline transformer inspects assistant messages for TinyPivot terminal cards (`╭─ ... ╰...`) and splits surrounding Markdown prose from structured TinyPivot blocks. Surrounding prose renders with Paseo's built-in Markdown renderer, while TinyPivot blocks render as responsive React Native cards:

- Pivot tables render as stacked key-value cards on narrow mobile viewports (with a toggle to switch to a horizontally scrollable tabular view) and as aligned tables with tabular numerals on wider screens.
- Bar, stacked bar, grouped bar, and share charts render as native proportional bar tracks sized to the active viewport width.
- Braille line, area, scatter, and heatmap charts render inside a horizontally scrollable container locked to a platform monospace font.
- On mobile devices where `127.0.0.1` Studio links cannot open directly, an Inspect Studio action queries the local Studio server through a daemon RPC and displays the dataset summary, SQL query, and sample rows in a modal sheet.

## Setup

Requires Paseo 0.18.2 or later on desktop, web, iOS, or Android. Works with any agent that emits TinyPivot MCP terminal cards.

## Capabilities and limits

- Client timeline transformer and renderer for assistant messages.
- Daemon RPC `studio.snapshot` that only issues HTTP GET requests to loopback (`127.0.0.1` or `localhost`) TinyPivot Studio URLs with a 3-second timeout.
- Does not store credentials, modify files, or send data to external hosts.
