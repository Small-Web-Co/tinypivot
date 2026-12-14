<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink } from 'vue-router'

interface GuideTable {
  caption?: string
  columns: string[]
  rows: string[][]
}

interface GuideSection {
  title: string
  paragraphs: string[]
  bullets?: string[]
  table?: GuideTable
}

interface Guide {
  title: string
  eyebrow: string
  description: string
  intro: string
  product?: 'mcp' | 'ui'
  sections: GuideSection[]
}

const props = defineProps<{
  slug: string
}>()

const guides: Record<string, Guide> = {
  'best-react-pivot-table-libraries': {
    title: 'Best React Pivot Table Libraries: How to Choose',
    eyebrow: 'React Guide',
    description: 'Compare the main approaches to adding pivot tables in React, from headless table libraries to batteries-included data grids.',
    intro: 'The best React pivot table library depends on whether you want a focused component, a fully custom table foundation, or an enterprise grid suite. This guide explains the tradeoffs and where TinyPivot fits.',
    sections: [
      {
        title: 'Start with the product decision',
        paragraphs: ['A pivot table is usually part of a larger analytics workflow. Before comparing packages, decide whether your users need a ready-made grid, a toolkit for building a custom table, or a broad enterprise platform.'],
        bullets: [
          'Choose a focused component when you want filtering, sorting, CSV export, and pivoting without assembling the interface yourself.',
          'Choose a headless library when custom rendering matters more than built-in analytics controls.',
          'Choose an enterprise suite when you need a much wider feature surface and have the budget for it.',
        ],
      },
      {
        title: 'Where TinyPivot fits',
        paragraphs: ['TinyPivot is a focused React data grid with free pivot tables. The free tier includes Sum aggregation, totals, calculated fields, filtering, sorting, and CSV export. Pro adds advanced aggregations, charts, an optional BYOK AI Data Analyst, and watermark removal.'],
        bullets: ['Dedicated React package with TypeScript types', 'Pass an array of objects and render a DataGrid', 'Lifetime Pro licensing instead of a recurring subscription'],
      },
      {
        title: 'When to look elsewhere',
        paragraphs: ['TinyPivot is intentionally smaller in scope than a full enterprise grid. If your application requires server-side row grouping, master-detail views, Angular support, or a deeply custom headless rendering layer, compare broader alternatives before committing.'],
      },
    ],
  },
  'best-vue-pivot-table-components': {
    title: 'Best Vue 3 Pivot Table Components: How to Choose',
    eyebrow: 'Vue 3 Guide',
    description: 'Choose a Vue 3 pivot table component based on setup time, analytics features, customization needs, and licensing.',
    intro: 'Vue teams often face a choice between building a pivot interface from smaller primitives and adopting a complete grid component. TinyPivot is designed for teams that want a working analytics surface quickly.',
    sections: [
      {
        title: 'What to compare',
        paragraphs: ['A useful Vue pivot table comparison should cover the whole workflow, not just aggregation output. Look at filtering, field configuration, totals, calculated fields, export, theming, and the work required to ship a polished interface.'],
        bullets: ['Vue 3 Composition API compatibility', 'TypeScript support', 'Drag-and-drop pivot configuration', 'Clear free and paid boundaries'],
      },
      {
        title: 'Where TinyPivot fits',
        paragraphs: ['TinyPivot provides a dedicated Vue 3 package with the same product behavior as its React package. The free tier includes an Excel-like grid and pivot tables with Sum aggregation. Pro unlocks richer analytics features while keeping setup small.'],
      },
      {
        title: 'When to look elsewhere',
        paragraphs: ['Choose a more expansive grid suite if your team needs enterprise-only workflows beyond TinyPivot’s focused scope. Choose smaller primitives if every part of the table interface must be custom-built.'],
      },
    ],
  },
  'ag-grid-alternatives': {
    title: 'AG Grid Alternatives for React and Vue',
    eyebrow: 'Comparison Guide',
    description: 'Explore AG Grid alternatives for React and Vue when you want a focused data grid, pivot tables, and a simpler licensing model.',
    intro: 'AG Grid is a capable enterprise grid. It is also more product than many application teams need. If your requirement is a lightweight data grid with pivot tables, compare alternatives by scope, integration effort, and licensing model.',
    sections: [
      {
        title: 'Choose based on the job',
        paragraphs: ['The right alternative depends on what you are building. A dashboard with filtering, exports, pivot tables, and charts has different needs from a spreadsheet editor or a server-driven enterprise reporting platform.'],
        bullets: ['Use TinyPivot for a focused React or Vue analytics component with free pivoting.', 'Use a headless table library when you want to design and assemble the interface yourself.', 'Use a broad enterprise grid when advanced server-side and spreadsheet-style workflows justify the larger surface area.'],
      },
      {
        title: 'Why teams consider TinyPivot',
        paragraphs: ['TinyPivot aims for a narrower, easier-to-adopt feature set: an Excel-like grid, free pivot tables, calculated fields, 22 themes, Pro charts, and an optional BYOK AI Data Analyst. Pro licenses are lifetime purchases.'],
      },
      {
        title: 'Compare the details',
        paragraphs: ['For a direct feature-by-feature discussion, read the TinyPivot vs AG Grid page. It includes the cases where AG Grid remains the better choice.'],
      },
    ],
  },
  'react-data-grid-with-pivot-table': {
    title: 'Add a Data Grid with Pivot Tables to React',
    eyebrow: 'React Tutorial',
    description: 'Add an Excel-like React data grid with free pivot tables using TinyPivot and a small DataGrid integration.',
    intro: 'TinyPivot is designed to make a common dashboard requirement pleasantly short: pass your records to one React component, then let users search, filter, export, and build pivot tables.',
    sections: [
      {
        title: 'Install the React package',
        paragraphs: ['Install @smallwebco/tinypivot-react, import DataGrid and the stylesheet, then pass an array of flat objects. Object keys become columns automatically, so a basic integration does not need a column schema.'],
      },
      {
        title: 'What users get in the free tier',
        paragraphs: ['The free tier includes the core grid and pivot workflow: sorting, filtering, search, CSV export, keyboard navigation, Sum aggregation, row and column totals, and calculated fields.'],
      },
      {
        title: 'Upgrade when the product needs more',
        paragraphs: ['Pro adds advanced aggregations, a drag-and-drop chart builder, an optional AI Data Analyst, and watermark removal. The same React component exposes the upgraded capabilities after license activation.'],
      },
    ],
  },
  'vue-data-grid-with-pivot-table': {
    title: 'Add a Data Grid with Pivot Tables to Vue 3',
    eyebrow: 'Vue 3 Tutorial',
    description: 'Add an Excel-like Vue 3 data grid with free pivot tables using TinyPivot and a small DataGrid integration.',
    intro: 'TinyPivot gives Vue 3 applications a complete grid and pivot workflow through one component. It is intended for dashboards, internal tools, and embedded analytics views that should be useful immediately.',
    sections: [
      {
        title: 'Install the Vue package',
        paragraphs: ['Install @smallwebco/tinypivot-vue, import DataGrid and the stylesheet, then bind your array of flat records to the data prop. TinyPivot derives columns from the objects by default.'],
      },
      {
        title: 'Start with free pivot tables',
        paragraphs: ['Users can search, sort, filter, export, and build pivot tables with Sum aggregation and totals in the free tier. Calculated fields support common derived metrics such as profit margin.'],
      },
      {
        title: 'Use Pro for richer analytics',
        paragraphs: ['Pro adds advanced aggregations, charts, an optional BYOK AI Data Analyst, and watermark removal. A TinyPivot license works with both the Vue and React packages.'],
      },
    ],
  },
  'embedded-ai-data-analyst-component': {
    title: 'Embed an AI Data Analyst in a React or Vue App',
    eyebrow: 'AI Analytics Guide',
    description: 'Add natural-language data exploration to a React or Vue application with a BYOK AI Data Analyst and queries that run in your environment.',
    intro: 'An embedded AI Data Analyst can let users ask plain-English questions about application data without learning SQL. TinyPivot Pro combines that workflow with a grid, pivot tables, and charts.',
    sections: [
      {
        title: 'Use your own AI provider',
        paragraphs: ['TinyPivot follows a bring-your-own-key model. Your application configures the endpoint and provider integration, which gives you control over model choice, cost, and operational boundaries.'],
      },
      {
        title: 'Keep query execution in your environment',
        paragraphs: ['TinyPivot can generate SQL from the available schema while your application executes queries against its own backend or a client-side engine such as DuckDB WASM. That keeps data processing under your control.'],
      },
      {
        title: 'Return results to a useful analytics surface',
        paragraphs: ['Generated results appear in the same grid where users can continue exploring with filters, pivot tables, and charts. The goal is not a detached chatbot; it is a faster route into analysis.'],
      },
    ],
  },
  'vs-tanstack-table': {
    title: 'TinyPivot vs TanStack Table',
    eyebrow: 'Comparison Guide',
    description: 'Compare TinyPivot and TanStack Table for React or Vue: a batteries-included analytics component versus a flexible headless table foundation.',
    intro: 'TinyPivot and TanStack Table solve different problems. TanStack Table is a strong choice for custom table experiences. TinyPivot is a strong choice when you want an analytics-ready grid with pivot tables already assembled.',
    sections: [
      {
        title: 'Choose TanStack Table for control',
        paragraphs: ['TanStack Table is headless. Your team controls markup, rendering, styling, and the surrounding interaction design. That is valuable when a table must fit a highly specific product experience.'],
      },
      {
        title: 'Choose TinyPivot for a finished workflow',
        paragraphs: ['TinyPivot ships an Excel-like grid, search, filtering, export, keyboard navigation, pivot tables, totals, calculated fields, and themes. Pro adds advanced aggregations, charts, and an optional AI Data Analyst.'],
      },
      {
        title: 'Measure engineering time as well as bundle size',
        paragraphs: ['A smaller primitive is not always the smallest product decision. Compare the time required to assemble pivot controls, styling, exports, and analytics features against the focused component approach.'],
      },
    ],
  },
  'react-pivot-table-no-watermark': {
    title: 'React Pivot Table Without Watermark',
    eyebrow: 'React Feature Guide',
    description: 'Remove the TinyPivot watermark in React with a one-time Pro license. Get full aggregations, charts, AI Analyst, and XLSX export — no subscription.',
    intro: 'TinyPivot ships a fully functional React pivot table in its free tier, including sorting, filtering, search, pagination, CSV export, calculated fields, and 22 themes. The free tier displays a small watermark. A one-time Pro license removes it permanently.',
    sections: [
      {
        title: 'What the free tier includes',
        paragraphs: ['The free tier of TinyPivot for React is a complete data grid with a built-in pivot workflow. It is not a crippled trial: sorting, filtering, search, pagination, column resize, calculated fields, and CSV export are all available at no cost.', 'The pivot table in the free tier supports Sum aggregation with row and column totals. The free tier also includes 22 built-in themes, so the component can match your application\'s design without writing custom CSS.'],
        bullets: [
          'Sort, filter, search, and paginate any array of records',
          'Sum aggregation with row and column totals in the pivot view',
          'Calculated fields for derived metrics such as margin or variance',
          'CSV export and column resize included',
          '22 built-in themes including dark and light variants',
        ],
      },
      {
        title: 'How the watermark works',
        paragraphs: ['The free tier renders a small "TinyPivot" watermark inside the component. It does not obscure your data or prevent interaction. It is visible to your users and signals that the free edition is in use.', 'The watermark is removed as soon as a valid Pro license key is applied. No rebuild or code change is needed beyond supplying the key.'],
      },
      {
        title: 'Remove the watermark with a Pro license',
        paragraphs: ['TinyPivot Pro is a one-time perpetual purchase — not a subscription. Licenses are available at three tiers: Single ($49), Unlimited ($149), and Team ($399). A license covers both the React and Vue packages.'],
        bullets: [
          'Single ($49): one production domain, watermark removed',
          'Unlimited ($149): unlimited domains, watermark removed',
          'Team ($399): unlimited domains plus team seat coverage',
        ],
      },
      {
        title: 'What else Pro unlocks',
        paragraphs: ['Removing the watermark is one benefit of Pro. The license also unlocks the full aggregation set (Count, Count Distinct, Average, Min, Max, Median, Standard Deviation), a drag-and-drop chart builder, pivot drill-through to underlying rows, styled XLSX export, and session persistence that remembers a user\'s pivot configuration across page loads.', 'Pro also includes an optional AI Data Analyst. It follows a bring-your-own-key model, so you configure the provider — OpenAI, Anthropic, or OpenRouter — and TinyPivot routes natural-language queries through your own API key.'],
      },
      {
        title: 'Install TinyPivot in a React project',
        paragraphs: ['TinyPivot for React ships as @smallwebco/tinypivot-react. The bundle is approximately 40 KB gzipped. Pass an array of flat objects to the DataGrid component and it derives columns automatically — no schema definition required for a basic integration.'],
      },
    ],
  },
  'vue-pivot-table-free': {
    title: 'Vue 3 Pivot Table Component — Free Tier Guide',
    eyebrow: 'Vue 3 Feature Guide',
    description: 'Get a free Vue 3 pivot table with sorting, filtering, CSV export, and Sum aggregation. Upgrade once for advanced analytics — no recurring subscription.',
    intro: 'TinyPivot for Vue 3 ships as @smallwebco/tinypivot-vue and includes a complete data grid plus a pivot table in its free tier. No account required, no time limit. The free tier adds a small watermark; a one-time Pro license removes it and unlocks advanced analytics.',
    sections: [
      {
        title: 'What is free in TinyPivot for Vue 3',
        paragraphs: ['The free tier is not a restricted preview — it is a production-ready Vue 3 data grid and pivot table. You get sorting, filtering, search, pagination, column resize, calculated fields, CSV export, and 22 built-in themes at no cost.', 'The pivot workflow in the free tier supports Sum aggregation with row and column totals. Users can drag fields to build pivot views interactively, and the component derives columns from your array of records without a schema definition.'],
        bullets: [
          'Sort, filter, search, and paginate any data source',
          'Sum aggregation with row and column totals in the pivot view',
          'Calculated fields for metrics like margin, ratio, or growth',
          'CSV export and column resize built in',
          '22 themes including dark and light variants — no custom CSS needed',
        ],
      },
      {
        title: 'Install in a Vue 3 project',
        paragraphs: ['Install @smallwebco/tinypivot-vue, import the DataGrid component and its stylesheet, then bind your data array to the data prop. The component is built for Vue 3 Composition API and ships with TypeScript types.', 'The bundle is approximately 50 KB gzipped for the Vue package. It has no mandatory peer dependencies beyond Vue 3 itself.'],
      },
      {
        title: 'Free tier watermark',
        paragraphs: ['The free tier renders a small "TinyPivot" watermark inside the component. It does not block data or interactions — it signals that the free edition is active. A Pro license removes it immediately without requiring a code change beyond supplying the key.'],
      },
      {
        title: 'What Pro adds',
        paragraphs: ['Pro is a one-time perpetual purchase with three tiers: Single ($49), Unlimited ($149), and Team ($399). One license covers both @smallwebco/tinypivot-vue and @smallwebco/tinypivot-react.', 'Pro unlocks the full aggregation set (Count, Count Distinct, Average, Min, Max, Median, Standard Deviation), a drag-and-drop chart builder, pivot drill-through to underlying rows, styled XLSX export, session persistence, and an optional BYOK AI Data Analyst that supports OpenAI, Anthropic, and OpenRouter.'],
      },
      {
        title: 'Nuxt 3 compatibility',
        paragraphs: ['TinyPivot renders client-side. In a Nuxt 3 project, wrap the DataGrid in a <ClientOnly> tag or use the component inside a client-only plugin to avoid SSR hydration issues. No additional configuration is required.'],
      },
    ],
  },
  'vue-datagrid-filter-sort-search': {
    title: 'Vue Data Grid with Filter, Sort, and Search',
    eyebrow: 'Vue 3 Feature Guide',
    description: 'Vue 3 data grid with built-in filtering, sorting, and full-text search. Free tier in TinyPivot — no configuration, no plugins, no subscription required.',
    intro: 'TinyPivot for Vue 3 includes column filtering, multi-column sorting, and full-text search as standard free-tier features. Pass your data array to the DataGrid component and all three are immediately available in the grid toolbar — no extra packages, no plugin configuration.',
    sections: [
      {
        title: 'Filtering, sorting, and search in the free tier',
        paragraphs: [
          'All three interactions are part of the core TinyPivot grid and available at no cost. Users can filter any column by value, sort ascending or descending, and run a full-text search across all columns simultaneously. The grid reflects the active filters and sort order in real time.',
          'When a user exports the current view to CSV, the exported file contains only the filtered and sorted rows — not the original unfiltered dataset. This makes TinyPivot useful for ad-hoc analysis, not just display.',
        ],
        bullets: [
          'Per-column filtering with value matching',
          'Multi-column sort with ascending and descending controls',
          'Full-text search across all visible columns',
          'CSV export reflects active filters and sort order',
          'Pagination keeps large datasets fast without any server-side setup',
        ],
      },
      {
        title: 'Install TinyPivot for Vue 3',
        paragraphs: [
          'Install @smallwebco/tinypivot-vue, import the DataGrid component and its stylesheet, then bind your array of flat records to the data prop. Column definitions are derived from your object keys automatically — a minimal integration does not require a schema.',
          'The Vue package is approximately 50 KB gzipped and has no mandatory dependencies beyond Vue 3 itself. TypeScript types are included.',
        ],
      },
      {
        title: 'What else the free tier includes',
        paragraphs: [
          'Filtering, sorting, and search sit alongside a broader set of free features. The same install also gives users column resize, a pivot table with Sum aggregation and row and column totals, calculated fields for derived metrics, and 22 built-in themes.',
        ],
        bullets: [
          'Pivot table with Sum aggregation and totals — free',
          'Calculated fields for metrics like margin or growth rate',
          'Column resize and 22 built-in themes including dark variants',
          'CSV export of the filtered and sorted view',
        ],
      },
      {
        title: 'Nuxt 3 compatibility',
        paragraphs: [
          'TinyPivot renders client-side. In a Nuxt 3 project, wrap the DataGrid component in a <ClientOnly> tag to avoid SSR hydration issues. No additional configuration is required beyond that.',
        ],
      },
      {
        title: 'Upgrade to Pro for advanced analytics',
        paragraphs: [
          'When an analytics surface needs more than filtering and export, TinyPivot Pro adds the full aggregation set (Count, Count Distinct, Average, Min, Max, Median, Standard Deviation), a drag-and-drop chart builder, pivot drill-through to underlying rows, styled XLSX export, and session persistence.',
          'Pro also includes an optional BYOK AI Data Analyst that lets users ask natural-language questions about the loaded data. You configure the provider — OpenAI, Anthropic, or OpenRouter — and queries run through your own API key. Pro is a one-time perpetual purchase: Single ($49), Unlimited ($149), or Team ($399). One license covers both @smallwebco/tinypivot-vue and @smallwebco/tinypivot-react.',
        ],
      },
    ],
  },
  'react-datagrid-calculated-fields': {
    title: 'React Data Grid with Calculated Fields',
    eyebrow: 'React Feature Guide',
    description: 'Add calculated fields to a React data grid for free with TinyPivot. Define derived metrics like margin or growth rate — no backend changes required.',
    intro: 'TinyPivot for React includes calculated fields as a free-tier feature. You can define derived metrics directly in the grid — profit margin from revenue and cost, growth rate across two period columns, or any other arithmetic expression — without writing custom cell renderers or modifying your original data.',
    sections: [
      {
        title: 'What calculated fields are',
        paragraphs: [
          'A calculated field is a virtual column whose value is derived from a formula applied to other columns in each row. Calculated fields appear alongside regular data columns and participate in sorting, filtering, and pivot aggregations.',
          'In TinyPivot, calculated fields are defined using a simple expression syntax that supports standard arithmetic operations. The expressions run client-side, so no backend changes or server-side logic are required.',
        ],
      },
      {
        title: 'Calculated fields in the free tier',
        paragraphs: [
          'Calculated fields are included in TinyPivot\'s free tier. You can define as many calculated fields as your dataset requires at no cost. Common use cases include profit margin (revenue minus cost divided by revenue), period-over-period growth (current minus prior divided by prior), and conversion rate (conversions divided by impressions).',
        ],
        bullets: [
          'Define derived metrics entirely in the grid — no backend changes',
          'Expressions support arithmetic over any numeric column in the dataset',
          'Calculated fields appear in the pivot table field selector',
          'Participate in sorting and filtering alongside raw columns',
          'No custom cell renderers or schema modifications required',
        ],
      },
      {
        title: 'How calculated fields work with pivot tables',
        paragraphs: [
          'Any calculated field you define appears as a selectable metric in the pivot table. Derived metrics — margin, growth rate, ratio — can be aggregated across any row and column grouping exactly like a raw numeric column.',
          'In the free tier, the pivot table aggregates calculated fields using Sum. Upgrading to Pro adds Count, Count Distinct, Average, Min, Max, Median, and Standard Deviation over calculated and raw fields alike.',
        ],
      },
      {
        title: 'Install TinyPivot for React',
        paragraphs: [
          'Install @smallwebco/tinypivot-react, import the DataGrid component and its stylesheet, then pass an array of flat objects to the data prop. Calculated fields are configured through a prop that accepts a name and expression string — column keys are derived from your objects automatically.',
          'The React bundle is approximately 40 KB gzipped with no mandatory dependencies beyond React itself. TypeScript types are included.',
        ],
      },
      {
        title: 'Upgrade to Pro for advanced analytics',
        paragraphs: [
          'The free tier with calculated fields covers many analytics dashboard needs. Pro adds the full aggregation set over all fields, a drag-and-drop chart builder, pivot drill-through to underlying rows, styled XLSX export, session persistence, and an optional BYOK AI Data Analyst that supports OpenAI, Anthropic, and OpenRouter.',
          'Pro is a one-time perpetual purchase — not a subscription. Tiers: Single ($49), Unlimited ($149), Team ($399). One license covers both @smallwebco/tinypivot-react and @smallwebco/tinypivot-vue.',
        ],
      },
    ],
  },
  'vue-datagrid-column-resize': {
    title: 'Vue 3 Data Grid with Column Resize',
    eyebrow: 'Vue 3 Feature Guide',
    description: 'Vue 3 data grid with built-in column resize. TinyPivot includes drag-to-resize in the free tier — no configuration, no plugins, no subscription.',
    intro: 'TinyPivot for Vue 3 includes column resize as a standard free-tier feature. Users can drag column edges directly in the grid to adjust widths — no configuration prop, no plugin, no custom handler required.',
    sections: [
      {
        title: 'Column resize in the free tier',
        paragraphs: [
          'Column resize is part of the core TinyPivot grid and is available at no cost. Users can drag any column edge to adjust its width, and the new width persists while the component is mounted. No configuration is needed — the behavior is on by default.',
          'Resizable columns make the grid practical for datasets where column labels and values vary in length. Product names, descriptions, and date strings often need wider columns; numeric columns are usually more compact. TinyPivot lets users adjust widths to fit their current view without developer intervention.',
        ],
        bullets: [
          'Drag column edges to resize — enabled by default with no configuration',
          'Works alongside sorting, filtering, search, and pagination in the same view',
          'Column widths persist while the component is mounted',
          'Available in the free tier — no Pro license required',
        ],
      },
      {
        title: 'Install TinyPivot for Vue 3',
        paragraphs: [
          'Install @smallwebco/tinypivot-vue, import the DataGrid component and its stylesheet, then bind your array of flat records to the data prop. Column resize is enabled automatically — no additional props are required for the default behavior.',
          'The Vue package is approximately 50 KB gzipped and has no mandatory dependencies beyond Vue 3 itself. TypeScript types are included.',
        ],
      },
      {
        title: 'What else the free tier includes',
        paragraphs: [
          'Column resize sits alongside a broader set of free-tier features. The same install also gives users per-column filtering, multi-column sorting, full-text search, pagination, calculated fields, a pivot table with Sum aggregation and row and column totals, CSV export, and 22 built-in themes.',
        ],
        bullets: [
          'Filter, sort, and search any array of records',
          'Sum aggregation with row and column totals in the pivot view',
          'Calculated fields for derived metrics such as margin or growth rate',
          'CSV export of the filtered and sorted view',
          '22 built-in themes including dark and light variants',
        ],
      },
      {
        title: 'Nuxt 3 compatibility',
        paragraphs: [
          'TinyPivot renders client-side. In a Nuxt 3 project, wrap the DataGrid component in a <ClientOnly> tag to avoid SSR hydration issues. No additional configuration is required beyond that.',
        ],
      },
      {
        title: 'Upgrade to Pro for advanced analytics',
        paragraphs: [
          'When an analytics surface needs more than column resize and export, TinyPivot Pro adds the full aggregation set (Count, Count Distinct, Average, Min, Max, Median, Standard Deviation), a drag-and-drop chart builder, pivot drill-through to underlying rows, styled XLSX export, and session persistence that remembers column widths and pivot configuration across page loads.',
          'Pro also includes an optional BYOK AI Data Analyst that lets users ask natural-language questions about the loaded data. You configure the provider — OpenAI, Anthropic, or OpenRouter — and queries run through your own API key. Pro is a one-time perpetual purchase: Single ($49), Unlimited ($149), or Team ($399). One license covers both @smallwebco/tinypivot-vue and @smallwebco/tinypivot-react.',
        ],
      },
    ],
  },
  'nextjs-datagrid-pivot-table': {
    title: 'Next.js Data Grid with Pivot Table',
    eyebrow: 'Next.js Feature Guide',
    description: 'Add a data grid and pivot table to a Next.js app with TinyPivot React. Free tier includes sorting, filtering, CSV export, and Sum aggregation — no subscription.',
    intro: 'TinyPivot for React works in Next.js projects with both the Pages Router and the App Router. The free tier gives your Next.js application a complete data grid with filtering, sorting, CSV export, and a pivot table — no account or subscription required.',
    sections: [
      {
        title: 'Using TinyPivot with the Next.js App Router',
        paragraphs: [
          'TinyPivot renders client-side. In a Next.js App Router project, add the "use client" directive to any component that imports from @smallwebco/tinypivot-react. The component itself has no server-side rendering requirement, so this is typically a one-line change to the file that wraps the grid.',
          'Because TinyPivot handles all data operations in the browser, there is no additional Next.js configuration needed for route handlers or server components.',
        ],
        bullets: [
          'Add "use client" to the file that imports DataGrid',
          'Pass an array of plain objects to the data prop',
          'Column definitions are derived from your object keys automatically',
          'No getServerSideProps or server component changes required',
        ],
      },
      {
        title: 'Pages Router integration',
        paragraphs: [
          'In a Pages Router project, import TinyPivot inside the page component or a child component directly. Because the grid runs client-side, you can fetch data with getStaticProps, getServerSideProps, or a client-side hook and pass the result to the DataGrid prop.',
          'If you use dynamic imports with next/dynamic, set ssr: false to skip server-side rendering of the grid component entirely. Either approach works — the key constraint is that TinyPivot needs a browser environment.',
        ],
      },
      {
        title: 'What the free tier includes',
        paragraphs: [
          'The free tier of TinyPivot for React is a complete data grid and pivot workflow, not a restricted trial. Install @smallwebco/tinypivot-react, import the DataGrid component and its stylesheet, then pass your data array.',
          'Free features include sorting, filtering, full-text search, pagination, column resize, CSV export, calculated fields, Sum aggregation with row and column totals, and 22 built-in themes. A small watermark is shown in the free tier.',
        ],
        bullets: [
          'Sort, filter, search, and paginate any array of records',
          'Pivot table with Sum aggregation, row and column totals — free',
          'Calculated fields for derived metrics like margin or growth rate',
          'CSV export and column resize built in',
          '22 themes including dark variants — no custom CSS needed',
        ],
      },
      {
        title: 'Bundle size in a Next.js project',
        paragraphs: [
          'The @smallwebco/tinypivot-react package is approximately 40 KB gzipped. It has no mandatory runtime dependencies beyond React itself, so the addition to your Next.js bundle is straightforward to reason about.',
          'TinyPivot does not add server-side weight. All rendering is client-side, and the component is tree-shaken like any other React library in a Next.js build.',
        ],
      },
      {
        title: 'Upgrade to Pro for advanced analytics',
        paragraphs: [
          'TinyPivot Pro adds the full aggregation set (Count, Count Distinct, Average, Min, Max, Median, Standard Deviation), a drag-and-drop chart builder, pivot drill-through to underlying rows, styled XLSX export, session persistence, and watermark removal.',
          'Pro also includes an optional BYOK AI Data Analyst. You configure the provider — OpenAI, Anthropic, or OpenRouter — and queries run through your own API key, keeping data in your environment. Pro is a one-time perpetual purchase: Single ($49), Unlimited ($149), or Team ($399). One license covers both @smallwebco/tinypivot-react and @smallwebco/tinypivot-vue.',
        ],
      },
    ],
  },
  'react-datagrid-csv-export': {
    title: 'React Data Grid with CSV Export',
    eyebrow: 'React Feature Guide',
    description: 'React data grid with built-in CSV export. TinyPivot includes one-click export in the free tier alongside sorting, filtering, search, and pivot tables.',
    intro: 'TinyPivot for React includes CSV export as a standard free-tier feature. Users can download the current grid view to a CSV file without additional configuration — filters and sort order applied in the grid are reflected in the output.',
    sections: [
      {
        title: 'CSV export in the free tier',
        paragraphs: [
          'TinyPivot ships a CSV export button in the grid toolbar at no cost. No plugin, extra package, or configuration is required — install the component, pass your data, and the export action is immediately available to users.',
          'The export reflects the current view. If the user has filtered the data or sorted a column, the downloaded CSV contains the filtered and sorted rows rather than the raw unfiltered dataset.',
        ],
      },
      {
        title: 'Install TinyPivot for React',
        paragraphs: [
          'Install @smallwebco/tinypivot-react, import the DataGrid component and its stylesheet, then pass an array of flat objects to the data prop. Column definitions are derived automatically from your object keys — a minimal integration requires no schema.',
          'The React bundle is approximately 40 KB gzipped. TinyPivot has no mandatory runtime dependencies beyond React itself.',
        ],
      },
      {
        title: 'What else the free tier includes',
        paragraphs: [
          'CSV export is one part of a broader free analytics workflow. The free tier also includes sorting, filtering, full-text search, pagination, column resize, calculated fields, Sum aggregation with row and column totals, and 22 built-in themes.',
        ],
        bullets: [
          'Sort, filter, and search any array of records',
          'Sum aggregation with row and column totals in the pivot view',
          'Calculated fields for derived metrics such as margin or growth rate',
          'Column resize and 22 built-in themes including dark variants',
        ],
      },
      {
        title: 'Styled XLSX export with Pro',
        paragraphs: [
          'If your users need a formatted spreadsheet rather than a plain CSV, TinyPivot Pro includes styled XLSX export. The output preserves column formatting and is compatible with Excel, Google Sheets, and Numbers.',
          'Pro is a one-time perpetual purchase — not a subscription. Licenses are available at three tiers: Single ($49), Unlimited ($149), and Team ($399). One license covers both the React and Vue packages.',
        ],
      },
      {
        title: 'When to upgrade from CSV to XLSX',
        paragraphs: [
          'CSV export works well for straightforward tabular data transfers. Styled XLSX export is the better choice when users expect formatted output, when column types matter for downstream processing, or when a polished download is part of the product experience.',
          'Pro also unlocks advanced aggregations, a drag-and-drop chart builder, pivot drill-through, session persistence, and an optional BYOK AI Data Analyst — all from the same component.',
        ],
      },
    ],
  },
  'nuxt-3-data-grid-pivot-table': {
    title: 'Nuxt 3 Data Grid with Pivot Table',
    eyebrow: 'Nuxt 3 Guide',
    description: 'Add an interactive Vue 3 data grid and pivot table to a Nuxt 3 app with TinyPivot. SSR-safe ClientOnly setup, sorting, filtering, CSV export, and Sum pivot tables free.',
    intro: 'Nuxt 3 runs Vue 3 under the hood, so @smallwebco/tinypivot-vue drops straight into Nuxt pages. Wrap the grid in Nuxt’s built-in ClientOnly component so interactive canvas charts, clipboard actions, and column resizing hydrate cleanly without SSR mismatches.',
    sections: [
      {
        title: 'SSR-safe setup in Nuxt 3',
        paragraphs: [
          'Install @smallwebco/tinypivot-vue, import DataGrid and @smallwebco/tinypivot-vue/style.css inside a page or component, and wrap <DataGrid> in <ClientOnly>. Pass your server-fetched array from useFetch() or useAsyncData() directly to the data prop.',
          'Columns are inferred automatically from your record keys, so you do not need a column schema to ship sorting, filtering, search, CSV export, and drag-and-drop pivot tables.',
        ],
        bullets: [
          'Works cleanly with Nuxt 3 useFetch(), useAsyncData(), and Pinia stores',
          'Free tier includes Sum pivot tables, row/column totals, calculated fields, and CSV export',
          'Zero external runtime dependencies — small client bundle impact',
        ],
      },
      {
        title: 'Upgrade once when your Nuxt dashboard grows',
        paragraphs: [
          'TinyPivot Pro is a one-time license starting at $49 (1 app) or $149 (unlimited apps), adding styled multi-sheet Excel (.xlsx) export, pivot drill-through, 9+ aggregations, 6 chart types, watermark removal, and an optional BYOK AI Data Analyst.',
        ],
      },
    ],
  },
  'react-pivot-table-charts': {
    title: 'React Pivot Table with Charts',
    eyebrow: 'React Feature Guide',
    description: 'Add a React pivot table with a drag-and-drop chart builder using TinyPivot. Free Sum pivots and CSV export; Pro adds 6 chart types with a one-time license.',
    intro: 'Most users who build a pivot table in React soon ask for a chart of the same numbers. TinyPivot for React pairs a pivot table with a drag-and-drop chart builder inside one component, so users can move from a summary table to a visualization without leaving the grid.',
    sections: [
      {
        title: 'Pivot tables are free; the chart builder is Pro',
        paragraphs: [
          'The free tier of @smallwebco/tinypivot-react includes the data grid, a pivot table with Sum aggregation and totals, calculated fields, CSV export, and 22 themes. A small watermark is shown.',
          'The chart builder is part of TinyPivot Pro. If you only need to evaluate the pivot workflow, the free tier is a complete starting point, and you can add Pro later without changing your integration.',
        ],
      },
      {
        title: 'How the chart builder works',
        paragraphs: [
          'Users switch from the grid to the Chart view, pick a chart type, and drag fields into place. Dimension fields (text or date) go on the X-axis, measure fields (numbers) go on the Y-axis, and an optional field can be added as Color/Series for grouped charts.',
          'Charts respect the filters applied in the grid, so users can filter to a region or period first and then visualize just that subset.',
        ],
        bullets: [
          'Six chart types: bar, line, area, pie, donut, and radar',
          'Drag-and-drop X-axis, Y-axis, and Color/Series fields',
          'Fields are classified automatically as dimension, measure, or temporal',
          'Override the detected roles with the fieldRoleOverrides prop when needed',
        ],
      },
      {
        title: 'Setting it up in React',
        paragraphs: [
          'Install @smallwebco/tinypivot-react, import the DataGrid component and its stylesheet, and pass an array of plain objects as data. After you activate a Pro license, the chart view is available from the same component.',
          'If your values arrive as numeric strings, cast them to numbers before passing them in. Native numbers are treated as measures, while low-cardinality numeric strings can be mistaken for category IDs.',
        ],
      },
      {
        title: 'Choosing the right chart for your pivot',
        paragraphs: [
          'Use bar charts to compare categories or rank results, line charts for trends over time, and area charts for volume trends. Pie and donut charts suit part-to-whole questions with few categories, and radar charts compare several metrics at once.',
          'A pivot table is usually the better view when readers need exact figures and totals. A chart is better for spotting patterns. Having both in one component lets users switch as the question changes.',
        ],
      },
      {
        title: 'Size and licensing',
        paragraphs: [
          'The React package is approximately 40 KB gzipped. Pro is a one-time perpetual purchase rather than a subscription: Single ($49), Unlimited ($149), or Team ($399), and one license covers both the React and Vue packages.',
          'Pro also adds all aggregations, pivot drill-through, styled XLSX export, session persistence, watermark removal, and an optional BYOK AI Data Analyst that works with OpenAI, Anthropic, or OpenRouter.',
        ],
      },
    ],
  },
  'bigquery-mcp-server': {
    title: 'BigQuery MCP Server for Claude Code & Cursor',
    eyebrow: 'MCP Warehouse Guide',
    product: 'mcp',
    description: 'Connect Claude Code, Claude Desktop, or Cursor directly to Google BigQuery with 0-scan schema search, read-only SQL guardrails, and an interactive local Studio.',
    intro: 'Giving an AI agent raw access to Google BigQuery usually leads to expensive full-table scans, unverified SQL, and static walls of text in chat. TinyPivot MCP connects directly to BigQuery in read-only mode, searches your schema at zero bytes scanned, checks queries for silent math traps, and renders live charts and pivot tables in a local Studio.',
    sections: [
      {
        title: 'Zero-scan catalog discovery and read-only safety',
        paragraphs: [
          'Before running a single query, TinyPivot discovers BigQuery datasets, tables, and column metadata via INFORMATION_SCHEMA and BM25 search so your agent finds the right table without scanning terabytes of production data.',
          'Queries are validated as read-only before execution, and raw rows stay in your local TinyPivot workspace instead of being dumped into the LLM context window.',
        ],
        bullets: [
          'Direct read-only BigQuery connection included in TinyPivot Free (uses standard ADC or service account credentials)',
          'Live SQL Lineage in TinyPivot Studio lets you inspect, edit, and rerun any query yourself',
          'Works across Claude Code, Claude Desktop, Cursor, Antigravity, OpenCode, Codex, and pi',
        ],
      },
      {
        title: 'Catch silent BigQuery SQL mistakes before stakeholders see them',
        paragraphs: [
          'Syntax errors are easy to spot; silent math bugs are not. TinyPivot flags non-additive rate/percentage columns, zero-row filter mismatches, and dialect issues automatically in Free, while Pro adds deep 1-call warehouse trap profiling for join fan-out double-counting, partial-period cliffs, NULL-dropped inequalities, and mixed currencies.',
        ],
      },
    ],
  },
  'snowflake-mcp-server': {
    title: 'Snowflake MCP Server for Claude Code & Cursor',
    eyebrow: 'MCP Warehouse Guide',
    product: 'mcp',
    description: 'Query Snowflake directly from Claude Code or Cursor with read-only SQL checks, join fan-out trap warnings, interactive pivot tables, and local chart exports.',
    intro: 'TinyPivot MCP turns Claude Code, Claude Desktop, and Cursor into an auditable Snowflake workbench. Your agent queries Snowflake through a read-only connector, renders interactive charts and pivot tables locally, and exposes every SQL query in TinyPivot Studio so you can verify and tweak results without burning another prompt.',
    sections: [
      {
        title: 'Audit every Snowflake query in a local Studio',
        paragraphs: [
          'Instead of squinting at markdown tables in terminal output, every Snowflake query opens in TinyPivot Studio on localhost with the exact SQL, filter summary, interactive data grid, pivot builder, and D3 charts.',
          'You can adjust filters, pivot dimensions, or export 2× social cards and HTML reports locally at $0 in extra LLM tokens.',
        ],
        bullets: [
          'Direct read-only Snowflake support included in TinyPivot Free',
          'Automatic schema search and dialect repair hints keep agent turns short',
          'Export interactive HTML notebooks, 2× Retina PNG social cards, or styled Excel (.xlsx with Pro)',
        ],
      },
      {
        title: 'Trust Layer for Snowflake analytics',
        paragraphs: [
          'TinyPivot Pro adds Recursive Data Memory (remembering verified table joins and gotchas across sessions to cut repeat schema tokens by 47%), deep relational audits for join fan-out and partial periods, and one-step statistical analyses (SRM/Holm A/B testing, multivariate regression, cohort retention, and anomaly detection).',
        ],
      },
    ],
  },
  'postgres-mcp-server': {
    title: 'PostgreSQL MCP Server for Claude, Cursor & Local Agents',
    eyebrow: 'MCP Warehouse Guide',
    product: 'mcp',
    description: 'AST-validated read-only PostgreSQL MCP server with live SQL lineage, DuckDB post-processing, interactive charts, pivot tables, and zero raw rows dumped into chat.',
    intro: 'Most Postgres MCP servers stop at returning raw JSON rows into your LLM context window. TinyPivot combines an AST-validated read-only PostgreSQL connector with local DuckDB post-processing, interactive pivot tables, D3 charts, and a live SQL trace in TinyPivot Studio.',
    sections: [
      {
        title: 'Read-only Postgres without context bloat',
        paragraphs: [
          'Set DATABASE_URL (or configure via npx @smallwebco/tinypivot-mcp@latest init) and ask your agent business questions in plain English. TinyPivot executes read-only SQL against Postgres, keeps the full result set locally on your machine, and sends only compact verified summaries back to the model.',
        ],
        bullets: [
          'AST-validated read-only execution protects production replicas',
          'Click any pivot cell or row in Studio to inspect or send a follow-up slice back to your agent',
          'Works alongside BigQuery, Snowflake, Databricks, ClickHouse, MySQL, and local CSV/Excel files',
        ],
      },
      {
        title: 'When teams upgrade to Pro',
        paragraphs: [
          'Free has no row cap and no trial clock. Upgrade to Pro ($149/yr or $399 lifetime) when outputs go to executives or clients and you need deep SQL trap audits, Recursive Data Memory across sessions, drill-through, all 13 themes, and white-label HTML / styled Excel exports.',
        ],
      },
    ],
  },
  'duckdb-mcp-server': {
    title: 'DuckDB MCP Server for Local CSV, Parquet & Excel Analysis',
    eyebrow: 'MCP Local Analytics',
    product: 'mcp',
    description: 'Analyze CSV, Parquet, JSON, and multi-sheet Excel files locally in Claude Code, Cursor, and pi using DuckDB with SQL lineage, guardrails, and interactive charts.',
    intro: 'TinyPivot MCP pairs an embedded read-only DuckDB engine with an interactive local Studio so AI agents can analyze 50,000+ rows of CSV, Parquet, JSON, and Excel data in milliseconds — without uploading raw data to any cloud or stuffing rows into the context window.',
    sections: [
      {
        title: 'Why local DuckDB beats throwaway agent Python scripts',
        paragraphs: [
          'When agents write ad-hoc Python scripts to inspect local files, every re-sort, pivot, or follow-up filter forces another LLM round-trip and leaves you with static text. With TinyPivot, DuckDB executes deterministic SQL locally, caches the dataset in memory, and gives you a live Studio where you can edit SQL, drag pivot fields, and explore at $0 token cost.',
        ],
        bullets: [
          'Unlimited local rows in Free — CSV, TSV, JSON, JSONL, Parquet, and multi-sheet .xlsx',
          'Measured benchmark gains on small & local models: Inkling 2 Mini went from 78% → 100% and DeepSeek V4.1 hit 100% with 30% fewer turns',
          'Zero cloud uploads — raw rows stay strictly on your machine',
        ],
      },
      {
        title: 'Inspect, edit, and share in one workflow',
        paragraphs: [
          'Every DuckDB query is recorded in the Studio lineage graph with the agent’s explanation. Edit any SQL query directly to rerun it locally, or click Share to turn any chart or pivot table into a 2× Retina PNG social card.',
        ],
      },
    ],
  },
  'excel-csv-mcp-claude': {
    title: 'Analyze Excel (.xlsx) & CSV Files in Claude Code Without Math Errors',
    eyebrow: 'Claude Code Guide',
    product: 'mcp',
    description: 'Stop Claude from misreading preamble rows or hallucinating totals on Excel and CSV files. Local DuckDB MCP with schema detection, pivot tables, and SQL verification.',
    intro: 'Real-world Excel workbooks rarely start on row 1. They have title banners, notes rows, multiple sheets, and rate columns that break if summed naively. TinyPivot MCP detects real headers automatically, runs aggregations in DuckDB instead of the LLM, and opens an interactive Studio so you can verify every figure.',
    sections: [
      {
        title: 'Built for messy multi-sheet Excel workbooks',
        paragraphs: [
          'TinyPivot streams workbook sheets, automatically detects preamble banners and true header rows, lists sibling tabs, and loads clean typed tables into DuckDB. In our MIT KramaBench evaluation, Claude Haiku improved by +22 percentage points on multi-sheet .xlsx tasks when paired with TinyPivot.',
        ],
        bullets: [
          'Automatic Excel preamble & header detection across multi-sheet workbooks',
          'Deterministic pivot & aggregation math — zero LLM arithmetic drift',
          'Renders Unicode charts & sparkline pivot cards right in Claude Code, plus interactive MCP App widgets in Claude Desktop',
        ],
      },
      {
        title: '10-second setup for Claude Code & Claude Desktop',
        paragraphs: [
          'Run npx @smallwebco/tinypivot-mcp@latest init to wire Claude Code, Claude Desktop, Cursor, and other local agents in one step — or install directly as a Claude Code plugin with /plugin marketplace add Small-Web-Co/tinypivot.',
        ],
      },
    ],
  },
  'share-charts-tables-from-ai-agents': {
    title: 'Turn AI Agent Charts & Pivot Tables into Shareable Social Cards',
    eyebrow: 'Studio Feature Guide',
    product: 'mcp',
    description: 'Export charts, pivot tables, and data frames from TinyPivot Studio as 2x Retina gradient social cards ready to paste into X, LinkedIn, Slack, and Reddit.',
    intro: 'Code snippet tools like Carbon and Ray.so made sharing code on X and LinkedIn effortless. TinyPivot Studio brings the same studio-grade polish to data: click Share on any chart, pivot table, or data frame to frame it over a curated gradient backdrop and copy a crisp 2× Retina PNG straight to your clipboard.',
    sections: [
      {
        title: 'Designed for X, LinkedIn, Slack, and executive decks',
        paragraphs: [
          'Raw terminal screenshots and cramped spreadsheets get scrolled past. TinyPivot’s Share Card Studio automatically formats your chart or pivot table with tabular numerals, highlighted peak cells, bold totals, editable headline & takeaway lines, and six curated studio backdrops.',
        ],
        bullets: [
          'Works on D3 charts, grouped pivot tables, and raw data tables',
          'Six curated backdrops (Sunlit Linen, Nordic Slate, Terracotta Dusk, Botanical Pine, Obsidian, Gallery Stone) with subtle film grain',
          'Aspect presets for 16:9 X/LinkedIn feeds, 1:1 Square, or tight Auto framing',
          '1-click Copy Image (⌘V straight into X, LinkedIn, or Slack) and 2× PNG download',
        ],
      },
      {
        title: 'Back every chart with verifiable SQL',
        paragraphs: [
          'Because every card is generated directly from TinyPivot Studio’s verified dataset and SQL trace, your takeaway headline and source line match the exact query behind the chart — no manual re-typing into slide tools.',
        ],
      },
    ],
  },
  'vs-duckdb-mcp': {
    title: 'TinyPivot vs MotherDuck mcp-server-duckdb (2026)',
    eyebrow: 'MCP Comparison',
    product: 'mcp',
    description: 'Honest 2026 comparison of TinyPivot MCP and MotherDuck mcp-server-duckdb for Claude Code and Cursor: Excel handling, local Studio charts, cloud warehouses, pricing, and when to pick each.',
    intro: 'Both TinyPivot MCP and MotherDuck’s mcp-server-duckdb give AI coding agents fast local DuckDB SQL over CSV, Parquet, and JSON files. Disclosure: we build TinyPivot. Below is a side-by-side breakdown of where each tool shines — including when mcp-server-duckdb is the simpler, better choice.',
    sections: [
      {
        title: 'Side-by-side comparison (December 2026)',
        paragraphs: [
          'Both servers run DuckDB locally with no cloud upload required for local files. The main difference is scope: mcp-server-duckdb is a focused SQL query bridge to DuckDB and MotherDuck, while TinyPivot adds an interactive local Studio (charts, pivot tables, SQL lineage), Excel preamble detection, 6 direct cloud warehouse connectors, and deterministic SQL trap auditing.',
        ],
        table: {
          caption: 'Feature and pricing comparison as of December 2026',
          columns: ['Dimension', 'TinyPivot MCP (@smallwebco/tinypivot-mcp)', 'MotherDuck mcp-server-duckdb'],
          rows: [
            ['Price & license', 'Free ($0 forever, unlimited local rows, 6 read-only warehouses); Pro $149/yr or $399 lifetime; Team $699/yr (5 seats)', 'Free & open source (MIT); optional paid MotherDuck cloud account for hosted databases'],
            ['Install & runtime', '1-command Node/npx setup (npx @smallwebco/tinypivot-mcp@latest init); downloads DuckDB automatically', 'Python / uvx (uvx mcp-server-duckdb) pointed at a local .duckdb file or MotherDuck token'],
            ['Excel (.xlsx) & messy files', 'Native multi-sheet .xlsx loader with automatic preamble/header detection and workbook notes', 'Relies on DuckDB extensions/SQL; messy title banners and multi-sheet headers need manual SQL or Python prep'],
            ['Charts, pivots & UI', 'Built-in localhost Studio (D3 charts, pivot tables, SQL lineage, 2× social cards) + Unicode terminal charts & Ghostty TUI', 'SQL text/table output only — pair with Python/matplotlib or Streamlit for charts'],
            ['Cloud warehouses', 'Direct read-only BigQuery, Snowflake, Databricks, ClickHouse, MySQL, and Postgres included in Free', 'MotherDuck cloud DuckDB databases (plus DuckDB attach extensions configured manually)'],
            ['Read/write & persistence', 'Read-only SQL over files & warehouses (named views persist per session); never mutates source databases', 'Supports persistent local .duckdb files and optional read/write mode when configured'],
            ['SQL guardrails & stats', 'Basic rate/empty-filter checks + explain_change & ab_test on Free; deep join fan-out, partial-period, SRM, regression & cohort checks on Pro', 'None built in — relies on the LLM to spot SQL logic or statistical traps'],
            ['Best for', 'Ad-hoc business & data analysis in Claude Code/Cursor where you want visual charts, pivots, Excel support, and verified numbers', 'MotherDuck users or developers who want a minimal, pure-SQL DuckDB MCP with read/write .duckdb database support'],
          ],
        },
      },
      {
        title: 'When MotherDuck mcp-server-duckdb is the better pick',
        paragraphs: [
          'Choose mcp-server-duckdb if you want the lightest possible SQL-only MCP server with zero UI layer, or if your team already stores analytics tables in MotherDuck.',
        ],
        bullets: [
          'You already host data in MotherDuck and want native cloud DuckDB access from Claude or Cursor',
          'You need to create, mutate, or maintain a persistent local .duckdb database file rather than strictly read-only analysis',
          'You prefer a minimal open-source Python/uvx server and already have your own visualization stack',
        ],
      },
      {
        title: 'When TinyPivot MCP is the better pick',
        paragraphs: [
          'Choose TinyPivot MCP when your workflow goes beyond returning raw SQL rows into chat — especially when working with messy multi-sheet Excel workbooks, cloud warehouses, or stakeholders who need charts and verifiable numbers.',
        ],
        bullets: [
          'You analyze multi-sheet .xlsx workbooks or CSV folders (in our MIT KramaBench evaluation, Claude Haiku gained +22.2 percentage points on multi-sheet .xlsx tasks with TinyPivot)',
          'You want interactive pivot tables, D3 charts, and editable SQL lineage locally at $0 extra LLM tokens per click',
          'You query BigQuery, Snowflake, Databricks, ClickHouse, MySQL, or Postgres alongside local files in one read-only tool',
          'You want automated guardrails for silent traps like join fan-out, partial trailing months, and non-additive rates (lifting our 5-model benchmark from 91.1% to 100% on Pro)',
        ],
      },
    ],
  },
  'vs-google-mcp-toolbox': {
    title: 'TinyPivot vs Google MCP Toolbox for Databases (2026)',
    eyebrow: 'MCP Comparison',
    product: 'mcp',
    description: 'Compare TinyPivot MCP and Google MCP Toolbox for BigQuery, Snowflake, and Postgres in Claude and Cursor: ad-hoc analytics Studio vs YAML-configured production database tools.',
    intro: 'Google’s MCP Toolbox for Databases (googleapis/genai-toolbox) and TinyPivot MCP both show up when teams connect Claude or Cursor to BigQuery, Snowflake, and PostgreSQL — but they solve two different jobs. Disclosure: we build TinyPivot. Here is how they compare honestly and when to use each.',
    sections: [
      {
        title: 'Side-by-side comparison (December 2026)',
        paragraphs: [
          'Google MCP Toolbox is production infrastructure for giving AI apps curated, parameterized database tools defined in tools.yaml. TinyPivot MCP is a zero-YAML local analytics sidecar and visual Studio for ad-hoc exploration by engineers and analysts.',
        ],
        table: {
          caption: 'Architecture, connectors, and workflow comparison as of December 2026',
          columns: ['Dimension', 'TinyPivot MCP (@smallwebco/tinypivot-mcp)', 'Google MCP Toolbox (genai-toolbox)'],
          rows: [
            ['Price & license', 'Free ($0 forever for all 6 direct read-only warehouses + unlimited local files); Pro $149/yr or $399 lifetime', 'Free & open source (Apache-2.0); pay only for cloud hosting if deployed remotely'],
            ['Primary job', 'Ad-hoc data analysis, schema exploration, visual charts, pivot tables, and SQL trap auditing inside coding agents', 'Serving curated, parameterized database tools (read or write) to production AI agents and IDE workflows'],
            ['Setup effort', 'npx @smallwebco/tinypivot-mcp@latest init --connect reuses existing gcloud, Snowflake, Databricks, MySQL, and ClickHouse sign-ins; no YAML required', 'Install Go binary or container, define sources and parameterized SQL tools in tools.yaml, and configure auth/connection pools'],
            ['Database coverage', 'BigQuery, Snowflake, Databricks, ClickHouse, MySQL, PostgreSQL + local CSV, Parquet, JSON, and Excel (.xlsx) via DuckDB', 'Broad 30+ database catalog: BigQuery, AlloyDB, Cloud SQL, Spanner, Postgres, MySQL, Snowflake, SQL Server, Firestore, Neo4j, Redis, and more'],
            ['Safety & write support', 'Strictly read-only by design: dry-run/EXPLAIN checks, byte scan caps, statement timeouts, and table allowlists', 'Supports both read and parameterized write/DDL tools with OAuth2/IAM, OpenTelemetry, and server-side pooling'],
            ['Interactive charts & lineage', 'Localhost TinyPivot Studio (D3 charts, pivot tables, editable SQL lineage, HTML/Excel/2× PNG exports) + terminal charts', 'Returns structured tool JSON to the host LLM — no built-in charting, pivoting, or lineage UI'],
            ['Best for', 'Engineers and analysts asking open-ended questions across warehouses and spreadsheets in Claude Code, Cursor, or Antigravity', 'Platform teams deploying shared, governed, read/write database MCP endpoints for production agent apps or GCP-native databases'],
          ],
        },
      },
      {
        title: 'When Google MCP Toolbox is the better pick',
        paragraphs: [
          'Use Google MCP Toolbox when you are building a production AI application or need centralized, team-governed database endpoints rather than a personal local analysis sidecar.',
        ],
        bullets: [
          'You need parameterized write operations, transactions, or tightly locked-down canned SQL queries defined in tools.yaml',
          'Your data lives in databases TinyPivot does not directly connect to — such as Cloud Spanner, AlloyDB, Firestore, Neo4j, or SQL Server',
          'You want a centralized Go server deployed on Cloud Run or Kubernetes with connection pooling and OpenTelemetry observability',
        ],
      },
      {
        title: 'When TinyPivot MCP is the better pick',
        paragraphs: [
          'Use TinyPivot MCP when you want an AI coding agent to explore schemas and answer open-ended analytical questions right now — without authoring YAML tool definitions first — and you want to visually audit every query.',
        ],
        bullets: [
          'You want 1-command setup (init --connect) that reuses existing local gcloud, Snowflake, or Databricks CLI credentials with zero secrets copied',
          'You want built-in BigQuery dry-run scan caps, Snowflake/Databricks EXPLAIN write checks, and 0-scan catalog search out of the box',
          'You combine warehouse pulls with local CSV, Parquet, or Excel files and want interactive charts, pivots, and verifiable SQL lineage locally',
          'In our 4-model BigQuery benchmark (192 runs over 2.7M orders), TinyPivot direct ran 46% faster and 20–25% cheaper than the bq CLI on Claude Haiku and Sonnet',
        ],
      },
    ],
  },
  'vs-python-pandas-claude-code': {
    title: 'TinyPivot MCP vs Claude Code + Python/Pandas Scripts (2026)',
    eyebrow: 'Workflow Comparison',
    product: 'mcp',
    description: 'When to let Claude Code write ad-hoc Python and pandas scripts vs using TinyPivot MCP for CSV, Excel, and warehouse data analysis: accuracy benchmarks, token cost, and tradeoffs.',
    intro: 'The default advice when Claude Code hallucinates spreadsheet totals is: "just tell Claude to write a Python/pandas script." That advice is right — deterministic execution beats LLM mental math every time. Disclosure: we build TinyPivot. Here is an honest look at when plain Python scripts in Bash are enough and where TinyPivot MCP saves time, tokens, and silent mistakes.',
    sections: [
      {
        title: 'Side-by-side comparison (December 2026)',
        paragraphs: [
          'Both approaches move arithmetic out of the LLM and into deterministic code. The tradeoff is between infinite scripting flexibility (Python/pandas) and a purpose-built analytical loop with guardrails, zero-token local exploration, and visual proof (TinyPivot MCP).',
        ],
        table: {
          caption: 'Ad-hoc Python/pandas in Claude Code vs TinyPivot MCP (December 2026)',
          columns: ['Dimension', 'TinyPivot MCP (@smallwebco/tinypivot-mcp)', 'Claude Code + Python / pandas in Bash'],
          rows: [
            ['Price & setup', 'Free forever for unlimited local rows & 6 warehouses (npx @smallwebco/tinypivot-mcp@latest init); Pro $149/yr or $399 lifetime', '$0 extra software cost; uses your existing Python venv (pandas, openpyxl, duckdb, matplotlib)'],
            ['Follow-up slicing & pivoting', '$0 in LLM tokens — filter, sort, switch chart types, drag pivot fields, or edit SQL directly in localhost Studio', 'Every new slice, sort, or chart variation requires another agent turn, script rewrite, and token spend'],
            ['Silent analytical traps', 'Automated SQL & statistical guardrails catch join fan-out, partial trailing periods, NULL drops, non-additive rates, and SRM', 'Python faithfully executes whatever bug the LLM wrote (e.g., fan-out joins or averaging pre-computed rates) with zero warning'],
            ['Measured benchmark accuracy', '93.3% Free → 100% Pro (90/90) across 5 models on 18 trap-laden tasks; 25% faster overall & 2.1× faster on Hard DS', '91.1% baseline (82/90) with full Bash + Python access; small/local models dropped to 78% (Inkling 2 Mini) on trap tasks'],
            ['Multi-sheet Excel (.xlsx)', 'Automatic preamble/title-row detection, sheet listing, and instant DuckDB SQL querying', 'Agent frequently guesses wrong skiprows or sheet names on the first 1–2 turns before inspecting raw cells'],
            ['Visuals & sharing', 'Instant interactive D3 charts, Unicode terminal cards, offline HTML notebooks, and 2× Retina social cards', 'Static matplotlib/seaborn PNGs unless you ask Claude to build and run a separate Streamlit or Plotly app'],
            ['Custom ML & ETL pipelines', 'Not a general-purpose scripting runtime — focused on SQL, pivots, charts, and deterministic BI/DS checks', 'Unmatched flexibility: scikit-learn, PyTorch, custom regex/API scraping, and reusable scripts committed to Git'],
            ['Best for', 'Iterative business/BI analysis, multi-sheet Excel & warehouse exploration, and executive numbers you must verify quickly', 'Custom ML modeling, repeatable ETL pipelines checked into source control, or bespoke publication graphics'],
          ],
        },
      },
      {
        title: 'When plain Python/pandas in Claude Code is the better pick',
        paragraphs: [
          'Do not install an extra MCP server if your job is really software engineering, custom modeling, or building a permanent data pipeline.',
        ],
        bullets: [
          'You are training models, running custom scikit-learn/scipy/PyTorch code, or writing non-SQL simulations',
          'You want a committed, version-controlled Python script in your repository that CI or cron will run later',
          'You need highly bespoke matplotlib or D3 visual layouts with custom annotations that standard chart types do not cover',
        ],
      },
      {
        title: 'When TinyPivot MCP is the better pick',
        paragraphs: [
          'Python solves arithmetic errors, but it does not solve analytical traps or slow terminal iteration. TinyPivot is built for the 80% of daily data questions where you want fast, auditable answers and interactive charts.',
        ],
        bullets: [
          'You are inspecting unfamiliar CSVs, Parquet dumps, messy Excel workbooks, or live BigQuery/Snowflake/Postgres tables',
          'You want automated warnings when an agent’s query silently double-counts rows from a many-to-many join or compares a partial current month to full prior months',
          'You want to inspect every SQL query in a lineage graph, click through charts and pivot tables locally at $0 tokens, and export clean HTML, Excel, or 2× PNG cards',
          'You use fast/cheaper models (Claude Haiku, DeepSeek V4.1, or local Mac models) — in our MIT KramaBench A/B test, TinyPivot lifted Claude Haiku by +6.1 points overall and +22.2 points on multi-sheet .xlsx tasks',
        ],
      },
    ],
  },
}

const guide = computed(() => guides[props.slug] ?? guides['ag-grid-alternatives'])
const isMcpGuide = computed(() => guide.value.product === 'mcp')
</script>

<template>
  <main class="article guide-page">
    <section class="hero">
      <div class="eyebrow">
        {{ guide.eyebrow }}
      </div>
      <h1>{{ guide.title }}</h1>
      <p>{{ guide.intro }}</p>
      <div v-if="isMcpGuide" class="hero-actions">
        <RouterLink to="/docs#setup" class="btn btn-solid">
          Install TinyPivot MCP
        </RouterLink>
        <RouterLink to="/whitepaper" class="btn btn-ghost">
          Read the Benchmarks
        </RouterLink>
      </div>
      <div v-else class="hero-actions">
        <RouterLink to="/ui#demo" class="btn btn-solid">
          Try the Live Demo
        </RouterLink>
        <RouterLink to="/pricing?product=ui" class="btn btn-ghost">
          See Lifetime Pricing
        </RouterLink>
      </div>
    </section>

    <section class="guide-content">
      <article>
        <section v-for="section in guide.sections" :key="section.title" class="content-section">
          <h2>{{ section.title }}</h2>
          <p v-for="paragraph in section.paragraphs" :key="paragraph">
            {{ paragraph }}
          </p>
          <div v-if="section.table" class="comparison-table-wrap">
            <table class="comparison-table">
              <caption v-if="section.table.caption">
                {{ section.table.caption }}
              </caption>
              <thead>
                <tr>
                  <th v-for="col in section.table.columns" :key="col" scope="col">
                    {{ col }}
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(row, rowIdx) in section.table.rows" :key="rowIdx">
                  <th scope="row">
                    {{ row[0] }}
                  </th>
                  <td v-for="(cell, cellIdx) in row.slice(1)" :key="cellIdx">
                    {{ cell }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <ul v-if="section.bullets">
            <li v-for="bullet in section.bullets" :key="bullet">
              {{ bullet }}
            </li>
          </ul>
        </section>

        <section v-if="isMcpGuide" class="install-section">
          <h2>Start locally in one command</h2>
          <p>Free tier includes unlimited local rows, all 6 read-only warehouse connectors, and TinyPivot Studio — no signup or API key.</p>
          <div class="install-grid">
            <div>
              <h3>One-command setup (Claude, Cursor, pi, Antigravity)</h3>
              <code>npx @smallwebco/tinypivot-mcp@latest init</code>
            </div>
            <div>
              <h3>Claude Code plugin</h3>
              <code>/plugin marketplace add Small-Web-Co/tinypivot</code>
            </div>
          </div>
        </section>
        <section v-else class="install-section">
          <h2>Try TinyPivot in your framework</h2>
          <p>Both packages expose the same product behavior and include TypeScript support.</p>
          <div class="install-grid">
            <div>
              <h3>React</h3>
              <code>pnpm add @smallwebco/tinypivot-react</code>
            </div>
            <div>
              <h3>Vue 3</h3>
              <code>pnpm add @smallwebco/tinypivot-vue</code>
            </div>
          </div>
        </section>
      </article>

      <aside v-if="isMcpGuide">
        <h2>MCP Guides</h2>
        <RouterLink to="/bigquery-mcp-server">
          BigQuery MCP server
        </RouterLink>
        <RouterLink to="/snowflake-mcp-server">
          Snowflake MCP server
        </RouterLink>
        <RouterLink to="/postgres-mcp-server">
          PostgreSQL MCP server
        </RouterLink>
        <RouterLink to="/duckdb-mcp-server">
          DuckDB local MCP server
        </RouterLink>
        <RouterLink to="/excel-csv-mcp-claude">
          Excel &amp; CSV in Claude Code
        </RouterLink>
        <RouterLink to="/share-charts-tables-from-ai-agents">
          Shareable social cards
        </RouterLink>
        <RouterLink to="/vs-duckdb-mcp">
          TinyPivot vs DuckDB MCP
        </RouterLink>
        <RouterLink to="/vs-google-mcp-toolbox">
          TinyPivot vs Google MCP Toolbox
        </RouterLink>
        <RouterLink to="/vs-python-pandas-claude-code">
          TinyPivot vs Python/Pandas
        </RouterLink>
        <RouterLink to="/whitepaper">
          Benchmark white paper
        </RouterLink>
        <RouterLink to="/pricing">
          TinyPivot MCP pricing
        </RouterLink>
      </aside>
      <aside v-else>
        <h2>Explore TinyPivot</h2>
        <RouterLink to="/vs-ag-grid">
          TinyPivot vs AG Grid
        </RouterLink>
        <RouterLink to="/ag-grid-alternatives">
          AG Grid alternatives
        </RouterLink>
        <RouterLink to="/best-react-pivot-table-libraries">
          React pivot table guide
        </RouterLink>
        <RouterLink to="/best-vue-pivot-table-components">
          Vue 3 pivot table guide
        </RouterLink>
        <RouterLink to="/nuxt-3-data-grid-pivot-table">
          Nuxt 3 data grid guide
        </RouterLink>
        <RouterLink to="/vs-tanstack-table">
          TinyPivot vs TanStack Table
        </RouterLink>
        <a href="https://github.com/Small-Web-Co/tinypivot" target="_blank" rel="noopener">GitHub documentation</a>
      </aside>
    </section>

    <section v-if="isMcpGuide" class="cta">
      <h2>Verify every number. Share polished visuals in one click.</h2>
      <p>TinyPivot MCP Free runs 100% locally with no row limit. Upgrade to Pro for deep SQL trap audits, full statistics, and white-label exports.</p>
      <RouterLink to="/docs#setup" class="btn btn-solid">
        Get Started Free
      </RouterLink>
    </section>
    <section v-else class="cta">
      <h2>Start free. Upgrade when your analytics surface grows.</h2>
      <p>Free pivot tables for React and Vue 3, with lifetime Pro licensing for advanced features.</p>
      <RouterLink to="/ui#demo" class="btn btn-solid">
        Open the Demo
      </RouterLink>
    </section>
  </main>
</template>

<style scoped>
.hero {
  display: grid;
  gap: 16px;
}

.hero > p {
  max-width: 40rem;
  font-size: 1.15rem;
}

.eyebrow {
  font-family: var(--font-mono);
  font-size: 0.72rem;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--ink-faint);
}

.hero-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 8px;
}

.guide-content {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 40px;
}

.content-section + .content-section,
.install-section {
  margin-top: 40px;
}

.comparison-table-wrap {
  margin: 20px 0;
  overflow-x: auto;
  border: 1px solid var(--rule);
}

.comparison-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.9rem;
  line-height: 1.5;
}

.comparison-table caption {
  padding: 10px 14px;
  text-align: left;
  font-family: var(--font-mono);
  font-size: 0.74rem;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--ink-faint);
  border-bottom: 1px solid var(--rule);
}

.comparison-table th,
.comparison-table td {
  padding: 12px 14px;
  text-align: left;
  vertical-align: top;
  border-bottom: 1px solid var(--rule);
}

.comparison-table thead th {
  font-family: var(--font-mono);
  font-size: 0.78rem;
  font-weight: 600;
  background: var(--win);
  color: var(--win-ink);
}

.comparison-table tbody th {
  font-weight: 600;
  white-space: nowrap;
  width: 180px;
}

.comparison-table tbody tr:last-child th,
.comparison-table tbody tr:last-child td {
  border-bottom: 0;
}

.install-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  margin-top: 16px;
}

.install-grid code {
  display: block;
  overflow-x: auto;
  padding: 12px 14px;
  background: var(--win);
  color: var(--win-ink);
  font-size: 0.8rem;
  white-space: nowrap;
}

aside {
  display: grid;
  align-content: start;
  gap: 2px;
  padding-top: 20px;
  border-top: var(--line);
}

aside h2 {
  font-family: var(--font-mono);
  font-size: 0.72rem;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--ink-faint);
}

aside a {
  display: flex;
  align-items: center;
  min-height: 40px;
  border-bottom: 1px solid var(--rule);
  text-decoration: none;
}

aside a:hover {
  color: var(--accent);
}

.cta {
  display: grid;
  gap: 12px;
  justify-items: start;
}

.cta > * {
  max-width: 40rem;
}

@media (min-width: 1024px) {
  .guide-content {
    grid-template-columns: minmax(0, 1fr) 260px;
    gap: 64px;
  }

  aside {
    position: sticky;
    top: 88px;
  }

  .install-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
