---
name: MUSE / Music Harness Workstation — Obsidian Studio
description: Precision dark studio craft with calm tonal hierarchy, crisp Inter typography, and one unified Studio Iris creative accent
colors:
  bg-canvas: '#090a0d'
  bg-rail: '#0d0f14'
  bg-well: '#10131a'
  bg-surface: '#141821'
  accent: '#8b7cf6'
  accent-rose: '#c47ae5'
  safe: '#3ecf9a'
  warning: '#e5a04b'
  danger: '#f06a78'
  track-drums: '#d97583'
  track-bass: '#54b8a6'
  track-guitar: '#d69d5c'
  track-piano: '#7c8ef2'
  track-strings: '#c482c9'
  track-winds: '#86b87a'
typography:
  sans: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
  mono: "'JetBrains Mono', 'Cascadia Code', ui-monospace, Consolas, monospace"
---

# Design System: Obsidian Studio

## Creative Direction

**Precision Dark Studio** — calm, disciplined tonal elevation inspired by modern pro audio tools and Linear/Apple craft. Instead of noisy multi-color neon glows or stacked heavy blurs, visual hierarchy comes from four clearly stepped obsidian surfaces (`#090a0d` → `#0d0f14` → `#10131a` → `#141821`), subtle top specular hairlines (`rgba(255, 255, 255, 0.07)`), and one unified **Studio Iris** (`#8b7cf6`) accent.

## Key Design Decisions

- **Typography**: Bundled `Inter` (400/500/600) with legible desktop sizing (`13px` body, `12px–13px` controls, `10.5px–11px` minimum metadata) and tabular monospace numerals for timecode, BPM, bar indices, and revisions.
- **Six-Track Acoustic Palette**: Equally balanced luminance with clear hue separation across Drums (Terracotta Rose), Bass (Seafoam Teal), Guitar (Warm Ochre), Piano (Periwinkle Slate), Strings (Dusty Orchid), and Winds (Sage Moss).
- **Authoritative Safety Signaling**: Current/Candidate status remains clearly visible in the header; Candidate review shifts the ambient top wash subtly and provides a tactile A/B segmented switcher.
- **Clean CSS Architecture**: Single-pass semantic token stylesheet with zero `!important` override chains and visible thin studio scrollbars.

## Visual Verification Gate

Unit tests alone (`renderToStaticMarkup`) cannot catch stacking-context occlusion, font fallbacks, alignment drift, or CSS specificity regressions. After any UI change, run:

```bash
pnpm --filter @agent-music/workstation build
pnpm --filter @agent-music/workstation verify:ui
```

This launches the real Electron renderer (`1440×900`), asserts real DOM geometry (`elementFromPoint` hit-testing for popovers/menus, 3-column header alignment, timeline/playhead alignment, interactive pointer scrubbing, `Inter` font loading, primary CTA fill contrast, and zero horizontal overflow), and writes full-resolution screenshots to `apps/workstation/out/visual-audit/` for direct visual inspection.
