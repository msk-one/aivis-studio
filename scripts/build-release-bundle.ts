#!/usr/bin/env tsx
/**
 * Builds a turnkey, portable GitHub Release bundle for AIVIS Studio containing:
 *  - Pre-compiled `aivis-studio` CLI (`dist/`, offline vendor assets, CC0 SFX, starter brand kits, skills)
 *  - Pre-built open-source HyperFrames CLI + Visual Browser Studio Editor (`submodules/hyperframes/packages/cli/{bin,dist}`)
 *    with workspace-only `devDependencies` stripped so end users need ZERO Bun
 *  - Bundled Part 1 `aivis` source + `uv.lock` (`submodules/aivis/`)
 *  - Cross-platform launchers (`bin/aivis-studio`, `bin/aivis-studio.cmd`, `bin/aivis-studio.ps1`)
 *  - Archives (`aivis-studio-v<ver>-bundle.tar.gz`, `aivis-studio-v<ver>-bundle.zip`), installers, and `SHA256SUMS.txt`
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureBundledSfxAssets } from "../src/media/index.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const SKIP_AIVIS_SEGMENTS = new Set([
  ".git",
  ".venv",
  ".aivis_cache",
  ".pytest_cache",
  ".ruff_cache",
  "__pycache__",
  "runs",
  "tests",
  "aivis.env",
  ".env",
]);

function sha256File(filePath: string): string {
  const hash = createHash("sha256");
  hash.update(readFileSync(filePath));
  return hash.digest("hex");
}

function copyFilteredAivisSubmodule(srcDir: string, destDir: string): void {
  const allowEntries = [
    "pyproject.toml",
    "uv.lock",
    "README.md",
    "LICENSE",
    ".env.example",
    "src",
    "skills",
  ];
  mkdirSync(destDir, { recursive: true });
  for (const entry of allowEntries) {
    const src = path.join(srcDir, entry);
    if (!existsSync(src)) continue;
    cpSync(src, path.join(destDir, entry), {
      recursive: true,
      force: true,
      filter: (candidate) => {
        const base = path.basename(candidate);
        if (SKIP_AIVIS_SEGMENTS.has(base)) return false;
        if (base.endsWith(".pyc") || base.endsWith(".pyo")) return false;
        return true;
      },
    });
  }
}

function writeCleanHyperframesCliPackageJson(srcPkgPath: string, destPkgPath: string): void {
  const raw = JSON.parse(readFileSync(srcPkgPath, "utf8")) as Record<string, unknown>;
  const cleaned: Record<string, unknown> = {
    name: raw.name ?? "@hyperframes/cli",
    version: raw.version ?? "0.10.46",
    description: raw.description,
    license: raw.license ?? "Apache-2.0",
    type: raw.type ?? "module",
    bin: raw.bin,
    exports: raw.exports,
    engines: raw.engines,
    dependencies: raw.dependencies ?? {},
    ...(raw.optionalDependencies ? { optionalDependencies: raw.optionalDependencies } : {}),
  };
  writeFileSync(destPkgPath, `${JSON.stringify(cleaned, null, 2)}\n`, "utf8");
}

function writeCleanRootPackageJson(srcPkgPath: string, destPkgPath: string): void {
  const raw = JSON.parse(readFileSync(srcPkgPath, "utf8")) as Record<string, unknown>;
  const scripts = { ...((raw.scripts as Record<string, string>) ?? {}) };
  // Keep runtime scripts cleanly available in packaged installs
  const cleaned: Record<string, unknown> = {
    ...raw,
    scripts: {
      start: scripts.start ?? "node dist/cli.js",
      doctor: "node dist/cli.js doctor",
      setup: "node dist/cli.js setup",
    },
  };
  writeFileSync(destPkgPath, `${JSON.stringify(cleaned, null, 2)}\n`, "utf8");
}

function createZipArchive(releaseDir: string, folderName: string, zipPath: string): void {
  if (process.platform === "win32") {
    try {
      execFileSync("tar", ["-a", "-cf", zipPath, "-C", releaseDir, folderName], {
        stdio: "inherit",
        windowsHide: true,
      });
      return;
    } catch {
      // Fall back to PowerShell Compress-Archive if bsdtar -a fails
      execFileSync(
        "powershell",
        [
          "-NoProfile",
          "-Command",
          `Compress-Archive -Path "${path.join(releaseDir, folderName)}" -DestinationPath "${zipPath}" -Force`,
        ],
        { stdio: "inherit", windowsHide: true },
      );
      return;
    }
  }
  execFileSync("zip", ["-rq", zipPath, folderName], {
    cwd: releaseDir,
    stdio: "inherit",
  });
}

async function main(): Promise<void> {
  const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as {
    version: string;
  };
  const version = pkg.version;
  const distCliPath = path.join(REPO_ROOT, "dist", "cli.js");
  if (!existsSync(distCliPath)) {
    throw new Error('dist/cli.js not found. Run "npm run build" before packaging a release.');
  }

  const hfCliDir = path.join(REPO_ROOT, "submodules", "hyperframes", "packages", "cli");
  const hfDistCli = path.join(hfCliDir, "dist", "cli.js");
  const hfStudioHtml = path.join(hfCliDir, "dist", "studio", "index.html");
  if (!existsSync(hfDistCli)) {
    throw new Error(
      'submodules/hyperframes CLI is not built (missing packages/cli/dist/cli.js). Run "npm run setup:hyperframes" first.',
    );
  }
  if (!existsSync(hfStudioHtml)) {
    throw new Error(
      'submodules/hyperframes Visual Studio UI is missing (expected packages/cli/dist/studio/index.html). Run "npm run setup:hyperframes" first.',
    );
  }

  const aivisDir = path.join(REPO_ROOT, "submodules", "aivis");
  if (!existsSync(path.join(aivisDir, "pyproject.toml"))) {
    throw new Error("submodules/aivis is missing. Run git submodule update --init --recursive.");
  }

  await ensureBundledSfxAssets(path.join(REPO_ROOT, "assets", "sfx"));

  const releaseDir = path.join(REPO_ROOT, "release");
  const folderName = `aivis-studio-v${version}`;
  const stageDir = path.join(releaseDir, folderName);

  rmSync(releaseDir, { recursive: true, force: true });
  mkdirSync(stageDir, { recursive: true });

  // 1. Copy compiled aivis-studio runtime & static assets
  const rootEntries = [
    "dist",
    "assets",
    "examples",
    "skills",
    "docs",
    "package-lock.json",
    ".env.example",
    "README.md",
    "LICENSE",
    "SECURITY.md",
    "CONTRIBUTING.md",
  ];
  for (const entry of rootEntries) {
    const src = path.join(REPO_ROOT, entry);
    if (!existsSync(src)) continue;
    cpSync(src, path.join(stageDir, entry), { recursive: true, force: true });
  }
  writeCleanRootPackageJson(
    path.join(REPO_ROOT, "package.json"),
    path.join(stageDir, "package.json"),
  );

  // 2. Write cross-platform CLI shims in bin/
  const binDir = path.join(stageDir, "bin");
  mkdirSync(binDir, { recursive: true });
  writeFileSync(
    path.join(binDir, "aivis-studio.cmd"),
    '@echo off\r\nnode "%~dp0..\\dist\\cli.js" %*\r\n',
    "utf8",
  );
  writeFileSync(
    path.join(binDir, "aivis-studio.ps1"),
    '& node "$PSScriptRoot\\..\\dist\\cli.js" @args\r\nexit $LASTEXITCODE\r\n',
    "utf8",
  );
  const posixBin = path.join(binDir, "aivis-studio");
  writeFileSync(
    posixBin,
    '#!/usr/bin/env sh\nSCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"\nexec node "$SCRIPT_DIR/../dist/cli.js" "$@"\n',
    "utf8",
  );
  try {
    chmodSync(posixBin, 0o755);
  } catch {
    // ignore on Windows
  }

  // 3. Bundle pre-built open-source HyperFrames CLI + Visual Browser Studio Editor
  const stagedHfRoot = path.join(stageDir, "submodules", "hyperframes");
  const stagedHfCliDir = path.join(stagedHfRoot, "packages", "cli");
  mkdirSync(stagedHfCliDir, { recursive: true });
  cpSync(path.join(hfCliDir, "bin"), path.join(stagedHfCliDir, "bin"), {
    recursive: true,
    force: true,
  });
  cpSync(path.join(hfCliDir, "dist"), path.join(stagedHfCliDir, "dist"), {
    recursive: true,
    force: true,
  });
  writeCleanHyperframesCliPackageJson(
    path.join(hfCliDir, "package.json"),
    path.join(stagedHfCliDir, "package.json"),
  );
  const hfReverseSkill = path.join(
    REPO_ROOT,
    "submodules",
    "hyperframes",
    "skills",
    "reverse-any-video",
  );
  if (existsSync(hfReverseSkill)) {
    cpSync(hfReverseSkill, path.join(stagedHfRoot, "skills", "reverse-any-video"), {
      recursive: true,
      force: true,
    });
  }
  const hfLicense = path.join(REPO_ROOT, "submodules", "hyperframes", "LICENSE");
  if (existsSync(hfLicense)) {
    copyFileSync(hfLicense, path.join(stagedHfRoot, "LICENSE"));
  }

  // 4. Bundle Part 1 AIVIS (submodules/aivis)
  copyFilteredAivisSubmodule(aivisDir, path.join(stageDir, "submodules", "aivis"));

  // 5. Build .tar.gz and .zip archives + copy installers + write SHA256SUMS.txt
  const tarGzName = `aivis-studio-v${version}-bundle.tar.gz`;
  const zipName = `aivis-studio-v${version}-bundle.zip`;
  const tarGzPath = path.join(releaseDir, tarGzName);
  const zipPath = path.join(releaseDir, zipName);

  execFileSync("tar", ["-czf", tarGzPath, "-C", releaseDir, folderName], {
    stdio: "inherit",
    windowsHide: true,
  });
  createZipArchive(releaseDir, folderName, zipPath);

  const installPs1Dest = path.join(releaseDir, "install.ps1");
  const installShDest = path.join(releaseDir, "install.sh");
  copyFileSync(path.join(REPO_ROOT, "scripts", "install.ps1"), installPs1Dest);
  copyFileSync(path.join(REPO_ROOT, "scripts", "install.sh"), installShDest);

  const artifacts = [tarGzName, zipName, "install.ps1", "install.sh"];
  const checksumLines = artifacts.map(
    (name) => `${sha256File(path.join(releaseDir, name))}  ${name}`,
  );
  writeFileSync(path.join(releaseDir, "SHA256SUMS.txt"), `${checksumLines.join("\n")}\n`, "utf8");

  console.log(`\nRelease bundle ready in ${releaseDir}:`);
  for (const name of [...artifacts, "SHA256SUMS.txt"]) {
    console.log(`  - ${name}`);
  }
}

await main();
