import { parse, type DefaultTreeAdapterMap } from "parse5";
import { parse as parseScript, type Node, type Expression, type CallExpression } from "acorn";

export type Element = DefaultTreeAdapterMap["element"];
export function attr(el: Element, name: string) {
  return el.attrs.find((a) => a.name === name)?.value;
}
export function children(el: Element): Element[] {
  return el.childNodes.filter((n): n is Element => "tagName" in n);
}
export function content(el: Element) {
  return el.childNodes.map((n) => ("value" in n ? n.value : "")).join("");
}
export function key(el: Element) {
  return attr(el, "data-var-text") || attr(el, "id");
}
export function parent(el: Element): Element | undefined {
  const p = el.parentNode;
  return p && "tagName" in p ? p : undefined;
}

export type Span = { start: number; end: number };
export type Patch = Span & { value: string };
export function replace(source: string, patches: Patch[]) {
  let boundary = source.length;
  for (const { start, end, value } of patches.sort((a, b) => b.start - a.start)) {
    if (end > boundary || start < 0 || end < start)
      throw Error("Conflicting changes. Try a smaller edit.");
    source = source.slice(0, start) + value + source.slice(end);
    boundary = start;
  }
  return source;
}
function escape(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
export function attribute(el: Element, name: string, value: string): Patch {
  const startTag = el.sourceCodeLocation!.startTag!;
  const pos = el.sourceCodeLocation!.attrs?.[name];
  const offset = startTag.startOffset + el.tagName.length + 1;
  return {
    start: pos?.startOffset ?? offset,
    end: pos?.endOffset ?? offset,
    value: (pos ? "" : " ") + name + '="' + escape(value) + '"',
  };
}
export function textPatch(el: Element, text: string): Patch {
  const pos = el.sourceCodeLocation!;
  if (!pos.endTag || !el.childNodes.every((n) => n.nodeName === "#text")) {
    throw Error("Select a single line of editable text.");
  }
  return { start: pos.startTag!.endOffset, end: pos.endTag.startOffset, value: escape(text) };
}

// Only inspect literal arguments. Never execute project scripts or model output.
function walk(node: Node, visit: (node: Node) => void) {
  visit(node);
  for (const v of Object.values(node)) {
    for (const child of Array.isArray(v) ? v : [v]) {
      if (child && typeof child.type === "string") walk(child, visit);
    }
  }
}
export function constant(node: Expression, duration: number): unknown {
  if (node.type === "Literal") return node.value;
  if (node.type === "Identifier" && node.name === "TOTAL_DURATION") return duration;
  if (node.type === "UnaryExpression" && node.operator === "-" && node.argument.type === "Literal")
    return -Number(node.argument.value);
  if (node.type === "ArrayExpression")
    return node.elements.map((e) =>
      e && e.type !== "SpreadElement" ? constant(e, duration) : undefined,
    );
  if (node.type === "ObjectExpression") {
    const values: Record<string, unknown> = Object.create(null);
    for (const prop of node.properties) {
      if (prop.type !== "Property" || prop.computed) continue;
      const name =
        prop.key.type === "Identifier"
          ? prop.key.name
          : prop.key.type === "Literal"
            ? String(prop.key.value)
            : "";
      values[name] = constant(prop.value as Expression, duration);
    }
    return values;
  }
}
export type Motion = {
  target: string;
  method: string;
  start: number;
  duration: number;
  from?: Record<string, unknown>;
  to: Record<string, unknown>;
  span: Span;
  at: Span;
  fromSpan?: Span;
  toSpan: Span;
};
export function parseSource(html: string): Project {
  const elements: Element[] = [];
  function visit(n: DefaultTreeAdapterMap["node"]) {
    if ("tagName" in n && n.sourceCodeLocation?.startTag) elements.push(n);
    if ("childNodes" in n) n.childNodes.forEach(visit);
  }
  const errors: string[] = [];
  visit(
    parse(html, {
      sourceCodeLocationInfo: true,
      onParseError: (e) => errors.push(e.code),
    }),
  );
  const root = elements.find((e) => attr(e, "data-composition-id"));
  if (!root || !(Number(attr(root, "data-duration")) > 0))
    throw Error("Open a compiled AIVIS composition.");
  const duration = Number(attr(root, "data-duration"));
  const motions: Motion[] = [];
  const data = new Map<string, { value: unknown; span: Span }>();
  const timelines = new Set<string>();
  const unsupported: string[] = [];
  for (const el of elements.filter((e) => e.tagName === "script" && !attr(e, "src"))) {
    const loc = el.sourceCodeLocation!;
    const base = loc.startTag!.endOffset;
    const code = html.slice(base, loc.endTag?.startOffset);
    if (!code.trim() || attr(el, "type")?.includes("json")) continue;
    const span = (n: Node) => ({ start: base + n.start, end: base + n.end });
    let ast;
    try {
      ast = parseScript(code, { ecmaVersion: "latest", sourceType: "module" });
    } catch {
      unsupported.push("Unrecognized inline script");
      errors.push("Invalid script");
      continue;
    }
    walk(ast, (n) => {
      if (n.type === "AssignmentExpression") {
        const { left } = n as import("acorn").AssignmentExpression;
        if (
          left.type === "MemberExpression" &&
          left.object.type === "MemberExpression" &&
          left.object.property.type === "Identifier" &&
          left.object.property.name === "__timelines"
        ) {
          if (left.property.type === "Literal" && typeof left.property.value === "string")
            timelines.add(left.property.value);
          if (!left.computed && left.property.type === "Identifier")
            timelines.add(left.property.name);
        }
      }
      if (n.type === "VariableDeclarator") {
        const { id, init } = n as import("acorn").VariableDeclarator;
        if (
          init &&
          id.type === "Identifier" &&
          ["TOTAL_DURATION", "TRANSCRIPT", "CAPTION_PAGES"].includes(id.name)
        ) {
          data.set(id.name, { value: constant(init, duration), span: span(init) });
        }
      }
      if (n.type !== "CallExpression") return;
      const { callee, arguments: args } = n as CallExpression;
      if (
        callee.type !== "MemberExpression" ||
        callee.object.type !== "Identifier" ||
        callee.property.type !== "Identifier"
      )
        return;
      const method = callee.property.name;
      const values = args.map((a) =>
        a.type === "SpreadElement" ? undefined : constant(a, duration),
      );
      if (callee.object.name === "HyperShader" && method === "init") {
        data.set("shader", { value: values[0], span: span(n) });
      }
      if (callee.object.name !== "tl") return;
      const target = values[0];
      if (typeof target !== "string") {
        if (args[0]?.type === "Identifier" && ["groupEl", "wordEl"].includes(args[0].name)) return;
        if (args[0]?.type === "ObjectExpression" && "p" in (target as object)) return;
        unsupported.push("Nonliteral animation target");
        return;
      }
      const idx = method === "fromTo" ? 2 : 1;
      const to = values[idx] as Record<string, unknown>;
      const start = values[idx + 1];
      if (
        !["fromTo", "to", "set"].includes(method) ||
        !target.startsWith("#") ||
        !to ||
        typeof start !== "number" ||
        (method !== "set" && typeof to.duration !== "number")
      ) {
        unsupported.push("Animation on " + target);
        return;
      }
      motions.push({
        target: target.slice(1),
        method,
        start,
        duration: Number(to.duration ?? 0),
        to,
        from: idx === 2 ? (values[1] as Record<string, unknown>) : undefined,
        span: span(n),
        at: span(args[idx + 1]!),
        fromSpan: idx === 2 ? span(args[1]!) : undefined,
        toSpan: span(args[idx]!),
      });
    });
  }
  return { html, elements, root, duration, motions, data, unsupported, errors, timelines };
}
export interface Project {
  html: string;
  elements: Element[];
  root: Element;
  duration: number;
  motions: Motion[];
  data: Map<string, { value: unknown; span: Span }>;
  unsupported: string[];
  errors: string[];
  timelines: Set<string>;
}
