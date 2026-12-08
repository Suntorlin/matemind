# Matemind Web · Spaces integration notes

Matemind web follows the **Spaces design system v1.2.2**. Spaces is the only source for look and behaviour: colour, type, spacing, radius, layers, motion, copy and accessibility. This file says how Matemind maps onto Spaces, and keeps the Matemind-only parts Spaces does not cover yet: the component list (section 3), the text-fit rules (section 3b) and the shared report pages (section 3c).

Where this file and Spaces disagree, Spaces wins. Change Spaces first, then this file.
Live preview of every primitive (light/dark): `bun run dev` then open `/design.html` (`?theme=dark`).

Telegraph style: rules first, reasons after.

## 1. Principles (from Spaces 0 / 12)

1. **One primary per screen.** Exactly one filled (ink) button or capsule; everything else secondary (fill), ghost or a neutral row. A voice / dictation button is secondary while a draft is empty; it fills only while it runs.
2. **Colour is never the only cue.** Status colour always comes with its shape: positive = circle check, caution = triangle, critical = octagon, info = circle i (`StatusText`, `StatusIcon`, status `Badge` variants add it for you).
3. **No coloured buttons.** Buttons are ink or neutral. Destructive = red text on the fill (`variant="destructive"`). Colour lives in content (orbs, avatars, report art), never in chrome.
4. **44px hit areas, pitch >= 44.** A glyph or chip may look smaller; pad it with `::after` (`Chip`, `IconButton size="xs"`, `HIT_AREA_CLASS`). Wrapped chip rows keep 12px between lines.
5. **Inputs are 16px.** Smaller makes iOS Safari zoom the page on focus.
6. **Only the tokens and scales below.** No raw `#hex`, no `bg-red-500`, no `rounded-lg`, no `text-[13px]`, no `font-bold` look above 500.
7. **Let the layout speak.** Titles and key-values only: no description line under a title, no eyebrow, no group title that repeats its only row, sentence case (no `uppercase`). A low-frequency explanation goes behind an `InfoTip`. An empty state is a title and one action.
8. **Light, dark and system settings.** Every screen is checked in light and dark. `prefers-contrast: more`, `prefers-reduced-motion` and `prefers-reduced-transparency` are answered in `index.css`.
9. **Behaviour-preserving refactors.** Restyling never changes logic, i18n keys or APIs.
10. **No visible scrollbars.** Every pane still scrolls; a global rule in `web/src/index.css` hides the bars (`scrollbar-width: none` plus `::-webkit-scrollbar { display: none }`). Never re-enable one for a single pane.

## 2. Tokens

Single source in the app: `web/src/index.css` (`:root` = light, `[data-theme="dark"]` = dark). The `--social-*` names stay; their values are Spaces tier-2 (sys) values. Components read `var(--social-*)`; no per-component colour constants.

### 2.1 Colour (`--social-*` = Spaces sys)

| Token | Spaces | Light | Dark | Use |
|---|---|---|---|---|
| `--social-canvas` | `--bg-canvas` | `#f2f2f4` | `#0c0c0e` | Grouped canvas: page ground, list column, nav rail, settings |
| `--social-reading` | `--bg-reading` | `#ffffff` | `#1c1c1f` | Reading canvas: chat threads (sessions, groups) and their pane header (`.social-reading`) |
| `--social-surface` | `--bg-surface` | `#ffffff` | `#1c1c1f` | Cards, list groups, bubbles, sheets, menus, inputs |
| `--social-muted` | `--bg-fill` | ink 7% | white 6% | Pill inputs, segmented track, secondary buttons (translucent: reads on canvas and card) |
| `--social-hover` | - | ink 4% | white 5% | Row hover / press |
| `--social-selected` | - | `#ffffff` | white 6% | The open row in a list on the canvas (a white card; fill on canvas drops secondary text below 4.5:1) |
| `--social-border`, `--social-divider` | `--border-hairline` | ink 10% | white 9% | Hairlines |
| `--social-control-border` | `--border-control` | `#8a8a91` | `#7c7c84` | Text-field edge (3:1) |
| `--social-fg` | `--fg-primary` | `#111114` | `#f2f2f5` | Text, icons |
| `--social-fg-muted`, `--social-fg-subtle` | `--fg-secondary` | `#68686f` | `#a6a6ae` | Meta, times, values, placeholders, leading icons (4.95:1 on canvas) |
| `--social-primary` / `-fg` | `--action-primary-*` | `#111114` / `#fff` | `#f2f2f5` / `#111114` | The one primary |
| `--social-success` | `--status-positive` | `#127a47` | `#3ecf86` | Done (with circle check) |
| `--social-warning` | `--status-caution` | `#b4400f` | `#ff9a5c` | Waiting, needs approval (with triangle) |
| `--social-critical`, `--social-danger` | `--status-critical` | `#c42b3f` | `#ff6b7d` | Error, delete (with octagon) |
| `--social-info` | `--status-info` | `#1565c0` | `#6aa8ff` | Info (with circle i) |
| `--social-badge` | - | `#c42b3f` | `#c42b3f` | Count / live fill under white 11px text (5.6:1) |
| `--social-bar-bg` | `--glass-bar-bg` | canvas 90% | canvas 90% | Header / tab bar over moving content (reading 90% inside `.social-reading`) |
| `--shadow-card` | `--shadow-2` | soft | 0.5px edge + drop | Cards |

Spaces tertiary grey (`#8a8a91`) is not used for text under 24px. Status tints for `Badge`: `--app-badge-{info,success,warning,error}-{bg,text}` (text >= 4.5:1 on its tint). Domain tokens stay under `--app-*`: `--app-code-bg`, `--app-diff-*`, `--app-git-*` (git status, Spaces status hues), `--cli-*`, `--app-font-scale`.

Increased contrast (`prefers-contrast: more`): secondary `#4a4a51` / `#c2c2ca`, hairlines `#c4c4cc` / `#4a4a52`, cards get a 1px edge, bars 96%.

### 2.2 Shadows, scrims, illustration colours

Two canvases (Spaces 7, v1.2.2): lists, settings and boards sit on the **grouped canvas** (grey); a chat is read top to bottom, so it sits on the **reading canvas** (`.social-reading`: white, dark `#1c1c1f`). Both can share a screen: list column grey, chat white, a hairline between.

On the reading canvas the desktop composer floats: no band behind it (`FLOATING_COMPOSER_CLASS`), the box is `.social-composer-glass` (surface 88% + blur 28 / saturate 180%, 0.5px inner hairline, `0 8px 24px` shadow; solid under `prefers-reduced-transparency`). It publishes its height as `--composer-h`; a scroll area under it pads by it (`composerPadding()`), fades over the box's top 32px (`.social-composer-edge`) and lifts its jump-to-latest button above it (`aboveComposer()`). Frames inside the thread (report, reply) are transparent.

Layers on the grouped canvas follow Spaces 7: **canvas grey + white card + shadow-2**. Cards, list groups and their bubbles carry `--shadow-card`; nothing on the canvas has a border to say "card". Never put a fill (`--social-muted`) box straight on the canvas when it holds secondary text: use a white card. Floating things use `--shadow-float` (menus, popovers, toasts, dialogs), `--shadow-sheet` / `--shadow-panel`. Dim layers: `--scrim-soft` / `--scrim` / `--scrim-strong`.

Illustration palettes are tokens too: `--orb-<family>-<slot>` (avatar orbs), `--ring-live` / `--ring-pending` (story rings), `--filetype-<ext>`, the gallery `--riso-*` inks. Allowed raw colours: xterm fallbacks in `Terminal/TerminalView.tsx` and the rainbow keyframes of `LazyRainbowText`.

### 2.3 Radius (only these)

| Class | px | Spaces role | Use |
|---|---|---|---|
| `rounded-full` | pill | `--radius-full` | Buttons, chips, badges, search bars, avatars, switches |
| `rounded-3xl` | 24 | `--radius-card` | Cards, list groups (`Card`, `ListGroup`) |
| `rounded-2xl` | 16 | `--radius-tile` | Tiles, alerts, dialogs, menus, composer |
| `rounded-xl` | 12 | `--radius-control` | Text fields, rows inside a card, segments |
| `rounded-md` | 8 | `--radius-chip` | Tiny tags, inline code |

Exceptions: the single-line mobile composer input (`rounded-[22px]`), chat-bubble tail corners. A press / hover highlight sits inside a rounded shape (`mx-2 w-[calc(100%-1rem)] rounded-2xl` for a standalone row).

### 2.4 Type

Named sizes only (`web/tailwind.config.ts`, also taught to `cn()` in `lib/utils.ts`). rem, so they follow the font-size setting; every line height is a fixed multiple of 4 px at 100%. Don't add `leading-snug` / `leading-relaxed` ratios: use the size's line height, or `leading-5` / `leading-6` for a multi-line paragraph.

| Class | size / line | Spaces role | Use |
|---|---|---|---|
| `text-micro` | 11 / 12 | micro | Count badges (smallest text) |
| `text-caption` | 12 / 16 | caption | Captions, page summary line |
| `text-footnote` | 13 / 16 | footnote | Section labels, key-values, chips, meta |
| `text-body` | 15 / 20 | body-sm | Rows, buttons, body (dense desktop lists) |
| `text-headline` | 16 / 24 | callout | Inputs, card titles |
| `text-appbar` | 17 / 24 | headline | The title in every pane / app bar header (`PaneTitle`), 500 |
| `text-title` | 20 / 24 | title-3 | Page titles |
| `text-display` | 34 / 40 | display | Showcase hero only |

Weights: **400** for titles and text, **500** for names and actions; nothing above 500. `font-semibold` / `font-bold` are kept as class names and render 500 (`fontWeight` in the Tailwind config); `b`, `strong`, `th` are 500 in `index.css`. Page titles are 400 (`PAGE_TITLE_CLASS`).

Body 15 instead of Spaces 17 is a desktop-density choice for the three-column lists (proposed to Spaces as K2); both sizes are on the Spaces scale.

### 2.5 Spacing, size, motion

- Spacing: 0, 4, 8, 12, 16, 20, 24, 28, 32, 40, 48, 64 only (`p-1`...`p-16`); no `*-0.5`, `*-1.5`, `*-2.5`, `*-3.5`, no `p-[10px]`.
- Nesting: 4 inside one item, 8 within a group, 12 between parts of a row, 16 card padding, 24 between blocks, 32 between sections.
- Keyline K1 = 20: page titles, section labels and card edges all start 20px from the screen or column edge (`px-5`).
- Heights: touch 44; button 44 (sm 36, lg 48); chip 32 (hit 44); badge 24; count badge 20; row >= 48.
- Motion: `--motion-fast` 150ms, `--motion-base` 200ms, `--motion-ease`. Press feedback `active:scale-[.98]`. Sheets 280ms, side panel 260ms, menus 180ms. Under `prefers-reduced-motion` loops stop and moves are near-instant.
- **Paged views (one question per page) use Swiper**: the strip follows the finger 1:1, flips past 30% or on a flick, glides 280ms `cubic-bezier(.2,.8,.2,1)`. Trackpad swipes and swipes forwarded by a report frame drive the same strip (`matemind-report-wheel` / `matemind-report-touch`) through `pagerDrag.ts`. Never cancel `touchstart` on a pager.

### 2.6 Desktop page layout

Every top-level page is the same three columns (nav rail + list + content; proposed to Spaces 5.3 as K3). Do not give one page its own header or gutter.

| Column | Width | Header | Content |
|---|---|---|---|
| Nav rail | fixed 72 | - | icons |
| List column | `useSessionSidebarWidth` (380 / 400 at xl), resizable; memory 44% (400-600) | `MobilePageHeader`: 56 phone / 72 desktop, title `text-title` 400 + summary `text-caption` | 20px gutter: search, filter chips, captions. Rows are `FeedRow` with a 44px avatar. |
| Content pane | rest | `DesktopPaneHeader` (or `SubPageHeader`): 72px, 36px avatar, title + status | `max-w-content` centred; nothing picked = `EmptyState variant="page"`: orb, title, at most one action |

Rules: both headers are 72px; one left edge per column (K1 = 20); filter chips are one row that scrolls sideways; type ladder in a list column is page title 20 → row title 15 → meta 13 → section label 13.

Exception: the report gallery (`/gallery`, `routes/gallery/`) is an art wall (risograph prints, serif titles, monospace catalogue lines in caps). Its inks are the artwork; the wall and stages are the theme's canvas and fill.

## 3. Components

All in `web/src/components/ui/` unless noted. Business pages compose these; do not hand-write `<button className="rounded-... border ...">`.

| Component | File | Use / key props |
|---|---|---|
| `Button` | `button.tsx` | `variant`: default (primary, ink) / secondary (fill) / outline / ghost / destructive (red text on fill); `size`: default 44 / sm 36 / lg 48 / xs 28 (keeps a 44px hit area); pill. `buttonVariants()` for link-as-button. |
| `IconButton` | `IconButton.tsx` | Icon-only, `label` **required** (aria + tooltip); `variant` ghost / muted / filled; `size` default 44 / sm 36 / xs 28 (code blocks, attachments, card headers; keeps a 44px hit area). Never shrink it with `h-6`/`h-7`. |
| `TextField` | `TextField.tsx` | 44px, 16px. `variant` field (bordered, 12px) / pill (borderless address / search bar); `leading`, `trailing`, `invalid`. Textareas: use `DIALOG_INPUT_CLASS` (`RenameSessionDialog.tsx`). |
| `AutoTextarea` | `AutoTextarea.tsx` | Multi-line field that grows with its text (`minRows`, `maxRows`), dialog-field look. Enter is a new line; submit with a button or `onSubmitKey` (Cmd/Ctrl+Enter). New-task text and edits on a task card. |
| `FormField`, `FieldHint`, `SelectInput`, `ChoiceChips`, `SegmentedControl` | `FormControls.tsx` | Caption + control + hint; native select skin; single-choice pills (a `flex-nowrap overflow-x-auto` row fades at its cut end); segmented control: fill track radius 12, 2px inset, picked segment radius 10, 32px, no shadow, never framed as a card (`scrollable` for many options, e.g. agents). |
| `ViewTabs` | `ViewTabs.tsx` | Switch between views of the same level (Spaces `.s-tabs`): white 32px pills with shadow-1 and a dot that fills when picked; one row that scrolls sideways. Employee detail sections. |
| `ScrollRow`, `useScrollEdge` | `ScrollRow.tsx` | A row that scrolls sideways: the end with more content fades over 32px (`.social-scroll-x[data-edge]`). Tags, filters, composer setting chips. |
| `Chip` | `Chip.tsx` | 32px pill sized by its label (never squeezed), 44px hit area, `selected` = filled. Filters, choices, shortcuts. `size="sm"` (24px, `text-caption`, 44px hit area) for a chip inside a line of text. `tagChipClass()` (`tagChip.ts`) = same look for session tags. |
| `Badge` | `badge.tsx` | **State** pill (no border): default / solid / info / success / warning / destructive; status variants show their shape icon; `dot`, `live`. Never for actions. |
| `StatusText`, `StatusIcon` | `StatusText.tsx` | A status word in a line: shape icon + text in the status colour (`tone` positive / caution / critical / info). Use instead of colouring text. |
| `CountBadge`, `DotBadge` | `badge.tsx` | **Unread** count: critical fill, white `text-micro`, 20px. Position with `absolute -right-1 -top-1` on a `relative` parent. |
| `FitText` | `FitText.tsx` | Text that may not fit. `kind`: `value` (wraps, never cut: email, path, model in a key-value row), `title` (up to `lines`, default 2), `label` (narrow caption: `candidates` long -> short, shows the longest that fits), `id` (one line, cut in the middle: `~/dev/…/app`), `preview` (clamped; the full text is one tap away). Full text is the hover title when cut (`title` to say more, e.g. a full path). `ListRow` titles and `SheetRow` values already use it. `FitLine` (same file): a heading or caption that may be any node, in 1-2 lines; a string fits as a label with `candidates`. |
| `ListGroup`, `ListRow` | `ListRow.tsx` | Grouped list: white card (radius 24, shadow-2) on the canvas, section label on K1, hairlines, >= 52px rows; `icon`, `title`, `subtitle`, `trailing`, `onClick` (adds chevron), `wrap`, `disabled`, `destructive`, `current` (the row a side pane shows). Settings rows.; `className` for a row outside a group. |
| `FeedRow` | `FeedRow.tsx` | Avatar + title (two lines) + one preview line: the session, group, loop and scheduled-task lists. `aside` (time, badges right of the title), `status` (start of the second line), `subtitle` (string), `end` (progress). Takes button props (`onClick`, long-press handlers, `aria-current`). |
| `CheckRow` | `CheckRow.tsx` | A row the user ticks on or off: 44px checkbox, text, optional `subtitle` and `tag` (a source `Badge`), and with `onEdit` a pencil `IconButton` on the right. Unticked stays visible, struck through. Acceptance criteria on a task card. |
| `Switch`, `SwitchTrack` | `Switch.tsx` | Monochrome toggle. |
| `SettingChip`, `ToggleChip` | `SettingChip.tsx` | Composer-toolbar setting that opens a sheet (phone) or menu (desktop). |
| `SwitchChip` | `SettingChip.tsx` | Two-state setting shown as its value; one tap flips it (send mode: direct / queue). |
| `Dialog*`, `ConfirmDialog` | `dialog.tsx`, `ConfirmDialog.tsx` | Radix dialog; bottom sheet on phones (`.app-dialog-content`). |
| `Toast` | `Toast.tsx` | Transient message. |
| `Card*` | `card.tsx` | The only card (Spaces `.s-card`): `rounded-3xl`, `bg-[var(--social-surface)]`, `shadow-[var(--shadow-card)]`, no border. Grouped settings lists use `ListGroup`; chat bubbles use `.social-bubble-self` / `.social-bubble-other` (`index.css`). |
| `EmptyState` | `EmptyState.tsx` | Every empty list or pane. `variant` `inline` (default: one muted `text-footnote` line inside a list) or `page` (centred: `illustration`, `title`, one primary `action` or custom `children`; no explanation `subtitle`). Don't hand-write "No … yet" text. |
| `Spinner` | `components/Spinner.tsx` | The only loading indicator. `size` xs 12 / sm 16 / md 20 / lg 24; `label={null}` when decorative. Don't hand-write `animate-spin rounded-full border`. |
| Icons | `components/mobile/icons.tsx` | The only icon set. Same action = same icon everywhere (archive = `ArchiveBoxIcon`, close = `CloseIcon`, check = `CheckIcon`). Collapsible groups and trees use `DisclosureIcon`. Add a missing icon here, never a local `function XIcon()` in a component. |
| `BottomSheet`, `SheetSection/Row/Option/SwitchRow`, `ContextMenu` | `components/mobile/` | Phone sheets and long-press / right-click menus (>= 44px rows, scroll when tall). `SheetOption multiple` = checkbox row. `CONTEXT_MENU_SURFACE` + `ContextMenuItem` is the one popover/menu look, also for autocomplete and the language switcher (`active` = keyboard highlight, `wrapDescription` = two-line hint). |
| `ActionTile` | `components/mobile/ActionTile.tsx` | Icon-over-label tile for quick actions (session info card, composer "+" panel); `badge` for a count. |
| `OptionRow` | `components/ToolCard/OptionRow.tsx` | Answer option in question / user-input prompts; `mode` single / multi. |
| `InputHistory` | `ui/InputHistory.tsx` | Chevron on a text input that opens its history (recent paths, preview URLs) as a dropdown. Built on `CONTEXT_MENU_SURFACE` + `ContextMenuItem` (`components/mobile/ContextMenu.tsx`), the same surface and rows as menus. Never a row of chips. |
| `.social-float-card`, `BottomSheet popoverAnchor` | `index.css`, `components/mobile/BottomSheet.tsx` | Opaque floating card anchored under a button (desktop session info). Phones keep the sheet. No frosted glass: content behind it hurts reading. |
| `SessionDockLayout`, `useSessionDock` | `components/`, `hooks/` | Desktop: terminal / preview docked left or right of the chat, resizable, open on the right by default. |
| `SubPageHeader`, `SubPageHeaderButton`, `MobileTabBar`, `SessionAvatar`, `MobileSearchField` | `components/mobile/` | Page chrome. Full-screen detail pages on phones (tool card, turn details) use `SubPageHeader` too; never draw a custom back row. Chat, group and loop pages on phones use it with `avatar`, `onTitleClick` (opens the info) and `titleCandidates` (one-line title). Paths as subtitle: `subtitleKind="id"`. `PaneTitle` (same folder) is the avatar + title + subtitle part shared with `DesktopPaneHeader`. |
| Settings helpers | `components/settings/SettingsParts.tsx` | `SettingsGroup` (title only, no description line), `SettingsBlock`, `SettingsPanel` (its `description` shows as an `InfoTip`), `SettingsSelectRow`, ... built on `ListGroup` / `ListRow`. |
| Report kit | `components/report/` | The lead's live report: `ReportSummary` + `StatTiles` (conclusion first), `DecisionCard` / `DecisionPeek` / `DecisionConfirmation` (options with upside / cost, one primary answer), `ProgressList` (ring orb + one-line status per goal), `Checklist` (acceptance checks, live rows open detail), `RiskNotice`, `SectionCaption`, `LeadComposer` (latest message + pill input), `VerdictBar` (approve / needs changes), `ProgressOrb`, `CheckRing`, `AgentTimeline` (one row per agent on a shared time axis ending at now; summary / steps views; the waiting stretch opens the decision), `CompareTable` (recommended column, one option at a time on a phone), `BarChart` (title states the conclusion, one highlighted bar), `EvidenceList` (folded rows: screenshot, command output, quoted link). Less text: `ReportDetailProvider` + `DetailSwitch` + `DetailText` / `AtDetail` (one line / key points / everything, one switch for the whole report), `SinceVisit` + `ReportBlock` (what changed since the last look; unchanged blocks fold to a line), `PinnedShot` (numbered pins on a screenshot instead of describing it), `StoryCards` (the report as a few cards on a phone). Presentational: business passes data; fixed labels via `report.*` i18n keys. |
| `HIT_AREA_CLASS`, `TEXT_HIT_AREA_CLASS` | `components/AssistantChat/hitArea.ts` | Pad a small visual to a 44px hit area. For a 28px button use `size="xs"` instead. |

Showcase: `web/design.html` + `web/src/design/DesignShowcase.tsx`. Add every new primitive there (light + dark) in the same change.

## 3b. Text that does not fit

Cutting the end off is the last resort. Decide by what the text is:

| Kind | Example | Do |
|---|---|---|
| `value` | account email, machine, model, directory | wrap; never cut |
| `title` | session title in a list | two lines (measured: 7 of 9 cut titles at 390px fit in two) |
| `label` | caption under a pinned avatar (56px) | pass shorter forms: `getSessionLabelCandidates(session)` (title, title without its leading tag, the agent's `short_title`; never the project folder, it names every session of a project the same) |
| `id` | path, email, id on one line | cut the middle so both ends stay |
| `preview` | last message under a title | cut; opening it shows all |

A native `<select>` cuts its label: `SelectInput` already shows the chosen option as wrapping text with the select invisible over it; a select outside a form does the same (`SessionHeader` account row).
`truncate` / `line-clamp-*` (or a `truncate()` helper) anywhere but `FitText.tsx` fail `src/lib/textFit.guard.test.ts`. There are none left; keep it that way.

## 3c. Shared report pages

A public report (`/share/r/<token>`) is plain HTML from the hub, not the React app. One look for all of them lives in `hub/src/web/routes/reportTheme.ts`, on the same Spaces values as the app (reading canvas `#fff` / `#1c1c1f`, weights <= 500, fixed line heights, 4px grid): the document straight on the reading canvas, no card, a table of contents once there are three `## ` parts, light and dark.

- Layout blocks live in `hub/src/web/routes/reportBlocks.ts` (stats, bars, timeline, split, cards, details, decide), plus `> [!NOTE]`-style callouts, auto galleries (images on adjacent lines) and table enhancements. The guide page `/share/r/_kit/guide` shows each one and is the visual test; `/share/r/_kit/guide.md` is what agents read. `report_create` returns layout hints when a report breaks the rules.
- Markdown reports get the look on their own. A fenced block with the language `decide` (question, `- ` options, `(推荐)` on the suggested one) becomes a decision the reader picks.
- Every block takes a note. "发回会话" sends all notes and picks to the session that made the report (`POST /api/report-shares/:token/notes`, behind the login; a stopped session is resumed first). It shows only when this browser holds the Matemind web login; everyone else gets "复制给 Claude".
- `?embed=1` shows the same page inside the app: transparent (`html.embed` and `body`), no contents or note bar, no bottom padding; it posts the document's own height (`matemind-report-height`, the `.doc` bottom; `scrollHeight` never shrinks below the frame) and a quoted block (`matemind-report-quote`) to the parent; `?theme=dark|light` follows the app. The "一问一页" chat view (`AssistantChat/TurnPages.tsx`) uses it, so a report looks the same inside and outside the app.
- A full HTML page (`html_path`) links `/share/r/_kit/report.css` and `/share/r/_kit/report.js` and puts its content in `<div class="layout"><main class="doc">`. It does not bring its own fonts, colors or layout. The report tools warn the agent when a page skips the kit.

## 4. Do / don't

| Do | Don't |
|---|---|
| `<Button>` / `<IconButton label=...>` | `<button className="rounded-lg border px-3 py-1 ...">` |
| `text-[var(--social-fg-muted)]` | `text-gray-500`, `#71717a`, tertiary grey under 24px |
| `<StatusText tone="caution">`, status `Badge` | coloured text or a coloured dot alone |
| `rounded-3xl` card with `shadow-[var(--shadow-card)]` | bordered white box on white |
| `font-semibold` (renders 500) for names and actions; titles `font-normal` | `font-bold` looks, weights above 500 |
| `gap-2`, `py-3`, `leading-6` | `gap-1.5`, `py-2.5`, `leading-relaxed` |
| Sentence case section labels in `text-footnote` | `uppercase tracking-wide` captions |
| One filled button per view | Two competing primary buttons, coloured buttons |
| Title + one action in an empty state | An explanation sentence under the title |

## 5. Checklist for a UI change

1. Tokens and primitives only (grep your diff for `#`, `-gray-`, `-red-`, `rounded-lg`, `text-[`...`px]`, `.5` spacing, `leading-snug|relaxed|tight`, `uppercase`).
2. No scrollbar re-enabled.
3. Phone (390) and desktop (1280), light and dark, screenshotted and looked at.
4. Spaces review kit: `contrast.cjs` (0 texts under 4.5:1) and `audit-layout.cjs` (0 weights above 500, values on the 4 grid).
5. Touch targets >= 44px, pitch >= 44; inputs 16px.
6. New primitive? Added to the showcase and to section 3 here.
7. `bun typecheck` and `bun run test` pass.

## 6. Where things live

- Tokens / theme: `web/src/index.css` (`:root`, `[data-theme="dark"]`, `html.social-app` font). Theme switching: `web/src/hooks/useTheme.ts` (`data-theme` on `<html>`).
- Primitives: `web/src/components/ui/`, phone chrome `web/src/components/mobile/`.
- Showcase: `web/design.html`.
- CLI (terminal) visual language is separate: `docs/cli-design-language.md`.
