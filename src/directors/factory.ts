import { validateApiKeyForDirector } from "../config.js";
import type { DirectorAuthMode, StudioConfig, StudioDirector } from "../types/core.js";
import { AstraStudioDirector, type AstraClientLike } from "./astra.js";
import { CarbonStudioDirector, type CarbonClientLike } from "./carbon.js";
import { FableStudioDirector, type FableClientLike } from "./fable.js";
import {
  ClaudeSubscriptionDirector,
  CodexSubscriptionDirector,
  resolveSubscriptionCliBinary,
  type SubscriptionSubprocessRunner,
} from "./subscription-cli.js";

export interface DirectorFactoryOptions {
  carbonClient?: CarbonClientLike;
  astraClient?: AstraClientLike;
  fableClient?: FableClientLike;
  subscriptionRunner?: SubscriptionSubprocessRunner;
  uploadClips?: boolean;
  maxUploadedClips?: number;
  filePollIntervalMs?: number;
}

/**
 * Instantiates the configured `StudioDirector` (`gemini-4-carbon`, `astra-6.3`, or `fable-5.2`).
 * Supports BYOK API keys as well as Bring Your Own Subscription via `codex` (OpenAI) and
 * `claude` (Anthropic) CLIs when `directorAuthMode` is `"subscription"` or `"auto"` without an API key.
 */
export function createStudioDirector(
  config: StudioConfig,
  options: DirectorFactoryOptions = {},
): StudioDirector {
  const authMode: DirectorAuthMode = config.directorAuthMode ?? "auto";

  switch (config.directorModel) {
    case "gemini-4-carbon": {
      if (authMode === "subscription" && !options.carbonClient) {
        throw new Error(
          'Director "gemini-4-carbon" requires GEMINI_API_KEY (free tier available via Google AI Studio). Use --director-model astra-6.3 (codex) or fable-5.2 (claude) for subscription auth.',
        );
      }
      if (!options.carbonClient) {
        validateApiKeyForDirector(config);
      }
      return new CarbonStudioDirector({
        apiKey: config.geminiApiKey,
        client: options.carbonClient,
        uploadClips: options.uploadClips,
        maxUploadedClips: options.maxUploadedClips,
        filePollIntervalMs: options.filePollIntervalMs,
      });
    }
    case "astra-6.3": {
      if (options.astraClient) {
        return new AstraStudioDirector({
          apiKey: config.openaiApiKey,
          client: options.astraClient,
          uploadClips: options.uploadClips,
          maxUploadedClips: options.maxUploadedClips,
        });
      }
      if (authMode === "api-key" || (authMode === "auto" && Boolean(config.openaiApiKey))) {
        validateApiKeyForDirector(config);
        return new AstraStudioDirector({
          apiKey: config.openaiApiKey,
          uploadClips: options.uploadClips,
          maxUploadedClips: options.maxUploadedClips,
        });
      }
      if (
        options.subscriptionRunner ||
        resolveSubscriptionCliBinary("codex", config.codexCliBin)
      ) {
        return new CodexSubscriptionDirector({
          cliBin: config.codexCliBin,
          runner: options.subscriptionRunner,
        });
      }
      if (authMode === "subscription") {
        throw new Error(
          'Codex subscription auth selected for "astra-6.3", but codex CLI was not found. Install @openai/codex and run "codex login", or run "aivis-studio setup".',
        );
      }
      validateApiKeyForDirector(config);
      return new AstraStudioDirector({
        apiKey: config.openaiApiKey,
        uploadClips: options.uploadClips,
        maxUploadedClips: options.maxUploadedClips,
      });
    }
    case "fable-5.2": {
      if (options.fableClient) {
        return new FableStudioDirector({
          apiKey: config.anthropicApiKey,
          client: options.fableClient,
        });
      }
      if (authMode === "api-key" || (authMode === "auto" && Boolean(config.anthropicApiKey))) {
        validateApiKeyForDirector(config);
        return new FableStudioDirector({
          apiKey: config.anthropicApiKey,
        });
      }
      if (
        options.subscriptionRunner ||
        resolveSubscriptionCliBinary("claude", config.claudeCliBin)
      ) {
        return new ClaudeSubscriptionDirector({
          cliBin: config.claudeCliBin,
          runner: options.subscriptionRunner,
        });
      }
      if (authMode === "subscription") {
        throw new Error(
          'Claude subscription auth selected for "fable-5.2", but claude CLI was not found. Install Claude Code and run "claude auth login", or run "aivis-studio setup".',
        );
      }
      validateApiKeyForDirector(config);
      return new FableStudioDirector({
        apiKey: config.anthropicApiKey,
      });
    }
    default: {
      const exhaustive: never = config.directorModel;
      throw new Error(`Unsupported director model: ${String(exhaustive)}`);
    }
  }
}
