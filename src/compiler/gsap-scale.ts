// GSAP folds individual CSS transforms into its cache on first use. Read the
// transform without the saved scale so later scale tweens multiply it once.
export const savedScaleInit = `  for (const el of document.querySelectorAll('[data-composition-id="main"] :is(.hero-overlay-anim, .scene-motion-wrap, #outro-card-anim, #timeline-progress-fill, .caption-word[style*="scale" i])')) {
    if (getComputedStyle(el).scale === "none") continue;
    const { style } = el;
    const saved = style.scale;
    const priority = style.getPropertyPriority("scale");
    style.setProperty("scale", "none", "important");
    try {
      gsap.getProperty(el, "scale");
    } finally {
      style.setProperty("scale", saved, priority);
    }
  }`;

// Older AIVIS cuts have the same clock tween immediately after timeline creation.
// Upgrade the preview in memory. A scale edit also carries the fix into renders.
export function withSavedScale(html: string) {
  return html.replace(
    /(  const tl = gsap\.timeline\(\{ paused: true \}\);\r?\n)(?=  tl\.to\(\{ p: 0 \}, \{ p: 1, duration: TOTAL_DURATION,)/,
    "$1" + savedScaleInit + "\n",
  );
}
