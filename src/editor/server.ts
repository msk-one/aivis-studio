import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { loadStudioConfig } from "../config.js";
import { createStudioDirector } from "../directors/factory.js";
import { createHyperFramesRunner } from "../hyperframes/index.js";
import { redactSecrets } from "../security.js";
import { applyChanges, catalog, instructions, reply } from "./changes.js";
import {
  compositionContext,
  compositionInstructions,
  compositionReply,
  compositionSchema,
} from "./composition.js";
import { parseSource } from "./source.js";
import type { NativeLint } from "./validate.js";
import { openDesktop, readProject } from "./desktop.js";

const base = z.strictObject({
  projectId: z.string(),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
});
const command = z.discriminatedUnion("action", [
  base.extend({ action: z.literal("desktop") }),
  base.extend({ action: z.literal("kino-export") }),
  base.extend({ action: z.literal("kino-open"), token: z.string().uuid() }),
  base.extend({
    action: z.literal("edit"),
    scope: z.enum(["quick", "composition"]).default("quick"),
    prompt: z.string().trim().min(1).max(8000),
    playhead: z.number().nonnegative(),
    selection: z.string().max(256).optional(),
    messages: z
      .array(z.strictObject({ role: z.enum(["user", "assistant"]), text: z.string().max(2000) }))
      .max(6),
  }),
]);
const failure = (error: string, status = 400) => Response.json({ error }, { status });
const stale = () => failure("The saved project changed. Review it and retry.", 409);
const busy = new Set<string>();
const exportsByProject = new Map<string, { token: string; dir: string; revision: string }>();

// The preview server supplies the path. Never accept a file path from the browser.
export async function handleEditor(
  request: Request,
  project: string,
  projectId: string,
  directorFactory = createStudioDirector,
  lint?: NativeLint,
) {
  const url = new URL(request.url);
  if (
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    request.method !== "POST" ||
    request.headers.get("origin") !== url.origin ||
    request.headers.get("x-aivis-editor") !== "1" ||
    request.headers.get("content-type") !== "application/json"
  )
    return failure("Use the local AIVIS editor.", 403);
  if (Number(request.headers.get("content-length")) > 64000)
    return failure("Request too large.", 413);
  const raw = await request.text();
  if (raw.length > 64000) return failure("Request too large.", 413);
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return failure("Invalid JSON.");
  }
  const input = command.safeParse(payload);
  if (!input.success || input.data.projectId !== projectId)
    return failure("Invalid editor request.");
  if (busy.has(project)) return failure("An edit is already running for this project.", 409);
  busy.add(project);
  try {
    const body = input.data;
    const html = await readProject(project);
    if (createHash("sha256").update(html).digest("hex") !== body.revision) return stale();
    if (body.action === "kino-export") {
      const { exportKino } = await import("../kino/package.js");
      const { dir, manifest } = await exportKino(project, html);
      const token = randomUUID();
      exportsByProject.set(project, { dir, token, revision: manifest.revision });
      return Response.json({
        token,
        summary: [
          `Saved ${manifest.layers.length} editable layers in ${dir}.`,
          ...manifest.warnings,
        ].join("\n"),
      });
    }
    if (body.action === "kino-open") {
      const saved = exportsByProject.get(project);
      const { kinoRevision } = await import("../kino/package.js");
      if (
        !saved ||
        saved.token !== body.token ||
        saved.revision !== (await kinoRevision(project, html))
      )
        return failure("Export the current cut before opening Kino.", 409);
      const { openKino } = await import("../kino/open.js");
      const { manifest } = await openKino(saved.dir);
      exportsByProject.delete(project);
      return Response.json({
        summary: `Opened ${manifest.name} in Kino. Verified timing for ${manifest.layers.length} layers.`,
      });
    }
    const config = loadStudioConfig();
    if (body.action === "desktop") {
      const copy = await openDesktop(project, createHyperFramesRunner(config), html);
      return Response.json({ summary: "Opened a separate copy at " + copy.projectDir });
    }
    const source = parseSource(html);
    const director = directorFactory(config);
    if (!director.suggestEdit) return failure("Choose a supported AIVIS director.");
    const { prompt, playhead, selection, messages } = body;
    const context = {
      format: projectId,
      duration: source.duration,
      selection,
      playhead,
      messages,
      prompt,
    };
    const suggest = director.suggestEdit.bind(director);
    async function ask(system: string, input: string, schema: Record<string, unknown>) {
      try {
        return { result: await suggest(system, input, schema) };
      } catch (err) {
        if (err instanceof Error && err.message === "Claude subscription limit reached.")
          return {
            error: failure(
              "Claude reached its usage limit. Retry later or choose another director.",
              429,
            ),
          };
        return {
          error: failure(
            "AIVIS could not reach the director. Check your model and sign-in with aivis-studio setup, then retry.",
            502,
          ),
        };
      }
    }
    if (body.scope === "composition") {
      const edit = await compositionContext(project, source, config, selection, lint);
      let correction: string | undefined;
      for (let attempt = 0; ; attempt++) {
        const answer = await ask(
          compositionInstructions,
          edit.describe({ ...context, correction }),
          compositionSchema,
        );
        if (answer.error) return answer.error;
        if (request.signal.aborted || (await readProject(project)) !== html) return stale();
        let plan;
        try {
          plan = await edit.prepare(compositionReply.parse(answer.result));
        } catch (err) {
          // One repair against the same source. Never retry a paid media request.
          if (attempt > 0) throw err;
          correction =
            err instanceof Error && !(err instanceof z.ZodError)
              ? redactSecrets(err.message).slice(0, 300)
              : "Return the required JSON structure.";
          continue;
        }
        if (!plan.apply) return Response.json({ summary: plan.summary });
        if (request.signal.aborted || (await readProject(project)) !== html) return stale();
        const result = await plan.apply();
        if ((await readProject(project)) !== html) return stale();
        return Response.json(result);
      }
    }
    const elements = catalog(source);
    if (selection && elements.filter((e) => e.target === selection).length !== 1)
      return failure("Select a named element or clear the selection.");
    const schema = z.toJSONSchema(reply);
    delete schema.$schema;
    const answer = await ask(
      instructions,
      redactSecrets(JSON.stringify({ ...context, elements })),
      schema,
    );
    if (answer.error) return answer.error;
    const proposed = reply.safeParse(answer.result);
    if (!proposed.success)
      return failure("The director returned an invalid edit. Try rephrasing it.", 422);
    if ((await readProject(project)) !== html) return stale();
    const { changes, summary } = proposed.data;
    const after = applyChanges(html, changes);
    if (changes.length && after === html) return failure("That change is already present.");
    // Commit through Studio's conditional writer and persistent history in one transaction.
    return Response.json({
      source: changes.length ? after : undefined,
      summary: summary.slice(0, 2000),
    });
  } catch (err) {
    return failure(
      err instanceof Error && !(err instanceof z.ZodError)
        ? redactSecrets(err.message)
        : "Unsupported edit. No files changed.",
      422,
    );
  } finally {
    busy.delete(project);
  }
}
