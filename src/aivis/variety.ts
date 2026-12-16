import type { CatalogClip } from "../types/core.js";

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function anchorQualityScore(clip: CatalogClip): number {
  const composite = Number.isFinite(clip.scores?.composite_score)
    ? clip.scores.composite_score
    : 0;
  const hook = Number.isFinite(clip.scores?.hook_strength_first_2s)
    ? clip.scores.hook_strength_first_2s
    : composite;
  return 0.55 * composite + 0.45 * hook;
}

function normalizeKey(raw: string | undefined | null, fallback: string): string {
  const cleaned = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return cleaned.length > 0 ? cleaned : fallback;
}

function compareDeterministicClipTieBreak(a: CatalogClip, b: CatalogClip): number {
  if (a.rank !== b.rank) return a.rank - b.rank;
  return a.clip_id.localeCompare(b.clip_id);
}

/**
 * Selects up to `limit` clips in deterministic, variety-balanced order:
 * - Anchor #1: highest `0.55 * composite_score + 0.45 * hook_strength_first_2s`.
 * - Picks 2..limit via Maximal Marginal Relevance (MMR):
 *   `0.45 * normQuality + 0.25 * creatorDiversityBonus(source_subfolder)
 *    + 0.15 * sourceFileDiversityBonus(source_file_id)
 *    + 0.15 * pacingAndTagNoveltyBonus(pacing_curve, editorial_hook_tags)`.
 * - Never drops clips when `clips.length <= limit`.
 */
export function selectVarietyBalancedClips(
  clips: CatalogClip[],
  limit: number,
): CatalogClip[] {
  const targetCount = Math.min(clips.length, Math.max(0, Math.floor(limit)));
  if (targetCount === 0) return [];
  if (clips.length === 1) return [clips[0]!];

  const remaining = [...clips];

  // Anchor #1: strongest opening hook + overall composite quality
  let bestAnchorIdx = 0;
  let bestAnchorScore = anchorQualityScore(remaining[0]!);
  for (let i = 1; i < remaining.length; i++) {
    const candidate = remaining[i]!;
    const score = anchorQualityScore(candidate);
    if (
      score > bestAnchorScore ||
      (score === bestAnchorScore &&
        compareDeterministicClipTieBreak(candidate, remaining[bestAnchorIdx]!) < 0)
    ) {
      bestAnchorIdx = i;
      bestAnchorScore = score;
    }
  }

  const selected: CatalogClip[] = [];
  const creatorCounts = new Map<string, number>();
  const sourceFileCounts = new Map<string, number>();
  const pacingCounts = new Map<string, number>();
  const seenTags = new Set<string>();

  const recordSelected = (clip: CatalogClip): void => {
    selected.push(clip);
    const creatorKey = normalizeKey(clip.source_subfolder, "__root__");
    creatorCounts.set(creatorKey, (creatorCounts.get(creatorKey) ?? 0) + 1);

    const fileKey = normalizeKey(
      clip.source_file_id || clip.source_filename,
      clip.clip_id.toLowerCase(),
    );
    sourceFileCounts.set(fileKey, (sourceFileCounts.get(fileKey) ?? 0) + 1);

    const pacingKey = normalizeKey(clip.pacing_curve, "");
    if (pacingKey) {
      pacingCounts.set(pacingKey, (pacingCounts.get(pacingKey) ?? 0) + 1);
    }

    for (const rawTag of clip.editorial_hook_tags ?? []) {
      const tag = rawTag.trim().toLowerCase();
      if (tag) seenTags.add(tag);
    }
  };

  recordSelected(remaining.splice(bestAnchorIdx, 1)[0]!);

  while (selected.length < targetCount && remaining.length > 0) {
    let bestIdx = 0;
    let bestMmr = Number.NEGATIVE_INFINITY;

    for (let i = 0; i < remaining.length; i++) {
      const clip = remaining[i]!;
      const normQuality = clamp01(anchorQualityScore(clip) / 100);

      const creatorKey = normalizeKey(clip.source_subfolder, "__root__");
      const creatorSeen = creatorCounts.get(creatorKey) ?? 0;
      const creatorDiversityBonus = creatorSeen === 0 ? 1.0 : 1 / (1 + 2 * creatorSeen);

      const fileKey = normalizeKey(
        clip.source_file_id || clip.source_filename,
        clip.clip_id.toLowerCase(),
      );
      const fileSeen = sourceFileCounts.get(fileKey) ?? 0;
      const sourceFileDiversityBonus = fileSeen === 0 ? 1.0 : 1 / (1 + 2 * fileSeen);

      const pacingKey = normalizeKey(clip.pacing_curve, "");
      const pacingSeen = pacingKey ? (pacingCounts.get(pacingKey) ?? 0) : 0;
      const pacingNovelty = pacingKey
        ? pacingSeen === 0
          ? 1.0
          : 1 / (1 + pacingSeen)
        : 0.5;

      const normalizedTags = Array.from(
        new Set(
          (clip.editorial_hook_tags ?? [])
            .map((t) => t.trim().toLowerCase())
            .filter(Boolean),
        ),
      );
      const tagNovelty =
        normalizedTags.length > 0
          ? normalizedTags.filter((t) => !seenTags.has(t)).length / normalizedTags.length
          : 0.5;

      const pacingAndTagNoveltyBonus = 0.4 * pacingNovelty + 0.6 * tagNovelty;

      const mmrScore =
        0.45 * normQuality +
        0.25 * creatorDiversityBonus +
        0.15 * sourceFileDiversityBonus +
        0.15 * pacingAndTagNoveltyBonus;

      if (
        mmrScore > bestMmr + 1e-9 ||
        (Math.abs(mmrScore - bestMmr) <= 1e-9 &&
          compareDeterministicClipTieBreak(clip, remaining[bestIdx]!) < 0)
      ) {
        bestMmr = mmrScore;
        bestIdx = i;
      }
    }

    recordSelected(remaining.splice(bestIdx, 1)[0]!);
  }

  return selected;
}
