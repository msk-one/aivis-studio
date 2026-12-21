// Build against the pinned HyperFrames sources without changing the submodule.
// Stop on a moved hook rather than shipping a partly integrated editor.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve("submodules/hyperframes/packages");
const studio = join(root, "studio");
const cli = join(root, "cli");
const editor = resolve("editor");
const read = (path) => readFileSync(path, "utf8").replaceAll("\r\n", "\n");
const hooks = new Map([
  [
    "App.tsx",
    [
      [
        "import { StudioOverlays }",
        'import { AivisPanel } from "./AivisPanel";\nimport { StudioOverlays }',
      ],
      [
        "<StudioOverlays",
        `{!readOnlyPreview && <AivisPanel key={projectId} projectId={projectId}
      path={activeCompPath} selection={domEditSession.domEditSelection}
      files={fileManager} editHistory={editHistory} settle={previewPersistence.waitForPendingDomEditSaves}
      undo={appHotkeys.handleUndo} canUndo={historyFlags.canUndo}
      reload={() => { sdkHandle.forceReload(); reloadPreview(); }} />}
      <StudioOverlays`,
      ],
    ],
  ],
  [
    "components/StudioHeader.tsx",
    [
      [
        'import { QuickShare } from "./share/QuickShare";',
        'import { EditorActions } from "../AivisPanel";',
      ],
      [
        "<OpenInDesktopButton />\n        <QuickShare beforeShare={beforeShare} />",
        "<EditorActions />",
      ],
    ],
  ],
  [
    "components/editor/PropertyPanelEmptyState.tsx",
    [
      [
        "{showDesktopRows && (",
        `<button className="av-link" onClick={() => window.dispatchEvent(new Event("aivis:ask"))}>Ask AIVIS</button>
       {showDesktopRows && (`,
      ],
    ],
  ],
  [
    "components/editor/PropertyPanelFlatFooter.tsx",
    [["Ask agent about this element", "Comment with AIVIS"]],
  ],
  [
    "components/storyboard/StoryboardBoardView.tsx",
    [
      ['<OpenInDesktopButton placement="storyboard" />', ""],
      [
        "Approve to have your agent build it. Comments on frames are in the desktop app",
        "Approve to have your agent build it.",
      ],
    ],
  ],
  ["components/sidebar/BlocksTab.tsx", [["Ask agent", "Copy block prompt"]]],
  [
    "hooks/useAskAgentModal.ts",
    [
      [
        "void preloadAgentPromptSnippet(domEditSelection);\n    setAgentModalOpen(true);",
        'window.dispatchEvent(new CustomEvent("aivis:ask", {detail: domEditSelection}));',
      ],
    ],
  ],
  [
    "hooks/usePersistentEditHistory.ts",
    [
      [
        "const claimed = claimHeld(reply, label);",
        `const claimed = claimHeld(reply, label);
      if (!claimed && label === "AIVIS edit") throw new Error("Could not save Undo history.");`,
      ],
    ],
  ],
]);
function patch(code, key, edits) {
  for (const [from, to] of edits) {
    if (code.split(from).length !== 2) throw new Error(`Check HyperFrames hook in ${key}: ${from}`);
    code = code.replace(from, () => to);
  }
  return code;
}
process.chdir(studio);
const requireStudio = createRequire(join(studio, "package.json"));
const vite = await import(pathToFileURL(requireStudio.resolve("vite")).href);
const component = join(studio, "src", "AivisPanel.tsx").split(sep).join("/");
await vite.build({
  build: { emptyOutDir: false },
  plugins: [
    {
      name: "aivis-editor",
      enforce: "pre",
      resolveId(id) {
        if (id === "./AivisPanel" || id === "../AivisPanel") return component;
      },
      load(id) {
        if (id === component)
          return read(join(editor, "AivisPanel.tsx")).replace(
            "./editor.css",
            join(editor, "editor.css").split(sep).join("/"),
          );
      },
      transform(source, id) {
        const key = relative(join(studio, "src"), id).split(sep).join("/");
        if (!hooks.has(key)) return;
        const code = patch(source.replaceAll("\r\n", "\n"), key, hooks.get(key));
        hooks.delete(key);
        return code;
      },
    },
  ],
});
if (hooks.size) throw new Error("Missing editor hooks: " + [...hooks.keys()]);

process.chdir(cli);
const { build } = createRequire(join(cli, "package.json"))("tsup");

const routes = new Map([
  [
    "studioServer.ts",
    [
      [
        "mountDesktopRoutes(app, projectDir);\n  mountShareRoutes(app, projectDir);",
        `app.post("/api/aivis", async c => {
        if (!identityAllowed(c.req.header("host"))) return c.json({error:"Local editor only."}, 403);
        const editor = await import(new URL("../../../../../dist/editor/server.js", import.meta.url).href);
        return editor.handleEditor(c.req.raw, projectDir, projectId, undefined,
          html => lintHtmlOutOfProcess(html, { filePath: "index.html", host: "studio" }));
      });`,
      ],
      // AIVIS overlay layers are click-through in the render. Only enable hit
      // testing inside the isolated preview, never in the saved composition.
      [
        "async transformPreviewHtml({ html, project }) {",
        `async transformPreviewHtml({ html, project }) {
         const { withSavedScale } = await import(new URL("../../../../../dist/compiler/gsap-scale.js", import.meta.url).href);
         html = withSavedScale(html);
         html = html.replace("</head>", '<style id="aivis-hit-targets">.hero-overlay-anim, .caption-pill, #brand-bug, [data-var-text]{pointer-events:auto}</style></head>');`,
      ],
      ['<meta name="hyperframes-local-share" content="1">', ""],
    ],
  ],
  [
    "render.ts",
    [["const hint = input.desktopHint ? desktopHint(input.projectDir) : null;", "const hint = null;"]],
  ],
  [
    "preview.ts",
    [["const hint = desktopHint(projectDir, { preview: opts.preview });", "const hint = null;"]],
  ],
]);
await build({
  config: join(cli, "tsup.config.ts"),
  dts: false,
  esbuildPlugins: [
    {
      name: "aivis-local-api",
      setup(builder) {
        builder.onLoad(
          { filter: /[\\/](?:server[\\/]studioServer|commands[\\/](?:preview|render))\.ts$/ },
          ({ path }) => {
            if (!path.startsWith(join(cli, "src") + sep)) return;
            const key = path.split(sep).at(-1);
            const contents = patch(read(path), key, routes.get(key));
            routes.delete(key);
            return { contents, loader: "ts" };
          },
        );
      },
    },
  ],
});
if (routes.size) throw new Error("Missing API hooks: " + [...routes.keys()]);
for (const task of ["build:runtime", "build:copy"]) {
  execFileSync("bun", ["run", task], { stdio: "inherit" });
}
writeFileSync("dist/studio/aivis.json", JSON.stringify({ version: 1 }));
