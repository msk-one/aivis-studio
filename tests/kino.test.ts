import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, writeFile, readFile, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { applyChanges } from "../src/editor/changes.js";
import { handleEditor } from "../src/editor/server.js";
import { compileKino } from "../src/kino/compile.js";
import { openKino, sameTiming } from "../src/kino/open.js";
import { exportKino, readKinoPackage } from "../src/kino/package.js";
import { volumeCurve } from "../src/kino/motion.js";
import { connectKino } from "../src/kino/client.js";
import { HYPERFRAMES_SHADERS } from "../src/types/core.js";

const html = `<!doctype html><html><head><style>
:root{--ink:#eeeeee}
.hero-headline{font-size:70px;color:var(--ink)}
.caption-word + .caption-word{margin-inline-start:0.16em}
</style></head><body>
<div id="root" data-composition-id="main" data-width="1080" data-height="1920" data-fps="30" data-duration="5">
<div id="scene-0" class="scene" style="z-index:10;"><div id="motion" class="scene-motion-wrap">
<video id="clip" src="assets/source.mp4" data-start="0" data-duration="3" data-media-start="0.5" data-playback-rate="1.5" data-volume="0.8" data-fade-in="0.1"></video>
</div></div>
<div id="scene-1" class="scene"><img src="assets/brand.png"></div>
<audio id="pop" src="assets/pop.wav" data-duration="1" data-start="0.5" data-volume="0.2"></audio>
<div id="overlay-layer"><div id="hero-overlay-0"><div id="heading"><h1 data-var-text="headline" class="hero-headline" style="font-size:74px;">A &amp; B</h1></div></div></div>
<div id="caption-layer"><div id="caption-1"><span class="caption-word" id="w1">On</span><span class="caption-word" id="w2">track</span></div></div>
</div><script>
const tl=gsap.timeline({paused:true});
tl.fromTo("#motion",{scale:1},{scale:1.04,duration:3},0);
tl.fromTo("#heading",{opacity:0,y:12},{opacity:1,y:0,duration:0.2},0.5);
tl.to("#heading",{opacity:0,duration:0.2},2.3);
tl.set("#heading",{opacity:0,visibility:"hidden"},2.5);
var CAPTION_PAGES=[{"id":"caption-1","start":1,"end":2,"words":[{"id":"w1","start":1,"end":1.5,"emphasis":true},{"id":"w2","start":1.5,"end":2}]}];
HyperShader.init({scenes:["scene-0","scene-1"],transitions:[{time:2.8,duration:0.2,shader:"glitch"}],timeline:tl});
</script></body></html>`;

describe("Kino source", () => {
  it("retains independent layers, native media trims, gain keys, text knobs and caption motion", () => {
    const { source, layers, media, warnings } = compileKino(html);
    expect(layers).toContainEqual({ name: "hero-overlay-0", from: 15, frames: 60, kind: "title" });
    expect(layers).toContainEqual({ name: "caption-1", from: 30, frames: 30, kind: "caption" });
    expect(source.match(/<Sequence /g)).toHaveLength(5);
    expect(source).toContain("trimBefore={15} playbackRate={1.5}");
    expect(source).toContain("volume={interpolate(frame, [0, 3], [0, 0.8]");
    expect(source).toContain("scale: interpolate(frame, [0, 90], [1, 1.04]");
    expect(source).toContain("opacity: interpolate(frame, [0, 6, 54, 60]");
    expect(source).toContain('marginInlineStart: "0.16em"');
    expect(source).toContain("fontSize: 74");
    expect(source).toContain('"headline": "A & B"');
    expect(source).toContain('p["w1"]');
    expect(source).toContain('p["transition1Strength"]');
    expect(source).not.toMatch(/className|<script|<style|dangerouslySetInnerHTML/);
    expect(warnings.join()).toContain("glitch");
    expect(media.size).toBe(3);
    const syntax = ts.transpileModule(source, {
      fileName: "App.tsx",
      compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 },
      reportDiagnostics: true,
    });
    expect(syntax.diagnostics).toEqual([]);
  });
  it("combines saved title and scene scales with their editable animation keyframes", () => {
    const pop = html
      .replace("opacity:0,y:12", "opacity:0,scale:0.86")
      .replace("opacity:1,y:0", "opacity:1,scale:1");
    const edited = applyChanges(pop, [
      { target: "heading", property: "scale", value: "1.5" },
      { target: "motion", property: "scale", value: "1.25" },
    ]);
    const { source } = compileKino(edited);
    expect(source).toContain("scale: interpolate(frame, [0, 6], [1.29, 1.5]");
    expect(source).toContain("scale: interpolate(frame, [0, 90], [1.25, 1.3]");
  });
  it("keeps both scales when the camera and video share one Kino layer", () => {
    const styled = html.replace("<style>", "<style>.scene-motion-wrap{scale:125%}");
    const edited = applyChanges(styled, [{ target: "clip", property: "scale", value: "1.5" }]);
    expect(compileKino(edited).source).toContain(
      "scale: interpolate(frame, [0, 90], [1.875, 1.95]",
    );
  });
  it("retains saved caption overrides, custom fonts and hand-authored motion", () => {
    const attr = JSON.stringify({
      start: 0,
      duration: 0.25,
      ease: "power2.out",
      from: { autoAlpha: 0 },
      to: { autoAlpha: 1 },
    });
    const custom = html
      .replace(
        "<style>",
        '<style>@font-face {font-family:"League";src:url("assets/league.woff2");}',
      )
      .replace('id="scene-1" class=', "data-hf-studio-motion='" + attr + '\' id="scene-1" class=');
    const { source, media } = compileKino(custom, [
      { wordIndex: 1, fontSize: 42, dimColor: "#abcdef", rotation: 6 },
    ]);
    expect(media.has("assets/league.woff2")).toBe(true);
    expect(source).toContain("loadBrandFont(");
    expect(source).toContain("fontSize: 42");
    expect(source).toContain('rotate: "6deg"');
    expect(source).toContain("#abcdef");
    expect(source).toContain("opacity: interpolate(frame, [-84, -83");
  });
  it.each(HYPERFRAMES_SHADERS)(
    "preserves the cut and declares any approximation for %s",
    (name) => {
      const result = compileKino(html.replace('shader:"glitch"', `shader:"${name}"`));
      expect(result.layers.find((l) => l.name === "scene-1")).toMatchObject({
        from: 84,
        frames: 66,
      });
      if (name === "none") expect(result.warnings).toEqual([]);
      else {
        expect(result.source).toContain('case "' + name + '"');
        expect(result.warnings.join()).toContain(name);
      }
    },
  );
  it("never silently drops unknown shaders or motion", () => {
    expect(() => compileKino(html.replace("glitch", "mystery"))).toThrow(/mystery/);
    expect(() => compileKino(html.replace("scale:1.04", "skewX:10"))).toThrow(/skewX/);
    expect(() => compileKino(html.replace('id="motion"', 'id="missing"'))).toThrow(/motion/);
    expect(() =>
      compileKino(
        html.replace('src="assets/brand.png"', 'src="assets/brand.png" onload="alert(1)"'),
      ),
    ).toThrow(/onload/);
  });
  it("samples an automation endpoint at the last playable frame with no fade-out", () => {
    const points = [
      { t: 0, v: 0.2 },
      { t: 3, v: 0.8 },
    ];
    const automation = JSON.stringify({ lanes: [{ target: "volume", points }] });
    expect(volumeCurve(1, automation, 0, 0, 90, 30)).toContain("[0, 89], [0.2, 0.79333]");
  });
  it("maps ducking and fades to local gain keyframes", () => {
    const automation = JSON.stringify({
      lanes: [
        {
          target: "volume",
          points: [
            { t: 0, v: 0.8 },
            { t: 1, v: 0.2 },
            { t: 2, v: 0.8 },
          ],
        },
      ],
    });
    expect(volumeCurve(1, automation, 0, 0.1, 90, 30)).toContain(
      "[0, 30, 60, 86, 89], [0.8, 0.2, 0.8, 0.8, 0]",
    );
  });
});

describe("local Kino package and explicit Desktop handoff", () => {
  let root: string, project: string, mount: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "aivis-kino-"));
    project = join(root, "projects", "9x16");
    mount = join(root, "newKinoId");
    await mkdir(join(project, "assets"), { recursive: true });
    await mkdir(mount);
    await writeFile(join(mount, "App.tsx"), "");
    await writeFile(join(project, "index.html"), html);
    for (const file of ["source.mp4", "brand.png", "pop.wav"])
      await writeFile(join(project, "assets", file), file);
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await rm(root, { recursive: true, force: true });
  });
  it("exports offline and survives the source folder moving", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const { dir, manifest } = await exportKino(project);
    await unlink(join(project, "assets", "source.mp4"));
    const pkg = await readKinoPackage(dir);
    expect(pkg.manifest).toEqual(manifest);
    expect(
      await readFile(
        join(dir, manifest.media.find((m) => m.original.endsWith("mp4"))!.file),
        "utf8",
      ),
    ).toBe("source.mp4");
    expect(pkg.source).not.toContain(root);
    expect(fetch).not.toHaveBeenCalled();
    await expect(exportKino(project)).rejects.toThrow(/source.mp4/);
    await expect(exportKino(project, "stale")).rejects.toThrow(/changed/);
  });
  it("rejects traversal before reading or uploading media", async () => {
    await writeFile(join(project, "index.html"), html.replace("assets/pop.wav", "../secret.wav"));
    await expect(exportKino(project)).rejects.toThrow(/Invalid Kino file/);
  });
  it("keeps browser exports offline and rejects stale handoffs before connecting to Kino", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const revision = createHash("sha256").update(html).digest("hex");
    const origin = "http://127.0.0.1:3186";
    const request = (action: string, token?: string) =>
      handleEditor(
        new Request(origin + "/api/aivis", {
          method: "POST",
          headers: { origin, "content-type": "application/json", "x-aivis-editor": "1" },
          body: JSON.stringify({ projectId: "9x16", action, revision, token }),
        }),
        project,
        "9x16",
      );
    const exported = await request("kino-export");
    expect(exported.status).toBe(200);
    const { token } = await exported.json();
    expect((await request("kino-open", randomUUID())).status).toBe(409);
    await writeFile(join(project, "caption-overrides.json"), '[{"id":"w1","text":"New"}]');
    expect((await request("kino-open", token)).status).toBe(409);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("creates a new project, relinks by path and verifies every clip's frame window", async () => {
    const { dir, manifest } = await exportKino(project);
    const identity = { projectId: "newKinoId", url: "https://kino.ai/" };
    const clips = manifest.layers.map((l) => ({
      start: { frames: l.from },
      duration: { frames: l.frames },
    }));
    const call = vi.fn(async (name, args) => {
      if (name === "createProject") return identity;
      if (name === "openProject") return { ...identity, mountDir: mount };
      if (name === "addMediaToKino")
        return {
          media: args.sources
            .map((s: { absolutePath: string }, i: number) => ({ ...s, mediaId: "linked-" + i }))
            .reverse(),
        };
      return { clips };
    });
    expect((await openKino(dir, async () => call)).projectId).toBe("newKinoId");
    expect(call.mock.calls[0]![1]).toMatchObject({ width: 1080, height: 1920, fps: 30 });
    expect(call.mock.calls[2]![1].sources[0].uploadOriginal).toBe(false);
    const saved = await readFile(join(mount, "App.tsx"), "utf8");
    expect(saved).toContain('<Audio src="kino:linked-0"');
    expect(saved).not.toContain('src="kino:aivis-');
    expect(sameTiming(manifest, { clips: clips.slice(1) })).toBe(false);
    await expect(openKino(dir, async () => call)).rejects.toThrow(/nonempty/);
    expect(await readFile(join(project, "index.html"), "utf8")).toBe(html);
  });
  it("leaves the local package usable when Kino is unavailable", async () => {
    const { dir } = await exportKino(project);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(Error("offline")));
    await expect(openKino(dir)).rejects.toThrow(/Kino Desktop/);
    await expect(readKinoPackage(dir)).resolves.toHaveProperty("source");
  });
  it("negotiates MCP locally, handling streamed and JSON responses", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json(
          { id: 1, result: { serverInfo: { name: "kino" }, protocolVersion: "2025-06-18" } },
          { headers: { "mcp-session-id": "test" } },
        ),
      )
      .mockResolvedValueOnce(new Response(null, { status: 202 }))
      .mockResolvedValueOnce(
        new Response(
          'event: message\ndata: {"id":2,"result":{"content":[{"type":"text","text":"{}"}]}}\n\n',
          { headers: { "content-type": "text/event-stream" } },
        ),
      )
      .mockResolvedValueOnce(
        Response.json({ id: 3, result: { content: [{ type: "text", text: '{"clips":[]}' }] } }),
      );
    vi.stubGlobal("fetch", fetch);
    const call = await connectKino();
    expect(await call("timelineGet", {})).toEqual({ clips: [] });
    expect(fetch.mock.calls[3]![0]).toBe("http://127.0.0.1:45680/mcp");
    expect(fetch.mock.calls[3]![1].headers.get("mcp-session-id")).toBe("test");
  });
});
