import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { SubtitleCue } from "../publish/subtitles.js";
import { attr, attribute, parseSource, replace, type Element, type Project } from "./source.js";

const marker = "data-aivis-subtitles";
const word = z.object({ id: z.string() });
const pages = z.array(
  z.object({
    id: z.string(),
    start: z.number(),
    end: z.number(),
    words: z.array(word),
  }),
);

function text(el: Element): string {
  return el.childNodes
    .map((n) =>
      "value" in n ? n.value : "tagName" in n ? (n.tagName === "br" ? " " : text(n)) : "",
    )
    .join("");
}

export function captions(project: Project): SubtitleCue[] {
  const cues: SubtitleCue[] = [];
  function add(startSec: number, endSec: number, value: string) {
    const text = value.replace(/\s+/g, " ").trim();
    if (!text || !(startSec >= 0 && endSec > startSec && endSec <= project.duration + 0.01))
      throw Error("Give each subtitle text and a time range inside the composition.");
    cues.push({ startSec, endSec, text, index: 0 });
  }
  const elements = new Map(project.elements.map((el) => [attr(el, "id"), el]));
  const data = pages.safeParse(project.data.get("CAPTION_PAGES")?.value ?? []);
  if (!data.success) throw Error("Check CAPTION_PAGES and its word timings.");
  for (const page of data.data) {
    if (!elements.has(page.id)) throw Error("Missing caption group " + page.id);
    add(
      page.start,
      page.end,
      page.words
        .map(({ id }) => {
          const el = elements.get(id);
          if (!el) throw Error("Missing caption word " + id);
          return text(el);
        })
        .join(" "),
    );
  }
  for (const el of project.elements) {
    if (attr(el, "data-aivis-subtitle") === undefined) continue;
    const start = Number(attr(el, "data-start"));
    add(start, start + Number(attr(el, "data-duration")), text(el));
  }
  return cues.sort((a, b) => a.startSec - b.startSec).map((cue, i) => ({ ...cue, index: i + 1 }));
}

// An explicit empty track means "remove subtitles". Without the marker an older
// project may still rely on its original, unburned transcript in studio_state.json.
export function markEditedCaptions(before: Project, after: Project) {
  const changed = JSON.stringify(captions(before)) !== JSON.stringify(captions(after));
  if (
    (!changed && attr(before.root, marker) === undefined) ||
    attr(after.root, marker) === "edited"
  )
    return after;
  return parseSource(replace(after.html, [attribute(after.root, marker, "edited")]));
}

export async function savedCaptions(projectDir: string) {
  const html = await readFile(join(projectDir, "index.html"), "utf8").catch((err) => {
    if (err.code === "ENOENT") return "";
    throw err;
  });
  if (!html.includes(marker)) return undefined;
  const project = parseSource(html);
  return attr(project.root, marker) === "edited" ? captions(project) : undefined;
}
