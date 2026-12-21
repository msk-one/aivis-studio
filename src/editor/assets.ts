import { lstat, readdir } from "node:fs/promises";
import { extname, join } from "node:path";
import { runFfprobe } from "../media/voice.js";

export type Asset = {
  path: string;
  kind: "video" | "image" | "audio" | "font";
  seconds?: number;
};

const types = {
  video: /\.(?:mp4|mov|m4v|webm|mkv|avi)$/i,
  audio: /\.(?:wav|mp3|m4a|aac|ogg|flac|opus)$/i,
  image: /\.(?:webp|png|jpe?g|gif|avif|svg)$/i,
  font: /\.(?:woff2?|otf|ttf)$/i,
};

export function mediaKind(path: string) {
  const extension = extname(path);
  return (Object.keys(types) as Asset["kind"][]).find((kind) => types[kind].test(extension));
}

export function localPath(value: string) {
  const relative = value.replace(/^\.\//, "");
  if (
    !relative ||
    /[\\:%?#\0-\x1f]/.test(relative) ||
    relative.split("/").some((part) => !part || part.startsWith("."))
  ) {
    throw Error("Choose a local file from this project.");
  }
  return relative;
}

export async function assetFile(root: string, name: string) {
  const parts = localPath(name).split("/");
  let path = root;
  for (const [index, part] of parts.entries()) {
    path = join(path, part);
    const stat = await lstat(path).catch(() => undefined);
    if (!stat || !(index === parts.length - 1 ? stat.isFile() : stat.isDirectory())) {
      throw Error("Missing or linked project asset: " + name);
    }
  }
  return path;
}

// Only share project-relative media names and durations. Never read project metadata,
// render directories, linked folders or files from a sibling aspect ratio.
export async function mediaLibrary(root: string): Promise<Asset[]> {
  const assets: Asset[] = [];
  let scanned = 0;
  async function visit(dir: string, prefix: string, depth: number) {
    for (const file of await readdir(dir, { withFileTypes: true })) {
      if (++scanned > 4096 || assets.length >= 256) return;
      if (file.name.startsWith(".") || /[\\:%?#\0-\x1f]/.test(file.name)) continue;
      const path = prefix + file.name;
      if (
        file.isDirectory() &&
        depth < 8 &&
        !["renders", "node_modules", "vendor", "handoffs", "publish"].includes(file.name)
      ) {
        await visit(join(dir, file.name), path + "/", depth + 1);
      } else if (file.isFile()) {
        const kind = mediaKind(file.name);
        if (kind) assets.push({ kind, path });
      }
    }
  }
  await visit(root, "", 0);
  const timed = assets.filter((a) => a.kind === "video" || a.kind === "audio").slice(0, 96);
  async function probe() {
    for (let item = timed.pop(); item; item = timed.pop()) {
      try {
        const { stdout } = await runFfprobe(
          [
            "-v",
            "error",
            "-protocol_whitelist",
            "file",
            "-format_whitelist",
            "mov,matroska,avi,wav,mp3,flac,ogg,aac",
            "-show_entries",
            "format=duration",
            "-of",
            "csv=p=0",
            await assetFile(root, item.path),
          ],
          3000,
        );
        const seconds = Number(stdout.trim());
        if (Number.isFinite(seconds) && seconds > 0) item.seconds = +seconds.toFixed(3);
      } catch {
        // A missing duration does not exclude an asset that the browser can play.
      }
    }
  }
  await Promise.all([probe(), probe(), probe(), probe()]);
  return assets;
}
