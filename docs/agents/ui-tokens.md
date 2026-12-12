# UI Tokens

The active design tokens live in `apps/web/src/styles.css`. Use these CSS variables and the Tailwind theme mappings instead of hard-coded values. Every value below is a decision: adding a new size, radius or color means changing this file, not adding an arbitrary value in a component.

## Fonts

- Sans: `Geist Variable` (`--font-sans`), self-hosted through fontsource, with a metric-matched `Geist Fallback` so the first paint does not shift.
- Mono: `Geist Mono Variable` (`--font-mono`), for every duration, total, count and id.
- There is no heading face. `--font-heading` maps to the sans so older `font-heading` classes still resolve.
- The body sets `font-variant-numeric: tabular-nums`, so digits line up everywhere.

## Type scale

Seven sizes, mapped to Tailwind's `text-*` utilities:

| Token           | Size | Utility     | Use                                              |
| --------------- | ---- | ----------- | ------------------------------------------------ |
| `--text-2xs`    | 11px | `text-2xs`  | Column labels, keyboard hints                    |
| `--text-xs`     | 12px | `text-xs`   | Secondary text, chips, values, descriptions      |
| `--text-sm`     | 13px | `text-sm`   | Body and every control                           |
| `--text-base`   | 14px | `text-base` | Page titles in the top bar, emphasized rows      |
| `--text-lg`     | 16px | `text-lg`   | Section headings on settings pages, figures      |
| `--text-xl`     | 20px | `text-xl`   | An object's title on a detail page, dock readout |
| `--text-figure` | 28px | `text-2xl`  | The one large number on a page                   |

Font weights: 400 for text, 500 for labels, buttons and row titles, 600 for page and object titles. Nothing heavier. Letter spacing stays `0`, except `tracking-tight` on the figure size.

## Controls

- `--control-height: 28px` for buttons, toggles, segmented controls and icon buttons. The narrow view's touch controls are the exception: the floating navigation has 44px targets in a `--narrow-nav-height` (54px) bar, and Day and Backlog rows' commands are 32px (council rounds 14 and 15).
- `--control-height-lg: 32px` for primary actions and every input, textarea and select.
- `--diff-line-height: 20px`: one row of a diff in Deck, the 12px mono line with room to read it. A hunk holds that height per row before it draws.
- `--control-font-size` is the body size.
- Button sizes: `xs` 20px, `sm` 24px, default 28px, `lg` 32px; icon buttons `icon-xs` 20px, `icon-sm` 24px, `icon` 28px, `icon-lg` 32px.

## Radius

- `--radius-sm: 4px` for chips, inputs, menu items and the small button sizes.
- `--radius-md: 6px` (`--radius`, `--control-radius`) for buttons, rows, board cards and the dock.
- `--radius-lg: 8px` for popovers, dialogs, menus and the sidebar overlay.
- `--field-radius` is the input radius. Tailwind's `rounded-xl` and above all resolve to 8px.

## Color

Semantic variables, light and dark under `:root` and `:root.dark`. Dark text runs a wide ladder, foreground L 0.95, secondary 0.68, tertiary 0.56 (council round 25), with `--border` at white 11%, so tone as well as weight carries hierarchy (council round 9):

- `--background`, `--foreground`, `--card`, `--popover`, `--secondary`, `--muted`, `--muted-foreground`, `--accent`, `--border`, `--input`, `--ring`
- `--primary`: the one accent, the logo's indigo. Primary buttons, focus rings, links, selected options and the returned pull request badge. Not the active nav row.
- `--primary-fill`: the accent behind white text, on filled buttons, badges and checked checkboxes. It equals `--primary` in light; in dark it is a deeper indigo, because the bright dark accent would leave white labels under 4.5:1.
- `--success`: the running indicator, the running Day row's 2px edge, the dock's remaining-estimate bar and an active agent in the agent indicator, and the Added change symbol on the Commit page, and an added line's mark in a Deck diff, and a met requirement's or passed check's tick in Deck's dock and Status view, and the dot on Deck's Review launcher while a review works, and Deck's list row status icons for approved, checks passed and can merge, with an approving reviewer's corner mark, and a task chat's dot in the agent panel's Recent while its run works. Nothing else.
- `--warning`: amber, with an icon, for days under target, over capacity, unmapped source states whose count rose since the last visit, an agent question and a description timelog's missing project or task, the Updated change symbol, a pending requirement's or check's ring in Deck's dock and Status view, the warning icon on Deck's Review launcher while a review needs the user, and the Urgent priority square, whose "!" is in the page color so it holds in both themes.
- `--source-link`: deep blue, for a synced item's number in its source section, the link that opens the item in its source tool. Lighter in dark to keep 4.5:1 on the side cards.
- `--destructive`: destructive actions and failures only, including a failed agent session (a red ring in the agent indicator) and an agent error (a solid red dot), and the Deleted change symbol, and a removed line's mark in a Deck diff, and a failed requirement's or check's cross in Deck's dock and Status view, and Deck's list row status icons for changes requested, conflicts and checks failed, with the corner mark of a reviewer who requested changes or rejected.
- `--field-border`: an input's border at rest; in dark, white at 18%, so fields read as editable (council round 9).
- `--border-row`: the hairline between rows of a list (Time entries, Backlog rows, Commit changes, project tasks and entries). In light it is `--border` at 70%, in dark white at 6.5% against the border's 9%, so a long list does not read as ruled. Group headers, table headers and fields keep `--border`.
- `--scrollbar-thumb`: the scrollbar thumb, on native scrollers and `ScrollArea`. The track is transparent. The sidebar backlog list shows the thumb only on hover or when focus is inside it.
- Workflow states and projects carry their own colors.
- `--chart-1` to `--chart-5` (`bg-chart-1` …): a neutral ramp from light to dark, the same in both themes. The Diagnostics waterfall colors its bars by runtime with them, in order: renderer, local API, plugin worker, broker, main process. A failed span's bar is `--destructive` instead, and each row names its runtime, so the ramp is never read alone.
- The Diagnostics Overview's problems chart colors outcomes, not a ramp: Error `--destructive`, Timed out `--destructive` at 50%, Refused `--warning`, Cancelled `--warning` at 50%, as the Events tab's outcome dot reads failures red and refusals amber. Its legend names each series, so a shade is never read alone.

App-level aliases: `--surface-lowest`, `--surface-tint` (the item page's side cards and the project page's properties card: one small step off the page toward the sidebar, under a hairline border; the sidebar's color in dark, where the page is L 0.15, the sidebar and side cards L 0.175, popovers L 0.2 and `--card` L 0.21, clear steps as in Linear and T3 Code, one step deeper since forms council round 1 so the black reads as black), `--surface-low` (the sidebar), `--surface`, `--surface-high`, `--surface-highest`, `--text`, `--text-secondary` (anything a user reads to tell records apart: notes, IDs, parent references, old values), `--text-tertiary` (separators, empty values, counts, the faint third line of a sidebar backlog row, and a source item: a parent or subitem outside the backlog, muted so it reads as someone else's, ADR 0037), `--hover-bg`, `--highlight-bg`, `--field-bg`, `--field-border`, `--success-bg`, `--warning-bg`, `--danger-muted`, `--indigo-muted`.

The comment header's reaction and actions buttons use `foreground/10` for hover and `foreground/20` while pressed or while their menu is open. These tints apply in both themes.

The chrome is solid: `--nav-bg` and `--app-sidebar-bg` are opaque, with no blur. Dialog overlays are plain black at 40% (60% in dark). The settings window's backdrop is the one blur: `--overlay-scrim` (black at 35%, 55% in dark) over `backdrop-filter: blur(var(--overlay-blur))`, 10px, which `prefers-reduced-transparency` turns off.

## Shadows

`--shadow-popup` for popovers, menus, dialogs and the floating dock. `--shadow-drag` for drag previews. Nothing inside a scrolling list carries a shadow. `--shadow-sm`, `--shadow-md`, `--shadow-lg` and `--shadow-card` exist for older surfaces and are being retired.

## Motion

- `--duration: 120ms`, `--ease: cubic-bezier(0.4, 0, 0.2, 1)`.
- Overlays open and close with opacity and transform. Rows, hover states, nav items and chips change instantly.

## Layout

- `--app-sidebar-width` (272px comfortable, 200px compact, user-resizable), `--app-workspace-max-width: 1440px`.
- `--page-gutter: 24px` (12px in the narrow view): one left edge per page. The top bar's title or breadcrumb, list rows (Day, Week grid, Backlog), detail pages, Commit and Settings content all start this far from the content's edge (council round 7).
- `--side-panel-width` (340px default, 360px for Deck and 380px for the agent panel, user-resizable from 300px to 720px and at most half the page, saved per page). `SidePanel` sets it on its parent element.
- `--agent-indicator-clearance` and `--agent-panel-clearance`: how far the toast viewport rises above the agent indicator, and how far it moves left of the docked agent panel, so a toast never covers the indicator or the panel's composer. The indicator and the panel set them on the root while they show.
- The top bar is 48px. Sidebar backlog rows are 56px in Comfortable and 26px in Compact. Other sidebar rows are 28px. Day-view rows are 40px (52px and two lines in the narrow view). Backlog rows are 36px (52px and two lines in the narrow view). Deck's list rows are 48px with two lines (`.deck-list-row` in `styles/deck.css`), a named exception to the 28px to 40px rows in `ui-rules.md`.

## Week Grid

- `--weekly-grid-day-width: 84px`, `--weekly-grid-total-width: 72px`, and `--weekly-grid-task-min-width: 160px` set the 820px minimum table width. The project/task column takes any remaining width.
- `--weekly-grid-heading-line-height: 1.2` keeps the date and logged total on two compact lines.
