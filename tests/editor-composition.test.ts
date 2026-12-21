import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { compositionContext, compositionReply } from "../src/editor/composition.js";
import { handleEditor } from "../src/editor/server.js";
import { attr, parseSource } from "../src/editor/source.js";
import { captions, savedCaptions } from "../src/editor/captions.js";
import { generateSfxWavBuffer } from "../src/media/sfx.js";
import { probeMediaDurationSec } from "../src/media/voice.js";
import { writeSubtitleSidecars } from "../src/publish/subtitles.js";
import type { StudioConfig, StudioDirector } from "../src/types/core.js";

const lines = [
  "<!doctype html><html><head><style>.clip{position:absolute}</style></head><body>",
  '<div id="root" data-composition-id="main" data-start="0" data-width="1920" data-height="1080" data-fps="30" data-duration="6">',
  '<video class="clip" data-hf-id="hf-01" src="assets/night.mp4" data-start="0" data-duration="4" data-track-index="1" muted></video>',
  '<h1 id="out" class="clip" data-start="4" data-duration="2" data-track-index="3">Bye</h1>',
  "</div>",
  '<script src="assets/vendor/gsap.min.js"></script>',
  "<script>(function () {",
  "const TOTAL_DURATION = 6;",
  "const tl = gsap.timeline({ paused: true });",
  "tl.to({p:0},{p:1,duration:TOTAL_DURATION},0);",
  'tl.fromTo("#out", {opacity:0}, {opacity:1, duration:0.2}, 4);',
  "window.__timelines = window.__timelines || {};",
  'window.__timelines["main"] = tl;',
  "})();</script></body></html>",
];
const html = lines.join("\r\n");
const change = (startLine: number, replacement: string, endLine = startLine) => ({
  startLine,
  endLine,
  replacement,
});
const insert = (line: number, value: string) => change(line, value, line - 1);
const title =
  '<div id="card" class="clip" data-start="4" data-duration="2" data-track-index="2" style="border:1px solid gold">Moonrise</div>';
const subtitle =
  '<p class="clip" data-aivis-subtitle data-start="4" data-duration="1.5" data-track-index="4">Go <b>now</b></p>';
const effect =
  '<audio id="pop" class="clip" src="sfx:ui_pop" data-start="4" data-duration="0.14" data-track-index="5"></audio>';
const summary = "Added a scene";
const none = { ttsProvider: "none" } as StudioConfig;
let dir: string, project: string, file: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "studio-composition-"));
  project = join(dir, "16x9");
  file = join(project, "index.html");
  await mkdir(join(project, "assets"), { recursive: true });
  await writeFile(file, html);
  await writeFile(join(project, "assets/night.mp4"), "fixture");
  await writeFile(join(dir, "other.wav"), "sibling");
  vi.stubEnv("TTS_PROVIDER", "none");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

async function request(suggestEdit: ReturnType<typeof vi.fn>, source = html) {
  const origin = "http://localhost:3002";
  return handleEditor(
    new Request(origin + "/api/aivis", {
      method: "POST",
      headers: { origin, "content-type": "application/json", "x-aivis-editor": "1" },
      body: JSON.stringify({
        action: "edit",
        scope: "composition",
        projectId: "16x9",
        playhead: 2.5,
        selection: "hf-01",
        messages: [],
        prompt: "Add a title scene before the closing shot.",
        revision: createHash("sha256").update(source).digest("hex"),
      }),
    }),
    project,
    "16x9",
    () => ({ suggestEdit }) as unknown as StudioDirector,
  );
}
describe("composition editing", () => {
  it("extends a cut and moves its outro with a new card, GSAP effect, caption and sound in one transaction", async () => {
    const edits = [
      change(2, lines[1]!.replace('duration="6"', 'duration="8"')),
      change(4, [title, subtitle, effect, lines[3]!.replace('start="4"', 'start="6"')].join("\n")),
      change(8, "const TOTAL_DURATION = 8;"),
      change(
        11,
        'tl.fromTo("#card",{scale:0.2},{scale:1,duration:0.3},4);\n' +
          lines[10]!.replace(", 4);", ", 6);"),
      ),
    ];
    const suggest = vi.fn().mockResolvedValue({ summary, edits, audio: [] });
    const response = await request(suggest);
    const result = await response.json();
    expect(result.error).toBeUndefined();
    const context = JSON.parse(suggest.mock.calls[0]![1]);
    expect(context).toMatchObject({
      selection: "hf-01",
      playhead: 2.5,
      assets: [{ path: "assets/night.mp4" }],
    });
    expect(context.index[1]).toEqual([2, lines[1]]);
    expect(context.audioOptions.voice).toBe("none");
    const after = parseSource(result.source);
    expect(after.duration).toBe(8);
    expect(after.motions.map((m) => [m.target, m.start])).toEqual([
      ["card", 4],
      ["out", 6],
    ]);
    expect(result.source).toContain(lines[2] + "\r\n" + title);
    expect(captions(after)[0]).toMatchObject({ text: "Go now", startSec: 4, endSec: 5.5 });
    const wav = attr(after.elements.find((el) => el.tagName === "audio")!, "src")!;
    expect(await readFile(join(project, wav))).toEqual(generateSfxWavBuffer("ui_pop"));
    expect(await readFile(file, "utf8")).toEqual(html);
    expect(await readFile(join(dir, "other.wav"), "utf8")).toBe("sibling");
  });
  it("can remove a scene and close its gap without losing manual code", async () => {
    const context = await compositionContext(project, parseSource(html), none);
    const plan = await context.prepare({
      summary,
      audio: [],
      edits: [
        change(2, lines[1]!.replace('duration="6"', 'duration="4"')),
        change(4, ""),
        change(8, "const TOTAL_DURATION = 4;"),
        change(11, ""),
      ],
    });
    const result = await plan.apply!();
    expect(result.source).not.toContain("out");
    expect(result.source).toContain(lines[2]);
    expect(result.source).toContain(lines[12]);
  });
  it("reorders a shader scene graph with a different transition", async () => {
    const scenes = '<div id="a"></div><div id="b"></div>';
    const graph =
      'HyperShader.init({scenes:["b","a"],transitions:[{time:3,duration:0.4,shader:"glitch"}],timeline:tl});';
    const context = await compositionContext(project, parseSource(html), none);
    const edit = (value: string) =>
      context.prepare({ summary, audio: [], edits: [insert(3, scenes), insert(12, value)] });
    const plan = await edit(graph);
    expect((await plan.apply!()).source).toContain(graph);
    await expect(edit(graph.replace('"a"', '"deleted"'))).rejects.toThrow(/scenes/);
    await expect(edit(graph.replace('"glitch"', '"bad"'))).rejects.toThrow(/shader/);
  });
  it("repairs once against the original and refuses stale answers before generating media", async () => {
    const suggest = vi
      .fn()
      .mockResolvedValueOnce({ summary, edits: [change(4, "")], audio: [] })
      .mockImplementationOnce(async () => {
        await writeFile(file, "more recent edit");
        return { summary, edits: [insert(4, effect)], audio: [] };
      });
    expect((await request(suggest)).status).toBe(409);
    expect(JSON.parse(suggest.mock.calls[1]![1]).correction).toMatch(/GSAP/);
    expect(await readdir(join(project, "assets"))).toEqual(["night.mp4"]);
    expect(await readFile(file, "utf8")).toBe("more recent edit");
  });
  it("runs the bundled HyperFrames linter before audio generation and allows existing findings", async () => {
    const error = { code: "bad_track", severity: "error", message: "Invalid audio track." };
    const lint = vi
      .fn()
      .mockResolvedValueOnce({ findings: [error] })
      .mockResolvedValueOnce({ findings: [] });
    const context = await compositionContext(project, parseSource(html), none, undefined, lint);
    const result = { summary, edits: [insert(5, effect)], audio: [] };
    await expect(context.prepare(result)).rejects.toThrow(/bad_track/);
    expect(await readdir(join(project, "assets"))).toEqual(["night.mp4"]);
    expect(lint.mock.calls[0]![0]).toContain("assets/pending-0.wav");
    lint.mockResolvedValue({ findings: [error] });
    expect((await context.prepare(result)).apply).toBeDefined();
  });
  it("withholds private lines, embedded media, hidden files and linked folders", async () => {
    const original = html.replace(
      "<script>",
      '<!-- token="secret" -->\n<!-- data:image/png;base64,abc -->\n<script>',
    );
    await mkdir(join(project, ".history"));
    await writeFile(join(project, ".history/saved.mp4"), "private");
    await mkdir(join(dir, "external"));
    await writeFile(join(dir, "external/private.wav"), "private");
    await symlink(join(dir, "external"), join(project, "link"), "junction");
    const context = await compositionContext(project, parseSource(original), none);
    expect(context.describe({})).not.toMatch(/secret|base64|saved\.mp4|private\.wav/);
    expect(context.describe({})).toContain("[private line]");
    await expect(context.prepare({ summary, edits: [change(7, "")], audio: [] })).rejects.toThrow(
      /Private/,
    );
  });
  it("can edit a cut that already uses more files than fit in the director's asset list", async () => {
    const files = Array.from({ length: 257 }, (_, i) => "assets/" + i + ".png");
    await Promise.all(files.map((name) => writeFile(join(project, name), "fixture")));
    const images = files.map((name) => '<img src="' + name + '">').join("");
    const original = html.replace("Bye</h1>", "Bye</h1>" + images);
    const context = await compositionContext(project, parseSource(original), none);
    expect(JSON.parse(context.describe({})).assets.length).toBeLessThanOrEqual(256);
    const edit = { summary, edits: [insert(4, title)], audio: [] };
    const plan = await context.prepare(edit);
    expect((await plan.apply!()).source).toContain(images);
    await rm(join(project, files[0]!));
    await expect(context.prepare(edit)).rejects.toThrow(/Missing/);
  });
  it("rejects malformed or inconsistent source before any files or audio calls", async () => {
    const context = await compositionContext(project, parseSource(html), none);
    for (const edit of [
      change(4, ""),
      change(8, "const TOTAL_DURATION = 2;"),
      change(9, "tl.fromTo( ;"),
      change(13, 'window.__timelines["other"] = tl;'),
      change(3, lines[2]!.replace("night.mp4", "missing.mp4")),
      change(3, lines[2]!.replace("assets/night.mp4", "../other.wav")),
      change(3, lines[2]!.replace("assets/night.mp4", "https://example.com/a.mp4")),
      change(4, lines[3]!.replace('start="4"', 'start="6"')),
      insert(4, '<div id="out"></div>'),
      insert(4, '<div onclick="alert(1)"></div>'),
      insert(11, 'fetch("/api/aivis");'),
      insert(11, 'import("abc");'),
      insert(4, '<img src="assets/missing.jpg">'),
      change(90, ""),
      insert(5, effect.replace("ui_pop", "unknown")),
    ])
      await expect(context.prepare({ summary, edits: [edit], audio: [] })).rejects.toThrow();
    await expect(
      context.prepare({ summary, edits: [change(4, title), change(4, "")], audio: [] }),
    ).rejects.toThrow(/overlap/);
    expect(await readdir(join(project, "assets"))).toEqual(["night.mp4"]);
  });
});

describe("edited captions", () => {
  it("keeps a hand-authored sibling file when an edit clears only the open format", async () => {
    const sibling = join(dir, "subtitles_9x16.srt");
    await writeFile(sibling, "Keep these words.");
    await writeSubtitleSidecars({ publishDir: dir, words: [], edited16x9: [] });
    expect(await readFile(sibling, "utf8")).toBe("Keep these words.");
  });
  it("uses the saved format for publishing and clears stale sidecars after removal", async () => {
    const context = await compositionContext(project, parseSource(html), none);
    const add = await context.prepare({ summary, edits: [insert(5, subtitle)], audio: [] });
    const result = await add.apply!();
    await writeFile(file, result.source);
    const publishDir = join(dir, "publish");
    const options = {
      publishDir,
      words: [{ id: "abc", text: "Original", startSec: 1, endSec: 2 }],
    };
    const published = await writeSubtitleSidecars({
      ...options,
      edited16x9: await savedCaptions(project),
    });
    expect(await readFile(published.subtitles16x9SrtPath!, "utf8")).toContain("Go now");
    expect(await readFile(published.subtitles9x16SrtPath!, "utf8")).toContain("Original");
    expect(await readFile(published.subtitlesVttPath!, "utf8")).toContain(
      "00:00:04.000 --> 00:00:05.500",
    );
    const remove = await compositionContext(project, parseSource(result.source), none);
    const undo = await remove.prepare({ summary, edits: [change(5, "")], audio: [] });
    await writeFile(file, (await undo.apply!()).source);
    expect(await savedCaptions(project)).toEqual([]);
    const remaining = await writeSubtitleSidecars({
      ...options,
      edited16x9: await savedCaptions(project),
    });
    expect(remaining.subtitles16x9SrtPath).toBeUndefined();
    expect(await readdir(publishDir)).toEqual(["subtitles_9x16.srt"]);
  });
  it("reads edited animated words in display order", () => {
    const source = html
      .replace(
        "</div>",
        '<div id="g"><span id="word">Sun</span><span id="word2">set</span></div></div>',
      )
      .replace(
        "const tl",
        'var CAPTION_PAGES=[{id:"g",start:2,end:4,words:[{id:"word"},{id:"word2"}]}]; const tl',
      );
    expect(captions(parseSource(source))).toEqual([
      { startSec: 2, endSec: 4, text: "Sun set", index: 1 },
    ]);
  });
});

describe("generated audio", () => {
  const voice = { id: "line", kind: "voice", voiceId: "", text: "Just listen." } as const;
  const sound = { id: "waves", kind: "sound", voiceId: "", text: "Distant waves" } as const;
  const insertAudio = [
    insert(5, effect.replace("sfx:ui_pop", "generate:line").replace("0.14", "1.2")),
    insert(
      5,
      effect
        .replace("sfx:ui_pop", "generate:waves")
        .replace("0.14", "1")
        .replace("pop", "waves")
        .replace('index="5"', 'index="6"'),
    ),
  ];
  const eleven = {
    ttsProvider: "elevenlabs",
    elevenlabsApiKey: "test-secret",
    elevenlabsVoiceId: "fixture",
  } as StudioConfig;
  afterEach(() => vi.unstubAllGlobals());
  it("keeps narration in each planned slot and retains the full recording", async () => {
    const sample = generateSfxWavBuffer("riser_tension");
    const provider = vi
      .fn()
      .mockResolvedValue(Response.json({ audio_base64: sample.toString("base64") }));
    vi.stubGlobal("fetch", provider);
    const context = await compositionContext(project, parseSource(html), eleven);
    const plan = await context.prepare({
      summary,
      edits: [
        insert(
          5,
          [
            '<audio id="first" class="clip" src="generate:line" data-start="3" data-duration="1" data-track-index="5"></audio>',
            '<audio id="next" class="clip" src="generate:line" data-start="4" data-duration="1.5" data-track-index="5"></audio>',
          ].join("\n"),
        ),
      ],
      audio: [voice],
    });
    const result = await plan.apply!();
    const clips = parseSource(result.source).elements.filter((el) => el.tagName === "audio");
    expect(clips.map((el) => [attr(el, "data-start"), attr(el, "data-duration")])).toEqual([
      ["3", "1"],
      ["4", "1.2"],
    ]);
    expect(result.summary).toMatch(/trimmed.*narration.*3s/i);
    expect(result.summary).not.toContain("4s");
    expect(provider).toHaveBeenCalledTimes(1);
    const src = attr(clips[0]!, "src")!;
    expect(attr(clips[1]!, "src")).toBe(src);
    expect(await probeMediaDurationSec(join(project, src))).toBeCloseTo(1.2);
  });
  it("turns narration and an effect into project files without a second approval or repeated generation", async () => {
    const sample = generateSfxWavBuffer("whoosh_heavy");
    const provider = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ audio_base64: sample.toString("base64") }))
      .mockResolvedValueOnce(new Response(sample));
    vi.stubGlobal("fetch", provider);
    vi.stubEnv("TTS_PROVIDER", "elevenlabs");
    vi.stubEnv("ELEVENLABS_API_KEY", "test-secret");
    const suggest = vi
      .fn()
      .mockResolvedValue({ summary, edits: insertAudio, audio: [voice, sound] });
    const response = await request(suggest);
    const result = await response.json();
    expect(result.error).toBeUndefined();
    expect(provider).toHaveBeenCalledTimes(2);
    expect(provider.mock.calls[0]![0]).toContain("text-to-speech/");
    expect(provider.mock.calls[1]![0]).toContain("sound-generation");
    expect(JSON.parse(provider.mock.calls[1]![1].body)).toEqual({
      duration_seconds: 1,
      text: sound.text,
    });
    expect(JSON.stringify(suggest.mock.calls)).not.toContain("test-secret");
    expect(result.source).not.toContain("generate:");
    const clips = parseSource(result.source).elements.filter((el) => el.tagName === "audio");
    expect(clips.map((el) => attr(el, "data-duration"))).toEqual(["0.55", "0.55"]);
    for (const clip of clips)
      expect((await readFile(join(project, attr(clip, "src")!))).length).toBeGreaterThan(0);
    expect(await readFile(file, "utf8")).toBe(html);
  });
  it("rejects unreferenced jobs, disabled providers, path injection and excessive requests before generation", async () => {
    const provider = vi.fn();
    vi.stubGlobal("fetch", provider);
    const context = await compositionContext(project, parseSource(html), eleven);
    await expect(
      context.prepare({ summary, edits: [insert(5, title)], audio: [voice] }),
    ).rejects.toThrow(/Unused/);
    const disabled = await compositionContext(project, parseSource(html), none);
    await expect(
      disabled.prepare({ summary, edits: insertAudio, audio: [voice, sound] }),
    ).rejects.toThrow(/Configure/);
    expect(
      compositionReply.safeParse({
        summary,
        edits: insertAudio,
        audio: [{ ...voice, id: "../file" }],
      }).success,
    ).toBe(false);
    expect(
      compositionReply.safeParse({ summary, edits: insertAudio, audio: Array(13).fill(voice) })
        .success,
    ).toBe(false);
    expect(provider).not.toHaveBeenCalled();
  });
  it("keeps the original source and never retries a failed provider call", async () => {
    const provider = vi
      .fn()
      .mockResolvedValue(new Response("sensitive provider text", { status: 402 }));
    vi.stubGlobal("fetch", provider);
    vi.stubEnv("TTS_PROVIDER", "elevenlabs");
    vi.stubEnv("ELEVENLABS_API_KEY", "test-secret");
    const suggest = vi
      .fn()
      .mockResolvedValue({ summary, edits: insertAudio, audio: [voice, sound] });
    const response = await request(suggest);
    expect(response.status).toBe(422);
    expect(await response.text()).not.toContain("sensitive");
    expect(provider).toHaveBeenCalledTimes(1);
    expect(suggest).toHaveBeenCalledTimes(1);
    expect(await readFile(file, "utf8")).toBe(html);
  });
});
