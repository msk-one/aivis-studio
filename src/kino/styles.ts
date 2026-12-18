import postcss from "postcss";
import { attr, children, content, parent, type Element } from "../editor/source.js";

export const camel = (s: string) =>
  s.startsWith("--") ? s : s.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
const unsupported = (name: string): never => {
  throw Error(`Kino cannot inspect the project style ${name}. Use static inline styles.`);
};

// Match the compiler's selectors, including caption-word siblings. Fail on
// unrecognized selector syntax rather than stripping a project's styling.
function match(el: Element | undefined, parts: string[]): boolean {
  if (!el) return false;
  const simple = parts.at(-1)!;
  const [tag, ...classes] = simple.split(".");
  if (
    tag?.startsWith("#")
      ? attr(el, "id") !== tag.slice(1)
      : tag && tag !== "*" && tag !== el.tagName
  )
    return false;
  if (!classes.every((c) => attr(el, "class")?.split(/\s+/).includes(c))) return false;
  if (parts.length === 1) return true;
  const up = parent(el);
  if (!up) return false;
  if (parts.at(-2) === "+") {
    const siblings = children(up);
    return match(siblings[siblings.indexOf(el) - 1], parts.slice(0, -2));
  }
  if (parts.at(-2) === ">") return match(up, parts.slice(0, -2));
  for (let p: Element | undefined = up; p; p = parent(p))
    if (match(p, parts.slice(0, -1))) return true;
  return false;
}

export function stylesheet(elements: Element[], mediaRef: (path: string) => string) {
  const css = postcss.parse(
    elements
      .filter((e) => e.tagName === "style")
      .map(content)
      .join("\n"),
  );
  const fonts = new Set<string>();
  const vars: Record<string, string> = Object.create(null);
  const base: Record<string, string> = Object.create(null);
  const rules: { selector: string[]; weight: number; styles: Record<string, string> }[] = [];
  const customFonts: string[] = [];
  css.walkAtRules((rule) => {
    if (rule.name !== "font-face") unsupported("@" + rule.name);
    const face: Record<string, string> = Object.create(null);
    rule.walkDecls((d) => {
      face[d.prop] = d.value;
    });
    const family = face["font-family"]?.replace(/["']/g, "").trim();
    const path = face.src?.match(/url\(["']?([^"')]+)["']?\)/)?.[1];
    if (!family || !path) throw Error("A Kino font needs a family name and a local source.");
    if (
      path.startsWith("assets/vendor/fonts/") &&
      ["Anton", "Space Grotesk", "Inter"].includes(family)
    ) {
      fonts.add(family.replaceAll(" ", ""));
    } else {
      const settings = {
        family,
        weight: face["font-weight"] ?? "400",
        style: face["font-style"] ?? "normal",
      };
      customFonts.push(
        `loadBrandFont({ ...${JSON.stringify(settings)}, url: "${mediaRef(path)}" })`,
      );
    }
    rule.remove();
  });
  const declarations = (rule: postcss.Container) => {
    const styles: Record<string, string> = Object.create(null);
    rule.walkDecls((d) => {
      if (/url\((?!['"]?#)/i.test(d.value) || /^(animation|transition)/.test(d.prop))
        unsupported(d.prop);
      styles[camel(d.prop)] = d.value;
    });
    return styles;
  };
  css.walkRules((rule) => {
    for (const selector of rule.selectors) {
      const styles = declarations(rule);
      if (selector === ":root") Object.assign(vars, styles);
      else if (["html", "body", "#root"].includes(selector)) Object.assign(base, styles);
      else {
        if (!/^[\w.#*+>\s-]+$/.test(selector)) unsupported(selector);
        const weight =
          (selector.match(/#/g)?.length ?? 0) * 100 +
          (selector.match(/\./g)?.length ?? 0) * 10 +
          selector.split(/\s+/).length;
        rules.push({ selector: selector.split(/\s+/), weight, styles });
      }
    }
  });
  rules.sort((a, b) => a.weight - b.weight);
  function format(styles: Record<string, string>) {
    const result: Record<string, string> = Object.create(null);
    for (const [k, v] of Object.entries(styles)) {
      const value = v.replace(
        /var\((--[\w-]+)(?:,\s*([^)]*))?\)/g,
        (_, id, fallback) => styles[id] ?? vars[id] ?? fallback ?? unsupported(id),
      );
      result[k] = JSON.stringify(
        /^-?(?:\d+|\d*\.\d+)(?:px)?$/.test(value) ? parseFloat(value) : value,
      );
    }
    return result;
  }
  function forElement(el: Element) {
    const style: Record<string, string> = Object.create(null);
    for (const r of rules) if (match(el, r.selector)) Object.assign(style, r.styles);
    const raw = attr(el, "style");
    if (raw) Object.assign(style, declarations(postcss.parse("x{" + raw + "}")));
    return format(style);
  }
  const imports = [...fonts]
    .map((f) => `import { loadFont as load${f} } from "@remotion/google-fonts/${f}";`)
    .join("\n");
  const loads = [...fonts]
    .map(
      (f) =>
        `load${f}("normal", { subsets: ["latin"], weights: ${f === "Anton" ? '["400"]' : f === "Inter" ? '["400","700","900"]' : '["500","700"]'} });`,
    )
    .join("\n");
  return {
    imports:
      imports +
      (customFonts.length ? '\nimport {loadFont as loadBrandFont} from "@remotion/fonts";' : ""),
    loads:
      loads + (customFonts.length ? "\nawait Promise.all([" + customFonts.join(", ") + "]);" : ""),
    base: format(base),
    forElement,
    vars,
  };
}
