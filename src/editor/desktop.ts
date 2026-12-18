import { basename, dirname, join } from "node:path";
import { cp, lstat, mkdir, mkdtemp, readFile } from "node:fs/promises";
import { extractJsonPayload, type HyperFramesRunner } from "../hyperframes/index.js";

export async function readProject(dir: string) {
  const file = join(dir, "index.html");
  if (!(await lstat(file)).isFile() || (await lstat(dir)).isSymbolicLink()) {
    throw Error("Open a local project with a regular index.html file.");
  }
  return readFile(file, "utf8");
}

export async function handoffDirectory(project: string, prefix: string) {
  const parent = dirname(project);
  const base = join(basename(parent) === "projects" ? dirname(parent) : parent, "handoffs");
  await mkdir(base, { recursive: true });
  if (!(await lstat(base)).isDirectory()) throw Error("Choose a local handoffs directory.");
  return mkdtemp(join(base, prefix + "-" + basename(project) + "-"));
}

/** Desktop owns an independent copy. Leave history, sessions and render caches behind. */
export async function openDesktop(project: string, runner: HyperFramesRunner, expected?: string) {
  const before = await readProject(project);
  if (expected !== undefined && before !== expected)
    throw Error("Project changed. Retry the handoff.");
  const copy = await handoffDirectory(project, "hyperframes");
  await cp(project, copy, {
    recursive: true,
    async filter(file) {
      if (file === project) return true;
      const name = basename(file);
      if (name.startsWith(".") || name === "renders" || name.endsWith(".env")) return false;
      const stat = await lstat(file);
      if (!stat.isDirectory() && !stat.isFile())
        throw Error("Desktop copies require regular files.");
      return true;
    },
  });
  if ((await readProject(copy)) !== before || (await readProject(project)) !== before) {
    throw Error("Project changed during copy. Retry the handoff.");
  }
  const result = await runner.runRaw("open", [copy, "--json"], { timeoutMs: 30_000 });
  if (result.exitCode !== 0 || !extractJsonPayload<{ opened?: boolean }>(result.stdout)?.opened) {
    throw Error(`Could not open HyperFrames Desktop. The copy is ready at ${copy}.`);
  }
  return { openedWith: "desktop-app" as const, projectDir: copy };
}
