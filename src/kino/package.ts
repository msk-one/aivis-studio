import { createHash } from "node:crypto";
import { basename, extname, join, resolve } from "node:path";
import { copyFile, lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { z } from "zod";
import { handoffDirectory, readProject } from "../editor/desktop.js";
import { compileKino } from "./compile.js";

const positive = z.number().int().positive();
const manifestSchema = z.strictObject({
  version: z.literal(1),
  name: z.string().min(1).max(120),
  width: positive.max(16384),
  height: positive.max(16384),
  fps: z.number().positive().max(240),
  total: positive,
  revision: z.string().regex(/^[0-9a-f]{64}$/),
  media: z.array(
    z.strictObject({ id: z.string().regex(/^aivis-\d+$/), file: z.string(), original: z.string() }),
  ),
  layers: z
    .array(
      z.strictObject({
        name: z.string(),
        from: z.number().int().nonnegative(),
        frames: positive,
        kind: z.string(),
      }),
    )
    .min(1),
  warnings: z.array(z.string()),
});
export type Manifest = z.infer<typeof manifestSchema>;
const extension =
  /^\.(mp4|m4v|mov|mkv|webm|avi|mp3|m4a|wav|aac|flac|ogg|opus|png|jpe?g|webp|gif|svg|avif|woff2?|ttf|otf)$/i;

// A project may refer to third-party resources. Never upload arbitrary URLs,
// paths outside the project, or links that point outside the package.
async function regular(base: string, relative: string) {
  const parts = relative.split("/");
  if (parts.some((part) => !part || part.startsWith(".") || /[\\:\0]/.test(part)))
    throw Error("Invalid Kino file path: " + relative);
  let file = base;
  for (const [i, part] of parts.entries()) {
    file = join(file, part);
    const stat = await lstat(file).catch(() => null);
    if (!stat || !(i === parts.length - 1 ? stat.isFile() : stat.isDirectory()))
      throw Error("Missing or linked Kino file: " + relative);
  }
  return file;
}

async function captionFile(project: string) {
  const file = join(project, "caption-overrides.json");
  const stat = await lstat(file).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== "ENOENT") throw err;
    return null;
  });
  if (!stat) return "[]";
  if (!stat.isFile()) throw Error("Caption overrides must be a local file.");
  return readFile(file, "utf8");
}
export async function exportKino(project: string, expected?: string) {
  project = resolve(project);
  const html = await readProject(project);
  if (expected !== undefined && html !== expected)
    throw Error("The project changed. Retry the export.");
  const captions = await captionFile(project);
  const { source, media, ...cut } = compileKino(html, JSON.parse(captions));
  const files = [];
  for (const [raw, id] of media) {
    const original = raw.replace(/^\.\//, "");
    const ext = extname(original);
    if (!extension.test(ext)) throw Error("Unsupported Kino media: " + original);
    const path = await regular(project, original);
    files.push({ path, entry: { id, file: "media/" + id + ext, original } });
  }
  const run = basename(resolve(project, "../.."));
  const manifest = manifestSchema.parse({
    version: 1,
    name: `${run} • ${basename(project)}`.slice(0, 120),
    ...cut,
    revision: createHash("sha256").update(html).update(captions).digest("hex"),
    media: files.map((f) => f.entry),
  });
  const dir = await handoffDirectory(project, "kino");
  await mkdir(join(dir, "media"));
  for (const { path, entry } of files) await copyFile(path, join(dir, entry.file));
  if ((await readProject(project)) !== html || (await captionFile(project)) !== captions)
    throw Error("Project changed during export. Retry the handoff.");
  await writeFile(join(dir, "App.tsx"), source);
  // The manifest is the completion marker. Never open a partially copied export.
  await writeFile(join(dir, "kino.json"), JSON.stringify(manifest, null, 2) + "\n");
  return { dir, manifest };
}

export async function readKinoPackage(dir: string) {
  dir = resolve(dir);
  const manifest = manifestSchema.parse(
    JSON.parse(await readFile(await regular(dir, "kino.json"), "utf8")),
  );
  const source = await readFile(await regular(dir, "App.tsx"), "utf8");
  const files = new Map<string, string>();
  for (const { id, file } of manifest.media) {
    if (
      files.has(id) ||
      !extension.test(extname(file)) ||
      file !== "media/" + id + extname(file) ||
      !source.includes('"kino:' + id + '"')
    )
      throw Error("Invalid Kino media mapping: " + id);
    files.set(id, await regular(dir, file));
  }
  return { manifest, source, files };
}

export async function kinoRevision(project: string, html: string) {
  return createHash("sha256")
    .update(html)
    .update(await captionFile(project))
    .digest("hex");
}
