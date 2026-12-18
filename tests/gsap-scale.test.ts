import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { savedScaleInit, withSavedScale } from "../src/compiler/gsap-scale.js";
import { loadStudioConfig } from "../src/config.js";
import { applyChanges } from "../src/editor/changes.js";
import { resolveDefaultChromePath } from "../src/hyperframes/index.js";
import { compileKino } from "../src/kino/compile.js";

const legacy = `<!doctype html><html><body>
<div id="root" data-composition-id="main" data-duration="3" data-width="1080" data-height="1920">
  <div id="hero-overlay-anim-0" class="hero-overlay-anim" style="scale:1.5">Title</div>
</div>
<script src="assets/vendor/gsap.min.js"></script>
<script>
  const TOTAL_DURATION = 3;
  const tl = gsap.timeline({ paused: true });
  tl.to({ p: 0 }, { p: 1, duration: TOTAL_DURATION, ease: "none" }, 0);
  tl.fromTo("#hero-overlay-anim-0", { scale: 0.86 }, { scale: 1, duration: 0.2 }, 0.5);
</script></body></html>`;

it("upgrades the AIVIS clock once and keeps other timelines intact", () => {
  const preview = withSavedScale(legacy);
  expect(preview).toContain(savedScaleInit);
  expect(withSavedScale(preview)).toBe(preview);
  const other = legacy.replace("duration: TOTAL_DURATION", "duration: 2");
  expect(withSavedScale(other)).toBe(other);
  const edited = applyChanges(legacy, [
    { target: "hero-overlay-anim-0", property: "scale", value: "*0.8" },
  ]);
  expect(edited).toBe(preview.replace("scale:1.5", "scale:1.2"));
  expect(compileKino(edited).source).toContain("scale: interpolate(frame, [15, 21], [1.032, 1.2]");
  const custom = edited.replace("tl.to(", "gsap.set('x', {}); tl.to(");
  expect(() => compileKino(custom)).toThrow(/inline animation/);
});

const chrome =
  resolveDefaultChromePath(loadStudioConfig()) ??
  ["/usr/bin/google-chrome", "/usr/bin/chromium"].find(existsSync);

it.skipIf(!chrome)("preserves saved scale across GSAP playback and backward seeks", () => {
  const dir = mkdtempSync(join(tmpdir(), "aivis-scale-"));
  try {
    copyFileSync("assets/vendor/gsap.min.js", join(dir, "gsap.min.js"));
    const file = join(dir, "index.html");
    const probe = `<script>
      const el = document.getElementById("hero-overlay-anim-0");
      document.body.dataset.samples = [0.5, 1, 0.5, 1].map(t => {
        tl.seek(t);
        const css = getComputedStyle(el);
        return ((parseFloat(css.scale) || 1) * new DOMMatrix(css.transform).a).toFixed(2);
      }).join(",");
    </script>`;
    const preview = withSavedScale(legacy).replace("assets/vendor/", "");
    writeFileSync(file, preview.replace("</body>", probe + "</body>"));
    const dom = execFileSync(
      chrome!,
      [
        "--headless",
        "--disable-background-networking",
        "--no-first-run",
        "--user-data-dir=" + join(dir, "profile"),
        "--dump-dom",
        pathToFileURL(file).href,
      ],
      { encoding: "utf8", timeout: 20000, stdio: ["ignore", "pipe", "pipe"] },
    );
    expect(dom).toContain('data-samples="1.29,1.50,1.29,1.50"');
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}, 25000);
