import { basename, join, resolve, isAbsolute } from "node:path";
import { lstat, readFile, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { connectKino, type KinoCall } from "./client.js";
import { readKinoPackage, type Manifest } from "./package.js";

const identifier = z.string().regex(/^[\w-]+$/);
const project = z.object({ projectId: identifier, url: z.string() });
const mounted = project.extend({ mountDir: z.string() });
const mediaResult = z.object({
  media: z.array(z.object({ absolutePath: z.string(), mediaId: identifier })),
});
const timeline = z.object({
  clips: z.array(
    z.object({
      start: z.object({ frames: z.number() }),
      duration: z.object({ frames: z.number() }),
    }),
  ),
});

export function sameTiming(m: Manifest, result: unknown) {
  const { clips } = timeline.parse(result);
  const actual = clips.map((c) => c.start.frames + "/" + c.duration.frames).sort();
  const expected = m.layers.map((l) => l.from + "/" + l.frames).sort();
  return actual.length === expected.length && actual.every((v, i) => v === expected[i]);
}

export async function openKino(dir: string, connect = connectKino) {
  const { manifest, files, source } = await readKinoPackage(dir);
  const call = await connect();
  const { width, height, fps, name } = manifest;
  const { projectId } = project.parse(
    await call("createProject", { projectName: name, width, height, fps, focus: true }),
  );
  const info = mounted.parse(
    await call("openProject", { targetProjectId: projectId, focus: true }),
  );
  const mount = info.mountDir;
  const entry = join(mount, "App.tsx");
  if (
    info.projectId !== projectId ||
    !isAbsolute(mount) ||
    basename(mount) !== projectId ||
    !(await lstat(mount)).isDirectory()
  )
    throw Error("Kino did not mount the new project.");
  const empty = async () =>
    (await lstat(entry)).isFile() && !(await readFile(entry, "utf8")).trim();
  if (!(await empty())) throw Error("Kino opened a nonempty project. No files changed.");
  const ids = await importMedia(call, name, files);
  const app = source.replace(/(src=|url: )"kino:(aivis-\d+)"/g, (_, prefix: string, id: string) => {
    const mediaId = ids.get(id);
    if (!mediaId) throw Error("Missing Kino media: " + id);
    return prefix + '"kino:' + mediaId + '"';
  });
  if (!(await empty()))
    throw Error("The new Kino project changed during import. Its edits were preserved.");
  await writeFile(entry, app);
  // The mount syncs asynchronously. Require an actual analyzed timeline
  // before reporting success. Never retry a create, upload or file write.
  let reason = "The imported clip times do not match the saved cut.";
  for (let i = 0; i < 12; i++) {
    await sleep(i ? 1000 : 450);
    try {
      const state = await call("timelineGet", { projectId, requireRuntimeAnalysis: true });
      if (sameTiming(manifest, state)) return { projectId, url: info.url, manifest };
    } catch (err) {
      if (err instanceof Error) reason = err.message;
    }
  }
  throw Error(`Kino created project ${projectId}, but could not verify the timeline. ${reason}`);
}

async function importMedia(call: KinoCall, name: string, files: Map<string, string>) {
  const ids = new Map<string, string>();
  const entries = [...files];
  for (let i = 0; i < entries.length; i += 100) {
    const batch = entries.slice(i, i + 100);
    const sources = batch.map(([, absolutePath]) => ({
      type: "localFile",
      absolutePath,
      uploadOriginal: false,
    }));
    const { media } = mediaResult.parse(await call("addMediaToKino", { sources, binName: name }));
    for (const [id, path] of batch) {
      const item = media.find((m) => resolve(m.absolutePath) === path);
      if (!item)
        throw Error("Kino could not import " + basename(path) + ". The local package is intact.");
      ids.set(id, item.mediaId);
    }
  }
  return ids;
}
