import path from "node:path";
import { fileURLToPath } from "node:url";
import { statSync } from "node:fs";
import { ensureBundledSfxAssets, SFX_KINDS, SFX_SPECS } from "../src/media/sfx.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");
const sfxDir = path.join(repoRoot, "assets", "sfx");

async function main(): Promise<void> {
  const paths = await ensureBundledSfxAssets(sfxDir, { overwrite: true });
  console.log(`Generated ${SFX_KINDS.length} stereo 48kHz 16-bit PCM SFX assets in ${sfxDir}:`);
  for (const kind of SFX_KINDS) {
    const filePath = paths[kind];
    const bytes = statSync(filePath).size;
    const spec = SFX_SPECS[kind];
    console.log(
      `  - ${spec.filename.padEnd(20)} ${spec.durationSec.toFixed(2)}s  (${bytes.toLocaleString()} bytes)  ${spec.description}`,
    );
  }
}

main().catch((err: unknown) => {
  console.error("Failed to generate SFX assets:", err);
  process.exit(1);
});
