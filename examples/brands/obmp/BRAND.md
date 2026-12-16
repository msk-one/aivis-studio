---
brand: "OB:MP"
watermarkTag: "OB:MP"
groundHex: "#0C0B0E"
surfaceHex: "#17151C"
inkHex: "#F3EAD8"
accentHex: "#D4AF63"
accentBrightHex: "#F5D78E"
borderHex: "#3D3428"
displayFont: "Space Grotesk"
bodyFont: "Inter"
captionStyle: "clean_highlight"
captionVariant: "themed_stroke"
burnIn9x16: true
burnIn16x9: false
verticalBottomPct: 20
---

# OB:MP — Oblivion Multiplayer Brand & Editorial Style Kit

## Visual Identity
- **Aesthetic**: Dark obsidian Cyrodiil obsidian (`#0C0B0E`) paired with parchment ivory (`#F3EAD8`), forged Imperial gold (`#D4AF63`), and torchlight highlight gold (`#F5D78E`).
- **Framing Balance**: Keep the top-left corner reserved for the subtle `OB:MP` crest bug and anchor all feature callout boxes cleanly in the **top-right corner** so left-side game menus, toolbars, and character HUD elements stay unobstructed.
- **Typography**: Use `Space Grotesk` for crisp geometric headlines and `Inter` for compact technical descriptions. Avoid oversized clickbait blocks or neon arcade clashing colors.

## Top-Right Feature Box Rules
- Use `kind: "feature_box"` with `position: "top_right"` for gameplay feature spotlights, multiplayer sync milestones, and sandbox build tools.
- Keep copy tight: short uppercase eyebrow (`2-4 words`), punchy headline (`2-5 words`), and one-line explanatory subtext (`<= 10 words`).
- Right-aligned gold accent rule (`#D4AF63`) with translucent obsidian glass scrim so gameplay action remains visible behind and beneath the panel.

## VFX, Pacing & Transitions
- Preserve purposeful GPU shader transitions (`whip-pan`, `light-leak`, `cinematic-zoom`, `chromatic-split`) between major scene changes — never flatten all cuts to hard cuts.
- Sync subtle punch-in zooms (`1.04x-1.10x`) and crisp audio impacts to build reveals, co-op spell collisions, and multiplayer synchronization moments.
- Keep pacing tight (`2.2s-4.5s` per showcase beat) with immediate visual proof in the first 2 seconds.

## Tone & Captions
- **Voice**: Confident, community-first mod showcase — showcase what players can actually build and play together in Oblivion Multiplayer without hype clichés.
- **9:16 Vertical Shorts**: Centered lower-third `themed_stroke` captions (`verticalBottomPct: 20`) using warm parchment ink and `#F5D78E` active-word highlight.
- **16:9 Landscape YouTube / Reddit**: Keep the frame clean (`burnIn16x9: false`) and ship synchronized `.srt` / `.vtt` subtitle sidecars for native player closed captions.
