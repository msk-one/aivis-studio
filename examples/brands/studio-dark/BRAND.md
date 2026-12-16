---
brand: "Studio Dark"
watermarkTag: "STUDIO"
groundHex: "#0C0B0E"
surfaceHex: "#17151C"
inkHex: "#F3EAD8"
accentHex: "#D4AF63"
accentBrightHex: "#F5D78E"
borderHex: "#3D3428"
displayFont: "Space Grotesk"
bodyFont: "Inter"
captionStyle: "clean_highlight"
vignetteOpacity: 0.16
grainOpacity: 0.035
cardRadiusPx: 12
captions:
  burnIn9x16: true
  burnIn16x9: false
  variant: "themed_stroke"
  verticalBottomPct: 20
---

# Studio Dark — Starter Brand & Editorial Style Kit

An offline-safe starter Brand Style Kit demonstrating how to theme **AIVIS Studio** compositions using Markdown frontmatter (`BRAND.md` / `frame.md`), CSS custom properties (`tokens.css`), and an inline SVG crest (`logo.svg`).

## Visual Identity & Layout Rules
- **Palette**: Dark obsidian ground (`#0C0B0E`), raised slate cards (`#17151C`), warm parchment ink (`#F3EAD8`), and warm gold accents (`#D4AF63` / `#F5D78E`) bordered with subtle bronze (`#3D3428`).
- **Framing Balance**: Keep the top-left corner reserved for the compact `STUDIO` crest bug and anchor selective feature callout chips cleanly in the **top-right corner** so left-side game UI stays clear.
- **Concise Callouts**: Keep feature chips to 2–4 word headlines and omit prose subtext unless surfacing a concrete metric.
- **Captions**:
  - `9:16` vertical (Shorts / TikTok / Reels): Burn in `themed_stroke` lower-third captions centered horizontally around `20%` from the bottom edge, highlighting the active spoken word in `#F5D78E`.
  - `16:9` landscape (YouTube / Reddit): Leave the video frame clean without burned-in captions; always deliver `.srt` and `.vtt` closed-caption sidecars.
- **Motion & Tone**: Confident, showcase-first pacing — open on action at Frame 0, pair speed ramps with motivated WebGL transitions, and end on a centered branded outro card.
