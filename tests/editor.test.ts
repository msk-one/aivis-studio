import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleEditor } from "../src/editor/server.js";
import { applyChanges, catalog, reply } from "../src/editor/changes.js";
import { attr, key, parseSource } from "../src/editor/source.js";
import { openDesktop } from "../src/editor/desktop.js";
import type { StudioDirector } from "../src/types/core.js";

const html = `<!doctype html><html data-composition-variables='[{"id":"headline","default":"Lap"}]'><body>
<div id="root" data-composition-id="main" data-duration="8">
<div id="hero-overlay-0" style="top:85px;left:42px"><div id="hero-overlay-anim-0">
<h1 data-var-text="headline" style="font-size:60px;color:#ff0;">Lap</h1></div></div>
<audio id="pop" src="assets/pop.wav" data-start="0.4" data-duration="1" data-volume="0.4"></audio>
<audio id="music" data-start="0" data-duration="8" data-automation='{"lanes":[{"target":"volume","points":[{"t":0,"v":0.6},{"t":1,"v":0.2}]}]}'></audio></div>
<script>
tl.fromTo("#hero-overlay-anim-0", {opacity:0,y:20}, {opacity:1,y:0,duration:0.2}, 0.4);
tl.to("#hero-overlay-anim-0", {opacity:0,duration:0.15}, 1.9);
tl.set("#hero-overlay-anim-0", {visibility:"hidden"}, 2.05);
</script></body></html>`;
const changes = [
  { target: "headline", property: "duration", value: "+1" },
  { target: "headline", property: "top", value: "+50" },
  { target: "pop", property: "volume", value: "*0.5" },
] as const;
function apply(...changes: unknown[]) {
  return applyChanges(html, reply.parse({ summary: "Updated", changes }).changes);
}
describe("typed project edits", () => {
  it("reads manual offsets, moves the fade and hard stop, and preserves other source", () => {
    const next = apply(...changes);
    expect(next).toBe(
      html
        .replace("85px", "135px")
        .replace("1.9);", "2.9);")
        .replace("2.05);", "3.05);")
        .replace('data-volume="0.4"', 'data-volume="0.2"'),
    );
  });
  it("keeps text literal in both the canvas and the variable definition", () => {
    const value = `He said "go" <script>bad()</script> & 'stop'`;
    const result = apply({ target: "headline", property: "text", value });
    expect(result).not.toContain("<script>bad");
    const project = parseSource(result);
    expect(JSON.parse(attr(project.elements[0]!, "data-composition-variables")!)[0].default).toBe(
      value,
    );
  });
  it("preserves the shape of a ducking envelope", () => {
    const { elements } = parseSource(apply({ target: "music", property: "volume", value: "*0.5" }));
    const music = elements.find((e) => key(e) === "music")!;
    expect(JSON.parse(attr(music, "data-automation")!).lanes[0].points).toEqual([
      { t: 0, v: 0.3 },
      { t: 1, v: 0.1 },
    ]);
  });
  it("retimes the entrance and replaces motion with a known preset", () => {
    const project = parseSource(
      apply(
        { target: "headline", property: "start", value: "1" },
        { target: "headline", property: "animation", value: "slam" },
      ),
    );
    expect(project.motions.map((m) => m.start)).toEqual([1, 2.5, 2.65]);
    expect(project.motions[0]?.from?.scale).toBe(1.18);
  });
  it("keeps title opacity on the wrapper without changing the fade or headline opacity", () => {
    const target = "hero-overlay-anim-0";
    const next = apply(
      { target, property: "opacity", value: "0.8" },
      { target, property: "opacity", value: "*0.5" },
    );
    expect(next).toBe(html.replace("left:42px", "left:42px;opacity:0.4;"));
    const rows = catalog(parseSource(next));
    expect(rows.find((row) => row.target === target)?.properties.opacity).toBe("0.4");
    expect(rows.find((row) => row.target === "headline")?.properties.opacity).toBe(1);
  });
  it.each([
    ["duration", "90"],
    ["textContent", "bad"],
    ["animation", "eval"],
    ["color", "red;background:url(x)"],
    ["scale", "NaN"],
  ])("rejects %s with invalid values", (property, value) => {
    expect(() => apply(...changes, { target: "headline", property, value })).toThrow();
  });
});

describe("project-bound editor", () => {
  let dir: string, project: string, file: string;
  const origin = "http://localhost:3186";
  const edit = {
    projectId: "9x16",
    action: "edit",
    prompt: "Change this",
    selection: "headline",
    playhead: 1.1,
    messages: [],
    revision: createHash("sha256").update(html).digest("hex"),
  };
  const suggestEdit = vi.fn();
  const request = (overrides = {}, site = origin) =>
    handleEditor(
      new Request(origin + "/api/aivis", {
        method: "POST",
        headers: { origin: site, "content-type": "application/json", "x-aivis-editor": "1" },
        body: JSON.stringify({ ...edit, ...overrides }),
      }),
      project,
      "9x16",
      () => ({ suggestEdit }) as unknown as StudioDirector,
    );
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "aivis-editor-"));
    project = join(dir, "projects", "9x16");
    file = join(project, "index.html");
    await mkdir(project, { recursive: true });
    await writeFile(file, html);
    suggestEdit.mockReset().mockResolvedValue({ summary: "Updated", changes });
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  it("prepares a single transaction with selection and playhead, without sending HTML or writing files", async () => {
    const response = await request();
    expect(response.status).toBe(200);
    expect((await response.json()).source).toBe(apply(...changes));
    const context = JSON.parse(suggestEdit.mock.calls[0]![1]);
    expect(context).toMatchObject({ format: "9x16", playhead: 1.1, selection: "headline" });
    expect(JSON.stringify(context)).not.toContain("assets/pop.wav");
    expect(await readFile(file, "utf8")).toBe(html);
  });
  it("rejects cross-origin calls, unknown paths, stale selections and wrong projects before using credentials", async () => {
    expect((await request({}, "https://example.org")).status).toBe(403);
    for (const invalid of [
      { projectId: "16x9" },
      { project: "../" },
      { selection: "missing" },
      { revision: "0".repeat(64) },
    ]) {
      expect((await request(invalid)).ok).toBe(false);
    }
    expect(suggestEdit).not.toHaveBeenCalled();
  });
  it("discards an answer if another edit landed first", async () => {
    suggestEdit.mockImplementation(async () => {
      await writeFile(file, "newer");
      return { summary: "ok", changes };
    });
    expect((await request()).status).toBe(409);
    expect(await readFile(file, "utf8")).toBe("newer");
  });
  it("never returns a partial edit or provider diagnostics", async () => {
    suggestEdit.mockResolvedValueOnce({
      summary: "ok",
      changes: [...changes, { target: "pop", property: "cut", value: "1" }],
    });
    expect((await request()).status).toBe(422);
    suggestEdit.mockRejectedValueOnce(Error("secret from provider"));
    const response = await request();
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain("secret");
    expect(await readFile(file, "utf8")).toBe(html);
  });
  it("opens an independent copy without session files", async () => {
    await mkdir(join(project, ".hyperframes"));
    await writeFile(join(project, ".hyperframes", "agent-handoff.json"), "private");
    await writeFile(join(project, "asset.wav"), "wave");
    const runRaw = vi.fn().mockResolvedValue({ exitCode: 0, stdout: '{"opened":true}' });
    const { projectDir } = await openDesktop(project, { runRaw } as never);
    expect(await readFile(join(projectDir, "asset.wav"), "utf8")).toBe("wave");
    await expect(
      readFile(join(projectDir, ".hyperframes", "agent-handoff.json")),
    ).rejects.toThrow();
    await writeFile(join(projectDir, "index.html"), "changed");
    expect(await readFile(file, "utf8")).toBe(html);
  });
});
