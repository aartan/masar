---
name: Masar
description: A local-first workspace for organising projects, tasks, ideas and notes — boards, whiteboards and notes in one place.
colors:
  trail-green: "oklch(0.385 0.058 153)"
  trail-green-ink: "oklch(0.985 0.01 100)"
  paper-warmth: "oklch(0.974 0.005 92)"
  ink: "oklch(0.215 0.012 145)"
  card: "oklch(0.995 0.002 92)"
  stone-muted: "oklch(0.505 0.012 120)"
  stone-border: "oklch(0.9 0.007 95)"
  stone-input: "oklch(0.65 0.008 95)"
  trail-ring: "oklch(0.56 0.065 153)"
  warning-amber: "oklch(0.473 0.137 46.201)"
  success-green: "oklch(0.508 0.118 165.612)"
  danger-red: "oklch(0.535 0.17 27)"
typography:
  body:
    fontFamily: "ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
    fontSize: "13px"
    lineHeight: 1.55
  micro:
    fontFamily: "ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
    fontSize: "11px"
  display:
    fontFamily: "ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
    letterSpacing: "-0.035em"
  mono:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
rounded:
  sm: "8px"
  md: "10px"
  lg: "12px"
  xl: "16px"
  2xl: "20px"
spacing:
  sm: "8px"
  md: "16px"
  lg: "24px"
  xl: "32px"
components:
  button-primary:
    backgroundColor: "{colors.trail-green}"
    textColor: "{colors.trail-green-ink}"
    rounded: "{rounded.lg}"
    padding: "8px 16px"
    typography: "{typography.body}"
  card:
    backgroundColor: "{colors.card}"
    rounded: "{rounded.xl}"
---

# Design System: Masar

## Overview

**Creative North Star: "The Quiet Path"**

Masar's interface should feel like a calm, well-marked trail: users always
understand where they are, where they can go and how to move forward. The path
metaphor guides the design language — it never becomes a literal visual theme
(no trails, maps, mountains or hiking imagery).

The aesthetic is calm, warm, professional and purposeful: a thoughtfully
organised, welcoming workspace. It is clear enough to be precise, warm enough
to feel approachable, and restrained enough to let users focus on their work.
Warmth comes from considered typography, colour, spacing, hierarchy and
micro-interactions — not decorative embellishments.

Confirmed visual anti-references: flashy SaaS gradients and glows, neon
accents and unnecessarily saturated colour, playful toy-like interfaces with
excessive rounded shapes, dense enterprise-grid layouts, dark
"hacker-terminal" aesthetics, cold spartan minimalism, and visual noise of any
kind. Professional without feeling corporate or clinical.

**Key Characteristics:**

- Clear wayfinding: navigation, hierarchy and contextual markers make
  orientation effortless.
- Calm surfaces: backgrounds and containers structure content without
  competing for attention.
- Purposeful simplicity: every visual element serves a functional or
  informational purpose.
- Natural progression: workspace → project → folder → space relationships are
  legible everywhere.
- Visual restraint: no unnecessary borders, gradients, shadows or decoration.
- Comfortable density: useful information without overwhelm or excessive
  whitespace.
- Consistency: familiar visual and interaction patterns across the app.

## Colors

A warm, restrained palette: one green voice doing the talking, paper-warm
neutrals carrying the structure.

### Primary

- **Trail Green** (`oklch(0.385 0.058 153)`): the defining brand colour — primary
  actions, navigation emphasis, focus rings and important interactive states.
  Foreground on green: **Trail Green Ink** (`oklch(0.985 0.01 100)`).
  (Dark theme: `oklch(0.79 0.085 151)` with ink `oklch(0.19 0.025 150)`.)

### Neutral

- **Paper Warmth** (`oklch(0.974 0.005 92)`): the warm page background.
  (Dark: `oklch(0.172 0.008 150)`.)
- **Card** (`oklch(0.995 0.002 92)`): raised surfaces. (Dark: `oklch(0.213 0.008 150)`.)
- **Ink** (`oklch(0.215 0.012 145)`): primary text. (Dark: `oklch(0.93 0.008 95)`.)
- **Stone Muted** (`oklch(0.505 0.012 120)`): secondary text, descriptions,
  icons. (Dark: `oklch(0.66 0.012 110)`.)
- **Stone Border** (`oklch(0.9 0.007 95)`): hairline borders, dividers.
  (Dark: `oklch(0.287 0.009 150)`.)
- **Stone Input** (`oklch(0.65 0.008 95)`): form control borders, scrollbars.
  (Dark: `oklch(0.52 0.01 150)`.)

### Status

- **Success Green** (`oklch(0.508 0.118 165.612)`) — **Warning Amber**
  (`oklch(0.473 0.137 46.201)`) — **Danger Red** (`oklch(0.535 0.17 27)`), with
  dark-theme counterparts. Used as text/icon colour; tinted backgrounds come
  from `color-mix` against the surface.

### Named Rules

**The One Voice Rule.** Trail Green is the only saturated accent in chrome.
Status colours appear only where they carry meaning (warnings, errors,
labels); every other surface stays neutral.

**The Paper Warmth Rule.** Page backgrounds stay warm paper. Tinted fills are
reserved for labels, status chips and selected states — never whole pages or
cards.

## Typography

**Display / Body / Label-Mono Fonts:** the system stack —
`ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`
— with `ui-monospace` for task identifiers, code and keyboard glyphs. System
type keeps Masar native-feeling on every platform; warmth comes from weight,
spacing and colour, not an imported face.

### Hierarchy

- **Display / Headline** (system, 600, tracking −0.035em via `.font-display`):
  page and section titles; 17–20px in current usage.
- **Title** (600, 15px, tracking −0.01em): card titles, dialog titles.
- **Body** (regular/medium, 13px via `text-body`, ~1.55): default reading and
  control text.
- **Label** (medium, 11px via `text-2xs`): badges, chips and meta text.
- **Micro** (11px floor, tabular numerals): counts, identifiers, timestamps.

Type-scale utilities: `text-2xs` (11px) and `text-body` (13px) join the default
Tailwind scale (`text-xs` 12px, `text-sm` 14px, `text-base` 16px). Arbitrary
`text-[Npx]` values below 11px are banned for functional text; arbitrary sizes
above the scale are reserved for display numerals.

## Layout

- **Shell:** fixed sidebar (264px, collapsed 80px on desktop; sheet on mobile)
  beside a `flex-1` main column; top drag band on frameless desktop windows
  (28px, 36px on macOS).
- **Page rhythm:** `.page-pad` (32px top/bottom, 20px sides; 32px sides from
  640px) wraps every route; `.view-header-pad` (16px, 20px from 640px) tops
  board/calendar view headers.
- **Grid & density:** comfortable, scan-friendly density; sections separated
  by whitespace and hairline dividers rather than nested containers.
- **Breakpoints:** Tailwind defaults — `sm` 640, `md` 768, `lg` 1024, `xl`
  1280; mobile header + sheet navigation below `lg`.

## Elevation & Depth

Depth comes primarily from tonal layering and surface differentiation. Cards
sit on the page rather than floating above it: flat surfaces with a subtle 1px
hairline border are the baseline, with soft shadows added lightly. Stronger
elevation is reserved for overlays that genuinely need separation (dialogs,
popovers, menus). Kanban lanes are flat tinted regions (no border); task cards
inside them carry the hairline + soft shadow.

**Shadow Vocabulary:**

- `soft` (cards): `0 1px 2px oklch(0.2 0.01 150 / 0.04), 0 6px 20px -8px oklch(0.2 0.01 150 / 0.1)`
- `float` (overlays): `0 2px 4px oklch(0.2 0.01 150 / 0.04), 0 18px 40px -16px oklch(0.2 0.01 150 / 0.22)`

Dark theme uses denser, darker shadow stops (black at 0.35–0.65 alpha). Never
add heavier shadows, glows or layered floating containers.

## Shapes

- **Corner radius scale** (base 12px): `sm` 8px, `md` 10px, `lg` 12px, `xl`
  16px, `2xl` 20px — gently curved edges, nothing pill-shaped except chips.
- **Buttons:** `rounded-lg` (12px; smaller sizes 10px).
- **Cards and menus:** `rounded-xl` (16px); **dialogs:** `rounded-2xl` (20px).
- **Pills (`rounded-full`)** are reserved for badges, label chips, count
  chips, avatars and dots — never for buttons, cards or inputs.
- **Borders:** hairline `border` at 80% opacity for cards; dividers use the
  same token. No thick accent borders, no side-tab bars.

## Components

- **Buttons** — quiet, confident rectangles. Variants: default (Trail Green),
  secondary, outline, ghost, destructive, link; sizes from icon (28px) to lg.
  Inset top highlight, `active:translate-y-px` press, `focus-visible` ring
  (Trail Ring, offset 2px). Hover: slightly tinted; never glows.
- **Cards** — `bg-card`, hairline border, `shadow-soft`, 16px radius; title
  15px semibold, description 13px Stone Muted. One level deep: do not nest
  cards inside cards.
- **Inputs & textareas** — 36px tall, `rounded-lg`, hairline border, `bg-card/60`
  with inset top highlight; focus ring in Trail Ring.
- **Badges** — pill-shaped, 11px medium, tinted backgrounds (`bg-<color>/10`)
  with the token's foreground colour. Variants: default, secondary, outline,
  muted, destructive, success.
- **Label chips** — 6-colour label palette (sage, sky, amber, rose, violet,
  slate) via `--label-*` tokens: soft tinted background, matching foreground
  and a solid dot.
- **Dialogs / popovers / menus** — `rounded-2xl`/`xl`, `shadow-float`, `bg-popover`,
  dimmed blurred overlay (`bg-black/40`, 2px blur); enter/exit zoom-fade.
- **Tooltips** — inverted (Ink background, Paper text), 11px, `rounded-md`,
  ~350ms delay.
- **Sidebar** — `bg-sidebar` with hairline right border; active item uses
  sidebar accent; footer holds the account menu and theme toggle.
- **Empty states** — dashed-border container, circular accent icon tile,
  concise guidance with keyboard hints (`Kbd` chips).
- **Toasts** — bottom-right, `rounded-xl`, `shadow-float`, 13px text.

## Do's and Don'ts

### Do:

- **Do** use the established tokens (`trail-green`, `paper-warmth`, `stone-*`,
  label palette) for all colours.
- **Do** keep surfaces flat with hairline borders; reach for `soft`/`float`
  shadows only where the component already uses them.
- **Do** reserve pill shapes for badges, chips, avatars and dots.
- **Do** use the system stack and the size scale above (13px body, 15px
  titles, 11px labels/micro, 16px base for larger copy).
- **Do** pair every icon-only control with an accessible name; keep focus
  rings visible (WCAG 2.2 AA is a permanent standard).
- **Do** honour `prefers-reduced-motion` (the global kill-switch exists).

### Don't:

- **Don't** add gradients, glows, neon accents or decorative elements.
- **Don't** nest cards inside cards; use dividers, spacing or lists instead.
- **Don't** use `rounded-full` on buttons, cards, inputs or other
  non-chip surfaces.
- **Don't** introduce new ad-hoc font sizes or colours instead of the
  established scale and tokens.
- **Don't** use thick accent borders or side-tab bars on rounded surfaces.
- **Don't** change token values without explicit approval; this document
  describes the incumbent system.
