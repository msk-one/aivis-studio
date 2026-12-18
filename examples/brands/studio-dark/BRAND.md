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

# Studio Dark

This starter kit pairs a dark background with warm gold accents. The block above sets the fonts, colors and caption defaults. The folder also contains `tokens.css` and a crest in `logo.svg`.

## Frame the shot

Keep the `STUDIO` crest in the top left unless it covers the scoreboard or controls. Give the game interface priority. Use the top right for a label that names the feature on screen. Use two to four words. Add a second line only for a specific number or measurement. Leave room for captions near the bottom.

Use `#0C0B0E` for the background, `#17151C` for cards and `#F3EAD8` for text. The gold accents are `#D4AF63` and `#F5D78E`. Use `#3D3428` for borders.

## Caption each format

`captionStyle` sets the word emphasis. This kit uses `clean_highlight`. The `captions.variant` setting selects the outlined `themed_stroke` treatment.

- **9:16** uses `themed_stroke` captions, centered about 20% above the bottom edge. Highlight the current word in `#F5D78E`.
- **16:9** keeps captions out of the picture. Supply separate SRT and WebVTT files when the cut has speech.

## Pace the edit

Start in-game. Cut more often as the action speeds up, but give each label enough time to read. Use a WebGL transition where it helps the viewer follow a change of scene. End with your studio name centered on the final card.
