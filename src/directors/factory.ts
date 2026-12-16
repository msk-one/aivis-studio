import { validateApiKeyForDirector } from "../config.js";
import type { StudioConfig, StudioDirector } from "../types/core.js";
import { AstraStudioDirector, type AstraClientLike } from "./astra.js";
import { CarbonStudioDirector, type CarbonClientLike } from "./carbon.js";
import { FableStudioDirector, type FableClientLike } from "./fable.js";

export interface DirectorFactoryOptions {
  carbonClient?: CarbonClientLike;
  astraClient?: AstraClientLike;
  fableClient?: FableClientLike;
  uploadClips?: boolean;
  maxUploadedClips?: number;
  filePollIntervalMs?: number;
}

/**
 * Instantiates the configured `StudioDirector` (`gemini-4-carbon`, `astra-6.3`, or `fable-5.2`).
 * Validates the required provider API key unless a custom/mock SDK client is injected.
 */
export function createStudioDirector(
  config: StudioConfig,
  options: DirectorFactoryOptions = {},
): StudioDirector {
  switch (config.directorModel) {
    case "gemini-4-carbon": {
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
      if (!options.astraClient) {
        validateApiKeyForDirector(config);
      }
      return new AstraStudioDirector({
        apiKey: config.openaiApiKey,
        client: options.astraClient,
        uploadClips: options.uploadClips,
        maxUploadedClips: options.maxUploadedClips,
      });
    }
    case "fable-5.2": {
      if (!options.fableClient) {
        validateApiKeyForDirector(config);
      }
      return new FableStudioDirector({
        apiKey: config.anthropicApiKey,
        client: options.fableClient,
      });
    }
    default: {
      const exhaustive: never = config.directorModel;
      throw new Error(`Unsupported director model: ${String(exhaustive)}`);
    }
  }
}
