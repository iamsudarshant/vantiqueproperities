# Vantique Properties — Design System (MASTER)

This file is the source of truth for all UI work. Page files in `pages/` may override specific rules.
(The folder keeps its old name, `mmr-property-map`, so existing links keep working.)

## Brand
- **Name:** Vantique Properties (rebrand 2026-11-18; formerly "MMR Property Map"). Use the full name in titles, metadata,
  e-mails and copy; never the old name.
- **Logo files** (`apps/web/public/brand/`):
  - `vantique-logo-dark.png` (843×240): gold mark with ink-navy lettering, for light surfaces. **The header logo.**
  - `vantique-logo-light.png` (843×240): white lettering, for navy/dark surfaces only.
  - `vantique-mark.png` (228×256): the mark alone (small spaces, social avatars).
  - `vantique-logo-full.png` (3000×1163): Open Graph / large artwork.
  - Favicon: `src/app/icon.png` and `src/app/apple-icon.png` (there is no `favicon.ico`).
- **Header wordmark:** `next/image` of the dark logo, 40 px high on desktop (`md:h-10`) and 32 px on mobile (`h-8`), width
  auto, `priority`, inside the home link. The image's `alt="Vantique Properties"` is the link's whole accessible name: no
  tagline or extra text in the link (an earlier tagline caused a label-content-name-mismatch).
- Never recolour, stretch or put the dark logo on navy (use the light file), and keep clear space of at least the mark's
  width / 4 around it.
- `<title>`: default "Vantique Properties — RERA-registered projects in the MMR", template "%s · Vantique Properties".

**Direction: "Warm editorial"** (owner decision, 2026-11-18; see `docs/DUE_DILIGENCE_SPEC.md` §5).
- The look is a premium property brochure: ivory and stone surfaces, ink-navy text, one muted brass accent, and a display serif for headings.
- It must stay calm and highly readable, because most screens are data-heavy (legal tables, admin queues).

**Rejected:**
- Glassmorphism: it hurts legibility over a busy map.
- All-caps display fonts (Cinzel and similar).
- Gold gradients and decorative flourishes: brass is used as hairlines and small rules, never as large fills.

## Principles
1. **Data honesty is visible design.** Every fact shows its confidence (verified / indicative / estimated / unavailable). Missing data says "Unavailable" or "Location pending". It is never blank and never a fake value.
2. **Map-first, list-close.**
   - Desktop: filters | map | results.
   - Mobile: full-screen map, a search box at the top, a filter sheet and a results sheet.
3. **Calm and editorial.**
   - Warm neutral surfaces and navy ink, with one accent (brass).
   - The serif is for headings only; data stays in Inter.
   - Colour is never the only signal.
4. **Accessible by default.**
   - WCAG 2.2 AA; text contrast ≥ 4.5:1 on **every** surface (`--surface`, `--surface-2` and `--surface-3`).
   - Visible focus (brass ring) and keyboard reachable.
   - Touch targets ≥ 44 px on coarse pointers.
   - Respect `prefers-reduced-motion`.

## Colour tokens
CSS variables live in `apps/web/src/app/globals.css` and are exposed through `@theme inline`; the Tailwind name is the token without `--` (for example `bg-surface`, `text-ink-3`, `ring-accent/20`). **Components never use raw hex, `bg-white`, `text-white` or arbitrary `[#hex]` classes.**

Contrast is measured against surface / surface-2 / surface-3.

| Token | Value | Contrast | Use |
|---|---|---|---|
| `--surface` | #FFFDF9 | — | cards, panels, inputs, popovers |
| `--surface-2` | #F6F2EA | — | page background, table heads, subtle fills |
| `--surface-3` | #EDE7DC | — | hover fills, skeletons, neutral chips |
| `--line` / `--line-strong` | #E6DFD2 / #CFC5B3 | — | hairlines / control borders, dashed empties |
| `--ink` | #1B2333 | 15.5 / 14.1 / 12.8 | primary text, headings |
| `--ink-2` | #4A5263 | 7.7 / 7.0 / 6.4 | secondary text |
| `--ink-3` | #5E6573 | 5.8 / 5.3 / 4.8 | captions. **Never lighter** |
| `--navy` / `--navy-2` | #1B2333 / #2A3448 | — | primary buttons, selected segments (hover = navy-2) |
| `--on-accent` | #FFFDF9 | 15.5 on navy, 5.8 on accent | text and icons on navy, accent and solid status fills |
| `--accent` | #7E6028 (brass) | 5.8 / 5.2 / 4.8 | links, focus ring, active nav rule, heading rules |
| `--accent-strong` | #6B5020 | 6.3 on accent-soft | link hover, text on `--accent-soft` |
| `--accent-soft` | #F3EBDB | — | selected/active fills, info chips |
| `--verified` / `-soft` | #2E6B3F / #E7F0E6 | 6.3 / 5.7 / 5.5 on soft | verified confidence, success |
| `--indicative` / `-strong` / `-soft` | #A1520F / #7E3F0B / #FBEEDD | 5.5 / 5.0; strong 7.1 on soft | indicative confidence, warnings (`-strong` for text on the soft fill) |
| `--estimated` | #4A5263 | as ink-2 | estimated confidence |
| `--danger` / `-soft` | #A8321F / #F9E6E1 | 6.6 / 6.0 / 5.6 on soft | errors, destructive actions |
| `--info` / `-soft` | #2F5A87 / #E7EEF5 | 7.1 / 6.1 on soft | neutral information, "completed" chips |

### Risk bands (for the risk module)
- A risk badge **always shows its text label**: use `RiskBadge` in `ui.tsx`.
- Every text colour is ≥ 4.8:1 on its own `-soft` fill and ≥ 5.5:1 on `--surface`.

| Band | Text / dot | Soft fill | Tailwind |
|---|---|---|---|
| Low | #2E6B3F | #E6F0E7 | `text-risk-low bg-risk-low-soft` |
| Moderate | #7F6410 | #F6EFD8 | `text-risk-moderate bg-risk-moderate-soft` |
| High | #A44E14 | #FBEADB | `text-risk-high bg-risk-high-soft` |
| Very high | #A3301E | #F8E3DE | `text-risk-very-high bg-risk-very-high-soft` |
| Critical | #7A1F2B | #F3DEE1 | `text-risk-critical bg-risk-critical-soft` |

### Map pins
Pins are not brass on purpose: brass disappears on the sand basemap. Every pin has a white ring, and the legend always pairs each colour with text.

| Status | Colour | Contrast on basemap #E9E3D7 |
|---|---|---|
| ongoing | #12706F (deep teal), soft #E6F0EE | 4.6 |
| extended | #B5651D (burnt orange) | 3.4 |
| completed | #2D5E9E (blue) | 5.1 |
| other | #857F72 (warm grey) | 3.1 |

- MapLibre paint cannot read CSS variables, so `MapView.tsx` mirrors these hex values in `STATUS_COLOR` / `PIN_RING`. **Change both places together.**

### Highlighted pin and neighbours (project page, dossier map, admin pin tool)
- **Highlighted project:** a DOM marker (`.vp-pin`): a navy map-pin shape with a surface-coloured ring and the developer
  badge (approved logo, else initials) in a disc, `role="img"` with the project name. An unsaved admin pin uses
  `data-draft` (navy-2 body, dashed ring). DOM markers survive basemap switches.
- **Neighbours:** the other projects in view, from `/api/projects/map?bbox=…` (loaded per view, zoom ≥ 12), drawn as the
  normal round badges at **42 % opacity**, no clusters; hover raises one to 90 %. Clicking one opens the standard card popup
  (on editor maps its links open in a new tab and the click never moves the edited pin).
- **Approximate locations** (accuracy > 250 m): say "Location approximate (±X m/km)" in `--indicative-strong` next to the
  address (project header, result card, popup). Never imply a building-level position.

### Map views on every map
- The main map keeps the full **Layers** menu. Every smaller map (project, dossier, admin) has a compact **Views** button
  (44 px) that opens a panel over the map: all basemaps incl. Satellite, terrain relief, and street-level link-outs
  (**Street View**, **Mapillary**) at the highlighted/placed pin, opening in a new tab. Escape closes the panel and returns
  focus to the button. 2D/3D sits beside it.
- Say plainly that the free satellite layer is 10 m (2016) unless a licensed provider is set in `NEXT_PUBLIC_SATELLITE_TILES`.

## Radius & elevation
Radius and elevation are defined in `@theme`, so the same names work as CSS variables and as utilities.

| Radius | Value | Use |
|---|---|---|
| `rounded-sm` | 4 px | tags, credits |
| `rounded-md` | 8 px | controls: buttons, inputs, segment items |
| `rounded-lg` | 12 px | cards, panels, tables, popovers |
| `rounded-xl` | 16 px | sheets, dialogs, map card popup |
| `rounded-full` | — | chips, badges, avatars |

| Elevation | Tailwind aliases | Use |
|---|---|---|
| `--shadow-1` | `shadow-xs` | resting cards, controls, inputs |
| `--shadow-2` | `shadow-sm` / `shadow-md` | hover on cards, floating map controls |
| `--shadow-3` | `shadow-lg` / `shadow-xl` | popovers, sheets, dialogs, map popups |

Shadows are warm-tinted (ink at 5–20 %). No other shadow values are allowed.

**Spacing:** a 4/8 px scale (Tailwind 1, 2, 3, 4, 5, 6, 8). Card padding is `p-4`, or `md:p-5`/`md:p-6` for content sections. Gaps between sections are 24–32 px.

**Z-index:**
- map controls: 10
- sticky header: 30
- compare tray / FAB: 40
- sheets / dialogs: 50
- toasts: 60

## Typography
- **Display: Playfair Display** (`next/font`, `display: swap`, weights 500–700, variable `--font-playfair`, utility `font-display`).
  - `h1`–`h3` get the serif automatically from a base-layer rule in `globals.css`.
  - Headings sized `text-xs`, `text-sm` or `text-base`, or `font-mono` headings, fall back to Inter, so eyebrows and table labels stay sans.
  - A utility (`font-sans` / `font-display`) always wins over the base rule.
- **Body, UI and data: Inter** (`font-sans`).
  - Tables (`<table>`) and `.tabular-nums` use `font-variant-numeric: tabular-nums`.
  - Every price, count and date column uses `tabular-nums`.

| Role | Classes |
|---|---|
| Eyebrow / section label | `sectionLabelCls`: `text-xs font-semibold uppercase tracking-[0.08em] text-ink-2` (Inter). A hero eyebrow may use `text-accent` |
| Table header | `text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-2` |
| Caption | `text-xs` (12) |
| Secondary | `text-sm` (14) |
| Body | `text-base` (16) |
| Card title | `font-display text-[17px] font-semibold` |
| Section title | `font-display text-lg`, or `text-xl md:text-[22px]` (`SectionHeading`) |
| Page title | `font-display text-[28px] md:text-[36px]` (content), `text-2xl md:text-[32px]` (admin) |
| Display number | `displayNumberCls`: `font-display text-2xl font-semibold tabular-nums tracking-tight` |

- Weights: 400 for body, 500 for labels, 600 for headings and buttons. 700 is used only for monograms.
- **Form inputs are 16 px on mobile**, which prevents iOS zoom. From `sm` they are `text-sm`.

## Components
Use the primitives in `src/components/ui.tsx` and `components/admin/Page.tsx`.

- **Buttons:** `btn({ variant, size })`.
  - Variants:
    - `primary`: navy with `text-on-accent`. One per view.
    - `accent`: brass, used sparingly.
    - `secondary`: ivory with a `line-strong` border; the border turns brass on hover.
    - `ghost`.
    - `danger`.
  - All variants get `tap` (44 px on touch), a brass focus ring, and `disabled:opacity-50`.
- **Editorial sections:**
  - `SectionHeading`: eyebrow, serif title, a short **brass rule** (`h-0.5 w-8 bg-accent`), description and an aside slot. `as` sets the heading level.
  - `SectionCard`: `cardCls` plus `SectionHeading` plus the body; labelled by its heading.
  - Use these for the project page modules.
  - Admin pages keep `SectionCard` from `admin/Page.tsx`.
- **Cards:** `cardCls` is `rounded-lg border border-line bg-surface shadow-xs`. Hover adds `shadow-sm` and a `line-strong` border. Clickable cards keep a real `<a>` on the title.
- **Badges:**
  - `StatusChip`: ongoing uses pin-teal soft, extended uses indicative, completed uses info.
  - `Badge` tones: neutral, accent, verified, indicative, danger, info.
  - `RiskBadge`.
  - All badges are a dot plus text.
- **StatusChip** (text + colour), **LocationBadge** (icon + text) and **ConfidenceTag** (text).
- **Icons:** Phosphor only, through `src/components/icons.tsx`.
  - Sizes: 16 inline, 20 for controls, 24 for empty states.
  - Empty-state icons sit in a brass-soft circle.
  - `weight="fill"` only for a selected state.
  - No emoji or Unicode glyphs as icons.
- **Forms:**
  - Every field has a visible `<label>`.
  - Inputs: `border-line-strong/70`, focus with a brass border and a 3 px brass/15 ring.
  - Errors: `text-danger` under the field, with `aria-describedby` and `aria-invalid`.
- **Tables:**
  - `tableWrapCls` (sticky head, scroll box) and `thCls` (uppercase 11 px on `surface-2`).
  - Rows get a `surface-2` hover.
  - Numbers are right-aligned and tabular.
- **Collapsible sections:** every card or section with a heading (dossier modules, `SectionCard`, admin `SectionCard`,
  profile sections) uses `components/Collapsible.tsx`: a 44 px ghost button with a chevron (`aria-expanded`,
  `aria-controls`, name "Collapse/Expand section: <title>"), expanded by default, choice remembered per viewer in
  localStorage. Collapsed content stays mounted (`hidden`) so maps keep their state; reopening fires a resize. The
  dossier nav has "Expand all / Collapse all", and its links expand the target before scrolling.
- **Address line:** under a project name, one line with a map-pin icon, truncated with the full text in `title`
  (`formatProjectAddress()` in `lib/address.ts`: MahaRERA address, else stored address, else area).
- **Sheets (mobile):**
  - `role="dialog" aria-modal`, an ivory header with a grab handle and a serif title.
  - Scrim `bg-ink/40`; Escape closes the sheet; focus returns to the trigger.
- **Map popups** (`.vp-card*`, `.vp-stack*` in `globals.css`):
  - An ivory card with `--radius-xl` and `--shadow-3`.
  - A navy hero with a 2 px brass bottom rule.
  - A serif title, and the price above a brass hairline.
  - Buttons with `--radius-md`.

## Layout
- Breakpoints: 375 (base), 640 `sm`, 768 `md`, 1024 `lg`, 1280 `xl`, 1440.
- Content pages: `mx-auto max-w-6xl px-4`. Admin pages: `max-w-[1400px]`.
- **Header:**
  - 56 px, sticky, ivory/95 with blur.
  - Wordmark: the Vantique Properties logo image (see Brand). The old navy-disc wordmark is retired.
  - Desktop nav links are full height with a **2 px brass underline** on the active link (`aria-current="page"`) and a `line-strong` underline on hover.
  - Mobile: a 44 px menu button. In the panel, the active link has a brass left rule on `accent-soft`.
- **Admin nav:** a brass "ADMIN" eyebrow. The active item has `accent-soft` with `accent-strong` text and a brass left rule (on desktop).
- A skip link is the first focusable element.
- Fixed bottom UI (the compare tray and the mobile results bar) must not cover content: pages pad their bottom with `pb-24`.

## Motion
- 150–200 ms transitions on colour, border and shadow. No layout-shifting transforms.
- `prefers-reduced-motion: reduce` disables animations, smooth scroll and map fly animations.

## Do / don't
| Do | Don't |
|---|---|
| Use tokens (`bg-surface`, `text-on-accent`, `text-indicative-strong`) | Use `bg-white`, `text-white`, `#fff` or `text-[#hex]` |
| Use brass for links, focus, rules and the active state | Fill large areas with brass or use gold gradients |
| Use the serif for h1–h3 and hero numbers | Use the serif for body, tables, form labels or buttons |
| Use `tabular-nums` for every number column and price | Use proportional figures in tables |
| Give every coloured status a text label | Rely on colour alone, especially for risk bands |
| Use the 3 elevation levels | Write ad-hoc `box-shadow` values |
| Show "Unavailable" / "Not available in source files" | Hide empty modules or show blanks |

## Voice
- Plain English, sentence case.
- Indian number formats (₹45 L, ₹1.25 Cr; `en-IN` grouping).
- Always give units (sq ft, sqm, km, m).
- Never claim certainty the data doesn't have.
