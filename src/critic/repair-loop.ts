import { mkdir } from "node:fs/promises";
import path from "node:path";
import type {
  AspectFormat,
  BlueprintPatch,
  CompiledProjectInfo,
  CriticEvaluation,
  DualCompiledProjects,
  EditBlueprint,
  HyperFramesCheckResult,
  HyperFramesLintResult,
  RepairIterationRecord,
  SnapshotCaptureResult,
  StudioConfig,
  StudioDirector,
} from "../types/core.js";
import {
  applyBlueprintPatch,
  type FormatVisualTweaks,
} from "../compiler/index.js";
import type {
  OssCheckOptions,
  OssSnapshotOptions,
} from "../hyperframes/index.js";
import { buildSnapshotTimestamps } from "./snapshot-plan.js";
import {
  evaluateSnapshotsWithDecision1,
  type DecisionClientLike,
} from "./rubric.js";

export interface CriticOssRunnerLike {
  lint(projectDir: string): Promise<HyperFramesLintResult>;
  check(projectDir: string, opts?: OssCheckOptions): Promise<HyperFramesCheckResult>;
  snapshot(
    projectDir: string,
    opts: OssSnapshotOptions,
  ): Promise<SnapshotCaptureResult>;
}

export interface FormatQaResult {
  lint: HyperFramesLintResult;
  check: HyperFramesCheckResult;
  critic: CriticEvaluation;
  snapshot: SnapshotCaptureResult;
  passed: boolean;
  repairHistory: RepairIterationRecord[];
}

export interface CriticRepairLoopInput {
  config: StudioConfig;
  director: StudioDirector;
  blueprint: EditBlueprint;
  projects: DualCompiledProjects;
  ossRunner: CriticOssRunnerLike;
  recompile: (
    updatedBlueprint: EditBlueprint,
    iteration: number,
    visualTweaks: Partial<Record<AspectFormat, FormatVisualTweaks>>,
  ) => Promise<DualCompiledProjects>;
  applyPatch?: (blueprint: EditBlueprint, patch: BlueprintPatch) => EditBlueprint;
  decisionClient?: DecisionClientLike;
  checkOptions?: OssCheckOptions;
  snapshotRootDir?: string;
  onProgress?: (message: string) => void;
}

export interface CriticRepairLoopResult {
  passed: boolean;
  iterationsRun: number;
  blueprint: EditBlueprint;
  projects: DualCompiledProjects;
  visualTweaks: Partial<Record<AspectFormat, FormatVisualTweaks>>;
  vertical: FormatQaResult;
  landscape: FormatQaResult;
}

function mergeVisualTweaks(
  current: FormatVisualTweaks | undefined,
  patch: BlueprintPatch,
): FormatVisualTweaks | undefined {
  if (
    patch.captionScaleMultiplier === undefined &&
    patch.captionBottomOffsetDeltaPx === undefined &&
    patch.overlayScrimOpacity === undefined
  ) {
    return current;
  }
  const next: FormatVisualTweaks = { ...(current ?? {}) };
  if (patch.captionScaleMultiplier !== undefined) {
    next.captionScaleMultiplier = patch.captionScaleMultiplier;
  }
  if (patch.captionBottomOffsetDeltaPx !== undefined) {
    next.captionBottomOffsetDeltaPx =
      (next.captionBottomOffsetDeltaPx ?? 0) + patch.captionBottomOffsetDeltaPx;
  }
  if (patch.overlayScrimOpacity !== undefined) {
    next.overlayScrimOpacity = patch.overlayScrimOpacity;
  }
  return next;
}

async function evaluateSingleFormat(params: {
  project: CompiledProjectInfo;
  blueprint: EditBlueprint;
  ossRunner: CriticOssRunnerLike;
  config: StudioConfig;
  snapshotDir: string;
  director: StudioDirector;
  decisionClient?: DecisionClientLike;
  checkOptions?: OssCheckOptions;
}): Promise<{
  lint: HyperFramesLintResult;
  check: HyperFramesCheckResult;
  snapshot: SnapshotCaptureResult;
  critic: CriticEvaluation;
  passed: boolean;
}> {
  const {
    project,
    blueprint,
    ossRunner,
    config,
    snapshotDir,
    director,
    decisionClient,
    checkOptions,
  } = params;
  await mkdir(snapshotDir, { recursive: true });

  const lint = await ossRunner.lint(project.projectDir);
  const check = await ossRunner.check(project.projectDir, {
    safeZone: "standard",
    samples: 5,
    ...checkOptions,
  });
  const timestamps = buildSnapshotTimestamps(project);
  const snapshot = await ossRunner.snapshot(project.projectDir, {
    timestampsSec: timestamps,
    outputDir: snapshotDir,
  });
  const critic = await evaluateSnapshotsWithDecision1({
    format: project.format,
    project,
    blueprint,
    snapshot,
    config,
    decisionClient,
    director,
  });

  const passed =
    lint.errorCount === 0 && check.errorCount === 0 && critic.passed;

  return { lint, check, snapshot, critic, passed };
}

function makeRecord(
  iteration: number,
  format: AspectFormat,
  evalRes: {
    lint: HyperFramesLintResult;
    check: HyperFramesCheckResult;
    critic: CriticEvaluation;
    passed: boolean;
  },
  patchApplied: BlueprintPatch | null,
): RepairIterationRecord {
  return {
    iteration,
    format,
    lintErrorCount: evalRes.lint.errorCount,
    checkErrorCount: evalRes.check.errorCount,
    checkWarningCount: evalRes.check.warningCount,
    criticCompositeScore: evalRes.critic.scores.compositeScore,
    passed: evalRes.passed,
    patchApplied,
  };
}

/**
 * Autonomous Visual Critic & Repair Loop for dual-format (`9x16` + `16x9`) HyperFrames projects.
 *
 * Check both formats initially and after any shared edit. For a format-specific
 * adjustment, recheck just the format that failed.
 * When either format fails, invokes `director.diagnoseAndPatch`, applies the patch via
 * `applyBlueprintPatch`, recompiles both projects, and re-verifies up to `config.maxRepairIterations`.
 */
export async function runCriticRepairLoop(
  input: CriticRepairLoopInput,
): Promise<CriticRepairLoopResult> {
  const {
    config,
    director,
    ossRunner,
    recompile,
    decisionClient,
    onProgress,
  } = input;

  const applyPatchFn = input.applyPatch ?? applyBlueprintPatch;
  const snapshotRoot =
    input.snapshotRootDir ?? path.join(input.projects.runDir, "critic");
  const maxRepairs = Math.max(0, config.maxRepairIterations);

  let currentBlueprint = input.blueprint;
  let currentProjects = input.projects;
  const visualTweaks: Partial<Record<AspectFormat, FormatVisualTweaks>> = {};

  const verticalHistory: RepairIterationRecord[] = [];
  const landscapeHistory: RepairIterationRecord[] = [];

  let lastVertical!: Awaited<ReturnType<typeof evaluateSingleFormat>>;
  let lastLandscape!: Awaited<ReturnType<typeof evaluateSingleFormat>>;
  let iterationsRun = 0;
  let sharedContentChanged = false;

  for (let iteration = 0; iteration <= maxRepairs; iteration++) {
    iterationsRun = iteration + 1;
    const iterLabel = `iter-${iteration}`;
    const needVertical = iteration === 0 || sharedContentChanged || !lastVertical.passed;
    const needLandscape = iteration === 0 || sharedContentChanged || !lastLandscape.passed;

    const evaluatedLabels = [
      ...(needVertical ? ["9x16"] : []),
      ...(needLandscape ? ["16x9"] : []),
    ].join(" and ");
    onProgress?.(
      `Visual Critic [${iterLabel}]: linting, checking, snapshotting & scoring ${evaluatedLabels}...`,
    );

    const [verticalEval, landscapeEval] = await Promise.all([
      needVertical
        ? evaluateSingleFormat({
            project: currentProjects.vertical,
            blueprint: currentBlueprint,
            ossRunner,
            config,
            snapshotDir: path.join(snapshotRoot, iterLabel, "9x16"),
            director,
            decisionClient,
            checkOptions: input.checkOptions,
          })
        : Promise.resolve(lastVertical),
      needLandscape
        ? evaluateSingleFormat({
            project: currentProjects.landscape,
            blueprint: currentBlueprint,
            ossRunner,
            config,
            snapshotDir: path.join(snapshotRoot, iterLabel, "16x9"),
            director,
            decisionClient,
            checkOptions: input.checkOptions,
          })
        : Promise.resolve(lastLandscape),
    ]);

    lastVertical = verticalEval;
    lastLandscape = landscapeEval;

    onProgress?.(
      `Visual Critic [${iterLabel}]: 9x16=${verticalEval.critic.scores.compositeScore.toFixed(1)} (${verticalEval.passed ? "PASS" : "FAIL"}${needVertical ? "" : " cached"}, lintErr=${verticalEval.lint.errorCount}, checkErr=${verticalEval.check.errorCount}) | 16x9=${landscapeEval.critic.scores.compositeScore.toFixed(1)} (${landscapeEval.passed ? "PASS" : "FAIL"}${needLandscape ? "" : " cached"}, lintErr=${landscapeEval.lint.errorCount}, checkErr=${landscapeEval.check.errorCount})`,
    );

    // Both formats passed -> record clean final pass and exit
    if (verticalEval.passed && landscapeEval.passed) {
      if (needVertical) {
        verticalHistory.push(makeRecord(iteration, "9x16", verticalEval, null));
      }
      if (needLandscape) {
        landscapeHistory.push(makeRecord(iteration, "16x9", landscapeEval, null));
      }
      break;
    }

    // Budget exhausted -> record final outcome and exit
    if (iteration >= maxRepairs) {
      if (needVertical) {
        verticalHistory.push(makeRecord(iteration, "9x16", verticalEval, null));
      }
      if (needLandscape) {
        landscapeHistory.push(makeRecord(iteration, "16x9", landscapeEval, null));
      }
      break;
    }

    // Request targeted patches from the Director for each failing format
    let verticalPatch: BlueprintPatch | null = null;
    let landscapePatch: BlueprintPatch | null = null;

    if (!verticalEval.passed) {
      onProgress?.(
        `Visual Critic [${iterLabel}]: invoking Director diagnoseAndPatch for 9x16 (repair ${iteration + 1}/${maxRepairs})...`,
      );
      const imagePaths = [
        ...(verticalEval.snapshot.contactSheetPath
          ? [verticalEval.snapshot.contactSheetPath]
          : []),
        ...verticalEval.snapshot.framePaths,
      ];
      verticalPatch = await director.diagnoseAndPatch({
        blueprint: currentBlueprint,
        format: "9x16",
        lintResult: verticalEval.lint,
        checkResult: verticalEval.check,
        criticEval: verticalEval.critic,
        snapshotImagePaths: imagePaths,
        iteration: iteration + 1,
      });
      currentBlueprint = applyPatchFn(currentBlueprint, verticalPatch);
      visualTweaks["9x16"] = mergeVisualTweaks(visualTweaks["9x16"], verticalPatch);
    }

    if (!landscapeEval.passed) {
      onProgress?.(
        `Visual Critic [${iterLabel}]: invoking Director diagnoseAndPatch for 16x9 (repair ${iteration + 1}/${maxRepairs})...`,
      );
      const imagePaths = [
        ...(landscapeEval.snapshot.contactSheetPath
          ? [landscapeEval.snapshot.contactSheetPath]
          : []),
        ...landscapeEval.snapshot.framePaths,
      ];
      landscapePatch = await director.diagnoseAndPatch({
        blueprint: currentBlueprint,
        format: "16x9",
        lintResult: landscapeEval.lint,
        checkResult: landscapeEval.check,
        criticEval: landscapeEval.critic,
        snapshotImagePaths: imagePaths,
        iteration: iteration + 1,
      });
      currentBlueprint = applyPatchFn(currentBlueprint, landscapePatch);
      visualTweaks["16x9"] = mergeVisualTweaks(visualTweaks["16x9"], landscapePatch);
    }

    if (needVertical) {
      verticalHistory.push(makeRecord(iteration, "9x16", verticalEval, verticalPatch));
    }
    if (needLandscape) {
      landscapeHistory.push(makeRecord(iteration, "16x9", landscapeEval, landscapePatch));
    }

    onProgress?.(
      `Visual Critic [${iterLabel}]: recompiling dual 9x16 & 16x9 HyperFrames projects with applied patches...`,
    );
    // Both compositions use the same scenes and overlays. A local style adjustment
    // can reuse the other format's score, but a blueprint edit invalidates it.
    sharedContentChanged = [verticalPatch, landscapePatch].some(
      (patch) => patch?.sceneOverrides?.length || patch?.overlayOverrides?.length,
    );
    currentProjects = await recompile(currentBlueprint, iteration + 1, {
      ...visualTweaks,
    });
  }

  return {
    passed: lastVertical.passed && lastLandscape.passed,
    iterationsRun,
    blueprint: currentBlueprint,
    projects: currentProjects,
    visualTweaks,
    vertical: {
      lint: lastVertical.lint,
      check: lastVertical.check,
      critic: lastVertical.critic,
      snapshot: lastVertical.snapshot,
      passed: lastVertical.passed,
      repairHistory: verticalHistory,
    },
    landscape: {
      lint: lastLandscape.lint,
      check: lastLandscape.check,
      critic: lastLandscape.critic,
      snapshot: lastLandscape.snapshot,
      passed: lastLandscape.passed,
      repairHistory: landscapeHistory,
    },
  };
}
