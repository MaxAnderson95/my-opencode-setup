---
name: html-reports
description: Write self-contained HTML reports and artifacts in the user's AgentDrop v3 visual design, including status and incident reports, implementation plans, PR reviews, code and research explainers, slide decks, design explorations, and small interactive editors. Use when the user asks for an HTML report, artifact, page, or writeup, or when a rich readable document would serve better than markdown.
---

# HTML Reports

Produce a single self-contained `.html` file, upload it to AgentDrop as a Draft for the user to review,
and revise that Draft until the user says to publish.

**The layout, structure, sections, and composition are yours to design.** There is no template
and no prescribed set of "report shapes" — modern models design well on the fly. Read the real
context, decide what the document should be, and build it. The only fixed constraints are the
visual design system below (palette, type, surfaces, motion) and that **every report must be fully responsive and
genuinely good-looking on a phone** — these are published to a URL and routinely read on mobile,
so mobile is a first-class target, not an afterthought (see
[Responsive](#responsive--mandatory-on-every-report)).

## First step

If Anthropic's `frontend-design` skill
([anthropics/skills: frontend-design](https://github.com/anthropics/skills/tree/main/skills/frontend-design))
is available, load it and apply it. That skill carries the guidance for distinctive, intentional
visual design; this skill supplies the palette and type it must be expressed in. Where the two
disagree, this skill wins: the paper and coral palette and mono for machine values are
AgentDrop's brand, not the generic tells that skill warns about. If it is not
installed, first offer to install it for the user from that link before you start the report.

## Review and publish through AgentDrop

The user reviews every report as an AgentDrop Draft, unless they name another destination. Load the
`agentdrop` skill: it owns the upload mechanics (auth, the multipart call, Draft re-uploads,
publishing, multi-file bundles).

1. Write the complete report to a local `.html` file in the current project or working directory.
   It is the source you edit between rounds, so keep it out of temporary directories.
2. Create a report Artifact as a Draft, open its owner review link in the user's browser, and
   hand back that one link, following the `agentdrop` skill's "Hand back one link" rule.
3. For every requested change, edit the local file, re-upload the Draft to the same Artifact, and
   reopen and hand back the same owner review link. A change is done when the Draft shows it.
4. Publish when the user says to. Later edits to a published report go to the same Artifact as a new
   Draft, so the URL stays stable.

## Design system: AgentDrop v3 (the one hard constraint)

Reports open in the AgentDrop viewer: a grainy navy inspector on the left (a 30px navy spine
when collapsed, and collapsed by default on phones) and the report edge to edge on the stage
beside it. Build each report as another page of the AgentDrop Dashboard: paper page, white
sheets with soft 12px corners, navy ink, Schibsted Grotesk headings at heavy weight with tight
tracking, Archivo text, and bright coral used as a pen mark rather than a fill.

The report gets the stage, not the window: on desktop the open inspector takes
`clamp(320px, 25vw, 370px)`, so a 1440px window leaves the report about 1080px; on phones the
spine takes 30px, so a 390px phone leaves 360px. Design and check at those widths. A navy
masthead at the top of the report sits flush against the navy inspector and reads as one
binding with it, which is intended.

Reports are **light only**. The Dashboard has a dark appearance, but the viewer stage and
inspector do not follow it, so a report never ships a dark theme.

### Color tokens (use these exact values)

```css
:root {
  color-scheme: light;
  --navy:          #1c2b4a;  /* ink on paper, and every navy surface */
  --ink:           #1c2b4a;
  --paper:         #f7f6f2;  /* page background */
  --sheet:         #ffffff;
  --sheet-edge:    #e3dfd5;  /* sheet border, table rules, control hairlines */
  --hairline:      #d9d6cc;  /* rules between list rows on paper */
  --code:          #f1f2f4;  /* code, inline chips, quiet inset panels, tags */
  --muted-ink:     #596679;  /* secondary prose, labels, captions, axis text (AA on white) */
  --signal:        #ff765e;  /* bright coral: marks, dots, active underlines, the one chart mark */
  --coral:         #b83e28;  /* coral TEXT, links on hover, focus ring, attention badges */
  --coral-hover:   #9d301d;
  --coral-wash:    rgba(228, 87, 61, 0.14);
  --coral-edge:    rgba(228, 87, 61, 0.45);
  --ink-edge:      rgba(28, 43, 74, 0.3);
  --ink-edge-soft: rgba(28, 43, 74, 0.25);
  --row-hover:     rgba(28, 43, 74, 0.02);
  /* On navy surfaces */
  --onfill:        #f7f6f2;  /* text on navy */
  --muted-on-navy: #bbc6da;  /* secondary text on navy */
  --signal-on-navy:#ff947f;  /* coral text and current markers on navy */
  --mint-on-navy:  #98ead8;  /* done / latest on navy */
  --onfill-rule:   rgba(247, 246, 242, 0.2);
  --onfill-edge:   rgba(247, 246, 242, 0.3);
  --onfill-wash:   rgba(247, 246, 242, 0.1);
  /* Category tones (the Dashboard's Kind colors): small fills only */
  --tone-blue-wash:  #dee6f2;  --tone-blue-ink:  #2f4f84;  --tone-blue:  #7597cb;
  --tone-green-wash: #d6ebe6;  --tone-green-ink: #185b5d;  --tone-green: #55ad98;
  --tone-peach-wash: #ffe4df;  /* pending / draft, with --coral text */
  --shadow-sheet: 0 2px 3px rgba(28, 43, 74, 0.04), 0 6px 16px rgba(28, 43, 74, 0.035);
  --shadow-lift:  0 9px 24px -8px rgba(28, 43, 74, 0.3);
  --shadow-modal: 0 18px 50px rgba(28, 43, 74, 0.28);
  --radius:       8px;   /* controls, inline code, alerts, icon tiles use 9px */
  --radius-sheet: 12px;  /* sheets and cards */
}
```

**Coral has two weights.** `--signal` is the bright mark: a trailing period, a 3px active
underline, a 7px status dot, the one highlighted bar or line in a chart, the current timeline
node. It never sets running text on paper. `--coral` is the readable coral: text, link hover,
the focus ring, attention badges and alerts. Spend coral on what the reader must act on or look
at first.

**Meaning, in order of loudness:** coral is attention (a problem, an exception, the action, the
current item); peach (`--tone-peach-wash` with coral text and a signal dot) is pending or draft;
green is done or healthy; blue is informational or a neutral category; navy ink and muted ink are
everything else. Tones fill only small things (badges, icon tiles, status dots, chart series), not
whole sheets or sections. A report that needs none of them stays navy and coral, which is the
default look. To set one category apart (the theme a report is about), give it the blue tone
and leave the other categories neutral; green stays reserved for done, shipped, or healthy.

### Typography (load via Google Fonts)

```html
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Schibsted+Grotesk:wght@400..900&family=Archivo:wght@400..700&family=Spline+Sans+Mono:wght@400..600&display=swap">
```

```css
--display: "Schibsted Grotesk", "Archivo", -apple-system, BlinkMacSystemFont, sans-serif;
--body:    "Archivo", -apple-system, BlinkMacSystemFont, sans-serif;
--mono:    "Spline Sans Mono", ui-monospace, monospace;
```

The variable-weight ranges in the URL are what render the 650 to 780 weights below; a static
weight list would round them.

| Role | Setting | Use |
|---|---|---|
| Display | Schibsted Grotesk 690, `clamp(2rem, 4vw, 2.85rem)` / 1.1, `-0.04em` | the page title, `text-wrap: balance` |
| Section | Schibsted Grotesk 650, 1.25rem (19px on phones) / 1.2, `-0.025em` | sheet and section headings |
| Card title | Schibsted Grotesk 650, 16 to 18px / 1.25, `-0.025em` | titles inside cards, disclosure summaries |
| Figure | Schibsted Grotesk 680, 1.9 to 2.2rem / 1, `-0.03em`, proportional figures | stat figures (Schibsted's `tabular-nums` puts a wide gap around the comma) |
| Body | Archivo 400, 14 to 15px / 1.5 | prose; a lede is 16px in `--muted-ink` |
| Label | Archivo 600, 13px / 1.4, `--muted-ink`, **sentence case** | table heads, field and stat captions, ledger keys |
| Meta | Archivo 500, 12 to 13px, `--muted-ink`, `tabular-nums` | dates, counts, secondary lines under a title |
| Mono | Spline Sans Mono 500, 12.5px (11.5 to 13px) | machine values only: IDs, PR and issue numbers, versions, hashes, hosts, URLs, paths, code, table figures; inside a badge they stay in the badge's Archivo |

Headings are Schibsted Grotesk, upright, heavy, and tightly tracked. No serif, no italic, and no
uppercase tracked labels anywhere: AgentDrop v3 sets every label in sentence case. Emphasis inside
prose is Archivo 600. Dates and times are Archivo with `tabular-nums`, not mono.

### Surfaces and texture

- **Paper page, white sheets.** The column is centered, `max-width: 60rem` for a read-through
  report and up to `84rem` for a wide dashboard-style one, with 40px side gutters on desktop and
  20px on phones and about 48px of top padding (28px on phones). A sheet is white with a 1px
  `--sheet-edge` border, `--radius-sheet`, `--shadow-sheet`, and 20px by 24px padding (16px on
  phones); its title row is a flex row of the section heading and an optional right-aligned link,
  action, or meta note. Give each sheet `container-type: inline-size` so its contents can reflow
  to the sheet's own width.
- **Open sections on paper.** The Dashboard puts many sections straight on the paper with no
  card: a section line (heading left, a 600 14px "View all"-style link or meta right, 18px below
  it) over rows divided by 1px `--hairline` top borders. Use open sections for lists and prose,
  sheets for grouped tables, forms, and figures, so the page does not become a wall of identical
  cards. Space top-level sections about 48px apart, sheets in a group 18 to 24px apart.
- **Ink grain on navy.** Every navy surface in v3 (masthead, inspector, spine, sign-in panel,
  welcome dialog) carries a fine, irregular noise grain, like a cloth-bound cover. Give a report
  at most one navy surface, for the part that should read as the binding (a masthead band with the
  title, or a verdict panel), and texture it the way the product does:

  ```html
  <section class="navy">
    <svg class="ink-grain" aria-hidden="true">
      <defs>
        <filter id="ink-noise" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">
          <feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="3" stitchTiles="stitch"/>
          <feColorMatrix values="0 0 0 0 .52  0 0 0 0 .71  0 0 0 0 .85  1.6 0 0 0 -.65"/>
        </filter>
        <pattern id="ink-grain" width="160" height="160" patternUnits="userSpaceOnUse">
          <rect width="160" height="160" filter="url(#ink-noise)"/>
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill="url(#ink-grain)"/>
    </svg>
    ...
  </section>
  ```

  ```css
  .navy { position: relative; isolation: isolate; background: var(--navy); color: var(--onfill); }
  .ink-grain { position: absolute; inset: 0; width: 100%; height: 100%; z-index: -1;
               pointer-events: none; opacity: .16; }
  ```

  A full-width masthead band is a flat rectangle (no radius) whose inner content aligns with the
  page column; a verdict panel inside the column takes `--radius-sheet`. On navy, secondary text
  is `--muted-on-navy`, coral text and current markers are `--signal-on-navy`, done is
  `--mint-on-navy`, rules are 1px `--onfill-rule` (dotted between ledger rows), outlined controls
  use `--onfill-edge`, and the focus ring is `--signal`. Links on navy are `--onfill` with an
  `--onfill-edge` bottom border that turns `--signal-on-navy` on hover; inline code on navy is
  mono `--onfill` on an `--onfill-wash` fill with no border.
- **Rules.** Table rows and fact rows are separated by solid 1px `--sheet-edge` lines; open list
  rows by solid 1px `--hairline`. Dotted lines are reserved for timeline connectors and ledger
  rows on navy.
- **Pen marks.** The `agentdrop.` wordmark (Schibsted Grotesk 780, `-0.04em`, lowercase, a
  `--signal` trailing period) is the model: a signal period after the title on a navy masthead,
  a 3px signal underline under the current tab, a 7px signal dot before a pending label, a 20px
  line icon in `--coral` beside the one section heading that matters. Use one or two of these
  decorative marks per report. Signal that a component calls for (the current timeline node, a
  pending dot, the one highlighted chart mark) carries meaning and does not count against them.
- **Selection and caret:** `::selection { background: var(--ink); color: var(--paper); }` and
  `caret-color: var(--coral)`.

### Components to borrow from the product

- **Buttons:** Archivo 600, `--radius`, `min-height: 40px`, 8px by 16px padding, 14px (small:
  32px tall, 12px padding, 13px). Primary is an `--ink` fill with white text that turns `--coral`
  on hover. Secondary is white with a 1px `--ink-edge-soft` border that turns `--ink` on hover.
  Danger is a `--coral-edge` outline with coral text and a `--coral-wash` hover. Ghost is
  `--muted-ink` text that turns coral.
- **Links:** ink text with a transparent 1px bottom border; on hover the text and border turn
  `--coral`.
- **Badge:** a pill (999px), Archivo 600 12px sentence case, `0.2rem 0.6rem` padding, 1px
  `--ink-edge-soft` border with ink text. Attention: `--coral-wash` fill, `--coral-edge` border,
  `--coral` text. Pending: `--tone-peach-wash` fill with coral text and a 7px signal dot before
  the label. Done and info: the green and blue wash with their `-ink` text and no border.
- **Tag:** a chip for names (services, repos, hosts, labels): Archivo 500 12px / 1.4,
  `3px 7px` padding, 5px radius, `--code` fill, `--muted-ink` text, written as the name is written.
- **Icon tile:** a 40px square with a 9px radius holding a 20px line icon (inline SVG, 1.8 stroke,
  round caps and joins). Neutral is `--code` with muted ink; a tone tile uses that tone's wash
  and ink. The Dashboard leads every list row and search result with one.
- **List row:** a flex row with a 1px `--hairline` top border and 15px vertical padding: an icon
  tile, then a title (Archivo 600 15px) over a meta line (13px `--muted-ink`), then any trailing
  small button or figure. In an index-style list (items the reader scans and opens) both lines are
  single-line with ellipsis on desktop; where the meta line carries the explanation, let it wrap.
  On phones the meta may always wrap and a trailing figure may drop below the text. Hover turns a
  linked title coral.
- **Stat:** in a report header, counts sit with the title as an inline row of 16px line icons
  plus muted 500 tabular text ("14 PRs", "3 incidents"), the way the Dashboard heading shows its
  counts: beside the title on paper, or under the lede on a navy masthead in `--muted-on-navy`. For figures that carry the report, use stat sheets: a Label caption over a Figure, flex
  column with `justify-content: space-between` so figures share a baseline when a caption wraps;
  a unit goes in a muted `<small>` at about half size. Lay stat sheets on
  `repeat(auto-fit, minmax(8rem, 1fr))` with an 18px gap (12px on phones), which keeps two
  columns in a phone sheet's roughly 290px.
- **Facts ledger:** rows on a `auto minmax(0,1fr)` (or fixed label width) grid with 20px column
  gap, 8px vertical padding, and a 1px `--sheet-edge` top border; keys in the Label style, values
  in 13px 500 body or mono (below about 420px, make the label column `minmax(6rem, 40%)`). On navy, use the inspector's version: a `72px minmax(0,1fr)` grid,
  13px, keys in `--muted-on-navy`, dotted `--onfill-rule` between rows.
- **Table:** `th` in the Label style, left aligned, `nowrap`, 8px by 0.65rem padding over a 1px
  `--sheet-edge` bottom border; `td` with 16px by 0.65rem padding and a 1px `--sheet-edge`
  bottom border (none on the last row), `--row-hover` on hover; figures in 13px mono 500
  `tabular-nums`. A leading name column can carry an icon tile and a 600 title over a mono meta
  line. See [Responsive](#responsive--mandatory-on-every-report) for how it reflows.
- **Tabs:** underline tabs are Archivo 600 labels in `--muted-ink` with 12px by 0 padding and a
  3px transparent bottom border over a 1px `--hairline` rule; the current tab is ink with a
  `--signal` underline. A segmented control is a white `10px`-radius box with a `--sheet-edge`
  border and 4px padding, whose 6px-radius options turn `--ink` filled with white text when
  pressed. Mark tabs up as `role="tablist"`/`tab`/`tabpanel` with `aria-selected`, roving
  `tabindex`, and Left/Right arrow keys; on phones the tab row scrolls sideways
  (`overflow-x: auto`, hidden scrollbar) rather than wrapping.
- **Disclosure:** `<details>` with a 1px top border; the summary is a flex row in the Card title
  style with 14px vertical padding and a chevron at the right that turns 180 degrees when open.
  The body sits below with 0 0 16px padding; the last disclosure in a group also gets a bottom
  border.
- **Timeline:** the inspector's Versions list. A 1px dotted vertical connector (`--ink-edge` on
  paper, `--onfill-rule` on navy), 9px round nodes with a 1px `currentColor` border, the version
  or step in mono 600 13px (Archivo 600 when the step is a phrase, not a machine value), its time
  or outcome in muted 12px `tabular-nums`. Milestone nodes (a release, a tag, the step where a
  process changes character) fill with ink; ordinary steps stay hollow. The current or failing node fills with `--signal` (on navy, `--signal-on-navy`)
  and carries a `0 0 0 4px` wash ring. Use it only for content that is a real sequence.
- **Notice card:** for a pending, stale, or attention state: 14px padding, `--radius-sheet`,
  `background: color-mix(in srgb, #fff 94%, var(--signal))`, a 1px `--coral-edge` border, and its
  heading in the Card title style. An
  inline error alert is smaller: `--radius`, `--coral-wash` fill, `--coral-edge` border, coral
  text at 0.88rem.
- **Code:** inline code has a `--code` fill, a 1px `--sheet-edge` border, `--radius`, mono
  0.82rem, `0.15rem 0.4rem` padding, `overflow-wrap: anywhere` and
  `box-decoration-break: clone` so a long token wraps inside its chip instead of pushing past a
  phone's edge; the same `overflow-wrap` goes on mono values in tables and ledgers. A block is the same with 12px by 14px padding and
  `overflow-x: auto`.
- **Charts:** axis and tick text in Archivo 12px `--muted-ink` `tabular-nums` (mono only for
  machine values such as versions or hosts), gridlines 1px `--sheet-edge`, series in navy ink,
  `--tone-blue`, `--tone-green`, and `--muted-on-navy` as a quiet baseline, with `--signal`
  reserved for the one mark the reader should see first. Round bar tops by 3px. Tick and axis
  labels are plain SVG text; put PR links in the HTML around the chart (a caption or annotation).
  SVG text scales with the viewBox, so size each viewBox to the width the chart actually renders
  at (a chart in a half-width column gets a half-width viewBox) and check that its text lands at
  11 to 12px on screen, not shrunk to 8.
- **Diagrams** (flows, architecture, decision trees) use the same palette: nodes are white
  rects with a 1px `--sheet-edge` stroke and an 8px radius, titles in Archivo 600 14px ink,
  details in 12px muted (mono only for machine values), connectors 1px `--ink-edge` with small
  arrowheads and 12px muted edge labels. The entry node is a pill with a `--code` fill and no
  stroke. The terminal or path that matters gets a `--signal`
  stroke and dot.
- **Focus ring:** `outline: 2px solid var(--coral); outline-offset: 2px` on paper,
  `var(--signal)` on navy.

### Motion

AgentDrop v3 moves with one vocabulary; reuse its curves and timings so a report feels like the
product. Put every animation inside `@media (prefers-reduced-motion: no-preference)` and keep JS
motion behind a `matchMedia('(prefers-reduced-motion: reduce)')` check.

```css
--ease-out: cubic-bezier(0.22, 1, 0.36, 1);    /* entrances, reveals, disclosures */
--ease-pop: cubic-bezier(0.34, 1.56, 0.64, 1); /* small overshoot: a mark, a chip, a star */
--ease-slide: cubic-bezier(0.65, 0, 0.35, 1);  /* panels and drawers */
@keyframes page-in { from { opacity: 0; transform: translateY(-14px); } 40% { opacity: 1; } }
@keyframes rise-in { from { opacity: 0; transform: translateY(6px); } }
```

- **Header on load:** the header (or navy masthead) drops in with `page-in` over 300ms
  `--ease-out` after a 110ms delay, like a Dashboard page change.
- **Sheets on scroll, once:** the reveal unit is each top-level block: an open section with its
  section line, or a sheet or navy verdict panel that stands alone. Each rises in with `rise-in` over 340ms
  `--ease-out` when it first scrolls into view; its table rows or list rows follow with the same
  `rise-in`, staggered 35ms apart and capped at 12 rows, the way Load more brings rows in. A
  grid of stat sheets reveals as one unit, its tiles staggered the same 35ms. Charts and figures
  animate at that moment. Each sheet animates once per page load.
- **Figures** count up from zero over 800ms with a cubic ease-out (`1 - (1 - t) ** 3`) in a
  `requestAnimationFrame` loop, started when their sheet reveals.
- **Charts** draw their signal mark last, after the other marks: a point or dot pops over 460ms
  `--ease-pop`, a signal bar grows like the others but starts last, a line is revealed with a
  `clip-path: inset(0 100% 0 0)` to `inset(0)` animation over about 900ms, or bars growing with
  `scaleY(0)` (`scaleX(0)` for horizontal bars) to `none` over about 700ms, each growing away
  from the zero line (`transform-box: fill-box` with the origin on the edge touching the axis), so
  bars below or left of zero grow outward too.
- **Responses to the reader:** color, background, and border changes transition over 140ms;
  `<details>` opens over 220ms `--ease-out` (with `interpolate-size: allow-keywords` where
  supported) while its chevron turns over 200ms `ease-in-out`; a revealed panel's lines settle in
  6px from above over 180ms; exits fade over 110ms ease-in; panels slide over 350ms
  `--ease-slide`; a card lifts to `--shadow-lift` on hover; a confirming check draws its stroke
  over 240ms.

The whole budget is the header load, the once-per-sheet scroll reveal, and motion that answers
the reader. Animation never loops.

**Wire the scroll reveal this way** so content is never stuck hidden:

1. A tiny script in `<head>` adds `reveal-on` to `<html>` only when
   `matchMedia('(prefers-reduced-motion: no-preference)')` matches and `IntersectionObserver`
   exists, so sheets are hidden before first paint and never flash.
2. All hiding CSS is scoped under `.reveal-on` inside the `no-preference` media query: sheets
   start at `opacity: 0`, chart lines at the hidden `clip-path`, bars at `scaleY(0)`. Adding
   `.in` to a sheet sets the visible end state and runs its animations.
3. One `IntersectionObserver` (`rootMargin: '0px 0px -10% 0px'`, `threshold: 0.08`) watches the
   sheets. On the first callback where a sheet intersects, add `.in`, start its count-ups, and
   `unobserve` it. A sheet whose `boundingClientRect.bottom <= 0` (already scrolled past, as
   after a reload mid-page) gets `.in` plus `.seen`, where `.seen` sets `animation: none` on it
   and its children, so it appears without animating offscreen.
4. With reduced motion or no `IntersectionObserver`, `reveal-on` is never set and everything
   renders visible and still.

## Technical requirements

- **Prefer one self-contained file**: keep the primary HTML, CSS, JS, and SVG inline in a single
  document, no build step and no CDN scripts. The Google Fonts `<link>` above is the only external
  dependency the primary file should reach for. (When a report genuinely needs companion assets,
  AgentDrop can serve them as a bundle — see [Multi-file reports](#multi-file-reports).)
- **Real data** from the actual context (git log, code, tickets, conversation) — never lorem
  ipsum. If any data is illustrative/fictional, say so in the footer.
- **Draw, don't describe**: inline SVG for charts, timelines, and diagrams. No ASCII art, no
  external images.
- **`<head>` musts**: a proper `<title>`, `<meta name="robots" content="noindex, nofollow">`,
  and `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">`
  plus `<meta name="theme-color" content="#f7f6f2">` and `<meta name="color-scheme" content="light">`.
- **Footer**: a quiet footer below a 1px `--hairline` rule, in Archivo 12.5px `--muted-ink`, with
  the sources and a generated timestamp with its zone abbreviation ("Dec 15, 2026, 9:58 PM EST");
  machine values in it (commit SHAs, IDs, hosts) are mono.
- **Link every PR reference** to the PR on GitHub, wherever it appears in HTML text: prose,
  tables, timeline, follow-ups, footer. A row whose title already links to the PR need not link
  its `#n` again; SVG tick labels stay plain.
- **Link Dash0 evidence into Dash0**: every trace ID, span ID, and log record drawn from Dash0
  links to the matching Dash0 view, built with the Dash0 MCP's `generateDash0Url` and bounded by
  a time range. Leave metric charts unlinked: Dash0 query-builder links open from an AgentDrop
  report in a sandboxed tab (no `allow-popups-to-escape-sandbox`), where Dash0 drops the query
  and shows an empty builder, even though the same URL works when pasted into a browser.
- **External links open a new tab**: give every `http(s)` link `target="_blank"
  rel="noopener noreferrer"`. AgentDrop renders the report in a sandboxed iframe, so a plain link
  navigates the frame itself, and sites such as GitHub refuse to load inside a frame. In-page
  `#anchor` links stay as they are.

## Responsive — mandatory on every report

Reports are read on phones. Every report must be **mobile-native on a phone and unchanged on
desktop** — not a shrunk desktop with sideways scrolling. Collapse the desktop layout to mobile
with media queries. Data tables reflow into labelled records the way the Dashboard's do, rather
than becoming horizontal scroll strips: a tiny inline script copies each `<thead>` label into its
cells' `data-label`, and an `@container` query on the sheet (around 560px) visually hides the
`thead` (kept for assistive technology), turns each `tr` into a two-column `minmax(0,1fr)` grid
with 1px `--sheet-edge` rules between records, spans the name cell across the row, and prints
each label above its value via `td[data-label]::before` with
`font: 500 12px/1.5 var(--body); color: var(--muted-ink)` (the shorthand matters: it resets a
mono cell's family, so labels never inherit mono). The spanning name cell gets no label.

A chart whose right side carries data gets a second, narrow SVG (about a 300-unit viewBox, the
width left inside a sheet on a 360px stage, so its text stays 11 to 12px; tighter axis range; a column chart with many categories may become horizontal bars there)
swapped in by a media or `@container` query, because a scrolled chart hides its ending. A diagram
whose right side carries content (outcomes, terminals) follows the same two-SVG rule; other wide
one-offs (code, long diagrams) sit in `overflow-x:auto` wrappers.

Three hard-won correctness rules (each fixed a real bug):

- **Put all responsive `@media` and `@container` blocks at the END of the stylesheet** — a later
  base rule of equal specificity silently wins inside them.
- **Grid tracks holding arbitrary content are `minmax(0,1fr)`, never bare `1fr`** — `1fr`'s auto
  minimum lets a wide child blow the layout past the viewport.
- **`section[id] { scroll-margin-top: ... }`** so anchor jumps clear any sticky/fixed bar.

Only if the user reports a rendering problem, run a Playwright QA pass, and only if Playwright is
already available. Check first without installing anything (for example
`npx --no-install playwright --version`). If it is available, verify against installed Chrome
(`npx --no-install playwright screenshot --browser=chromium --channel=chrome --viewport-size=390,844 "file://<path>" out.png`)
at 390 / 800 / 1280px. `chrome --headless --screenshot` lies about narrow widths on macOS.
If Playwright is not available, skip the QA pass and carry on with the rest of the workflow. You
may mention to the user afterward that Playwright wasn't found, so no QA pass was run, but do not
offer to install it.

## Interactivity

Vanilla JS only, inline `<script>`, no frameworks. Good uses: tabs, collapsible `<details>`,
copy-to-clipboard, sliders, drag-to-reorder. Any interactive editor must export its state back to
text (markdown in a `<textarea>` or clipboard) so a human can paste it back into the loop.

The viewer frames the report in a sandboxed iframe whose permissions policy blocks
`navigator.clipboard` (it throws `NotAllowedError`). Copy synchronously inside the click handler:
put the text in an offscreen `<textarea>`, `select()` it, and call `document.execCommand('copy')`,
which works there. If it returns `false`, leave the text selected in a visible field and label
the button "Select and copy". Confirm success the product's way: the label becomes "Copied" with
a check that draws in, for 2s.

## Multi-file reports

AgentDrop can serve a **multi-file artifact** as a small static site (an `index.html` entry
document plus companion files). So when a report genuinely needs separate assets — images, a large
third-party JS library, a standalone stylesheet, or downloadable raw data — you can ship them
alongside `index.html` instead of inlining everything; see the `agentdrop` skill for the mechanics.
Still prefer a single self-contained `index.html` by default.
