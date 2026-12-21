import { useEffect, useRef, useState } from "react";
import { usePlayerStore } from "./player";
import { persistSdkSerialize, type CutoverDeps } from "./utils/sdkEditTransaction";
import type { DomEditSelection } from "./components/editor/domEditing";
import "./editor.css";

function Mark() {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <path d="M10 1 19 18H14L10 10 6 18H1Z" />
      <circle cx="10" cy="16.25" r="1.75" />
    </svg>
  );
}

export function EditorActions() {
  return (
    <button
      type="button"
      className="av-trigger"
      onClick={() => window.dispatchEvent(new Event("aivis:ask"))}
    >
      <Mark />
      Ask AIVIS
    </button>
  );
}

type Props = {
  projectId: string;
  path: string | null;
  selection: DomEditSelection | null;
  files: Required<Pick<CutoverDeps, "readProjectFile" | "writeProjectFile">>;
  editHistory: CutoverDeps["editHistory"];
  settle(): Promise<void>;
  reload(): void;
  undo(): void;
  canUndo: boolean;
};
type Scope = "quick" | "composition";
type Message = { role: "user" | "assistant"; text: string; scope: Scope };
function target(selection: DomEditSelection) {
  // The sealed preview exposes a detached stand-in for element. Read its source identity.
  return (
    selection.dataAttributes["var-text"] || selection.id || selection.dataAttributes["hf-id"] || ""
  );
}
async function revision(source: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function AivisPanel({
  projectId,
  path,
  selection,
  files,
  editHistory,
  settle,
  reload,
  undo,
  canUndo,
}: Props) {
  const [open, setOpen] = useState(false);
  const [comment, setComment] = useState<DomEditSelection | null>(null);
  const [whole, setWhole] = useState(false);
  const [scope, setScope] = useState<Scope>("quick");
  const composition = scope === "composition";
  const [draft, setDraft] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [kino, setKino] = useState("");
  const [status, setStatus] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const thread = useRef<HTMLDivElement>(null);
  const active = useRef(true);
  const current = useRef(path);
  current.current = path;
  const time = usePlayerStore((state) => (open ? state.currentTime : 0));
  const focus = whole ? null : (comment ?? selection);
  const conversation = messages.filter((message) => message.scope === scope);
  useEffect(() => setWhole(false), [selection]);
  useEffect(() => {
    active.current = true;
    function show(e: Event) {
      setComment((e as CustomEvent).detail ?? null);
      setWhole(false);
      setOpen(true);
      requestAnimationFrame(() => input.current?.focus());
    }
    window.addEventListener("aivis:ask", show);
    return () => {
      active.current = false;
      window.removeEventListener("aivis:ask", show);
    };
  }, []);
  useEffect(() => {
    thread.current?.scrollTo(0, thread.current.scrollHeight);
  }, [open, messages, busy, error, scope]);
  if (!open) return null;

  async function send(action: "edit" | "desktop" | "kino-export" | "kino-open") {
    const prompt = draft.trim();
    if (busy || (action === "edit" && !prompt)) return;
    setBusy(
      action === "edit"
        ? composition
          ? "Editing the composition…"
          : "Editing…"
        : action === "kino-open"
          ? "Opening Kino and checking the timeline…"
          : "Preparing a copy…",
    );
    setError("");
    setStatus("");
    try {
      if (path && path !== "index.html") throw Error("Open the main composition to use AIVIS.");
      if (
        focus &&
        action === "edit" &&
        (!target(focus) ||
          focus.isInsideLockedComposition ||
          (focus.sourceFile && focus.sourceFile !== "index.html"))
      )
        throw Error("Select an editable element in the main composition.");
      const selected = focus ? target(focus) : undefined;
      await settle();
      const before = await files.readProjectFile("index.html");
      const response = await fetch("/api/aivis", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-AIVIS-Editor": "1" },
        body: JSON.stringify({
          projectId,
          action,
          token: action === "kino-open" ? kino : undefined,
          revision: await revision(before),
          ...(action === "edit" && {
            prompt,
            scope,
            playhead: time,
            messages: conversation
              .slice(-6)
              .map(({ role, text }) => ({ role, text: text.slice(0, 2000) })),
            selection: selected,
          }),
        }),
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.error || "Studio could not complete the request.");
      if (action !== "edit") {
        if (action.startsWith("kino-")) setKino(result.token ?? "");
        setStatus(result.summary);
        return;
      }
      if (result.source) {
        setKino("");
        await settle();
        await persistSdkSerialize(
          (onDisk) => {
            if (!active.current || current.current !== path || onDisk !== before) {
              throw Error("The project changed. Review it and retry.");
            }
            return result.source;
          },
          "index.html",
          before,
          {
            writeProjectFile: files.writeProjectFile,
            readProjectFile: files.readProjectFile,
            editHistory,
            reloadPreview: reload,
          },
          { label: "AIVIS edit" },
        );
      }
      setMessages((list) => [
        ...list,
        { role: "user", text: prompt, scope },
        { role: "assistant", text: result.summary, scope },
      ]);
      setDraft("");
      setComment(null);
      if (result.source && composition) setWhole(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reach AIVIS. Retry the request.");
    } finally {
      setBusy("");
    }
  }

  return (
    <aside
      className="av-panel"
      aria-label="AIVIS editor"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") setOpen(false);
      }}
    >
      <header>
        <Mark />
        <strong>AIVIS</strong>
        <span className="av-format">{projectId}</span>
        <button
          type="button"
          disabled={!!busy || !canUndo}
          title="Undo last Studio edit"
          onClick={() => undo()}
        >
          ↶ Undo
        </button>
        <button type="button" aria-label="Close AIVIS" onClick={() => setOpen(false)}>
          ✕
        </button>
      </header>
      <div className="av-scope" role="group" aria-label="Editing mode">
        {(["quick", "composition"] as const).map((mode) => (
          <button
            type="button"
            key={mode}
            disabled={!!busy}
            aria-pressed={scope === mode}
            onClick={() => {
              setScope(mode);
              setError("");
              setStatus("");
              input.current?.focus();
            }}
          >
            {mode === "quick" ? "Quick edit" : "Composition"}
          </button>
        ))}
      </div>
      <div className="av-thread" ref={thread} role="log">
        {!conversation.length && (
          <div className="av-welcome">
            <strong>
              {composition
                ? "Edit the whole cut"
                : focus
                  ? "What should change?"
                  : "Adjust an element"}
            </strong>
            <p>
              {composition
                ? "Move the playhead to a scene or select a layer. Describe what you want to add, change or remove."
                : "Change text, timing or volume. Switch to Composition to cut scenes, add voiceover or create effects."}
            </p>
            {(composition
              ? [
                  "Insert a 2s title card here and shift the rest",
                  "Remove this scene and close the gap",
                  "Add a glowing box and a soft pop on the title",
                ]
              : [
                  "Make the title 15% larger",
                  "Keep the title up half a second longer",
                  "Lower the music by 20%",
                ]
            ).map((example) => (
              <button
                type="button"
                key={example}
                disabled={!!busy}
                onClick={() => {
                  setDraft(example);
                  input.current?.focus();
                }}
              >
                {example}
              </button>
            ))}
          </div>
        )}
        {conversation.map((m, i) => (
          <p key={i} data-role={m.role}>
            {m.text}
          </p>
        ))}
        {busy && <p role="status">{busy}</p>}
        {status && <p role="status">{status}</p>}
        {error && <p role="alert">{error}</p>}
      </div>
      {composition && (
        <p className="av-permissions">
          The director receives this format’s HTML and asset names. Generated code runs immediately.
          New audio can spend provider credits.
        </p>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send("edit");
        }}
      >
        <div className="av-context">
          <span>{focus ? focus.label || target(focus) : "Whole timeline"}</span>
          {focus && (
            <button
              type="button"
              disabled={!!busy}
              aria-label="Clear selection"
              onClick={() => {
                setWhole(true);
                setComment(null);
              }}
            >
              ✕
            </button>
          )}
          <time>{time.toFixed(2)}s</time>
        </div>
        <textarea
          ref={input}
          rows={3}
          disabled={!!busy}
          aria-label="Ask AIVIS"
          value={draft}
          placeholder={
            focus
              ? "Comment on this element…"
              : composition
                ? "Describe your cut…"
                : "Describe an edit…"
          }
          maxLength={8000}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send("edit");
            }
          }}
        />
        <footer>
          {composition ? "One Undo for this edit" : "Applies immediately"}
          <button type="submit" disabled={!!busy || !draft.trim()}>
            Apply ↑
          </button>
        </footer>
      </form>
      <div className="av-actions">
        <div className="av-kino">
          <button type="button" disabled={!!busy} onClick={() => send("kino-export")}>
            Export for Kino
          </button>
          <button type="button" disabled={!!busy || !kino} onClick={() => send("kino-open")}>
            Open in Kino ↗
          </button>
        </div>
        <small>
          {kino
            ? "Opening creates a new project. Kino may upload media proxies to the cloud."
            : "Export saves a local copy. Opening it requires paid Kino Desktop."}
        </small>
        <button
          type="button"
          disabled={!!busy}
          title="Open a separate copy of this format"
          onClick={() => send("desktop")}
        >
          Open in HyperFrames Desktop ↗
        </button>
      </div>
    </aside>
  );
}
