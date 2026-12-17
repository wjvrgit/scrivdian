const FRONTMATTER = /^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/;

/** Splits a note into its frontmatter block (closing line included) and the text after it. */
export function splitFrontmatter(text: string): [string, string] {
  const match = text.match(FRONTMATTER);
  return match ? [match[0], text.slice(match[0].length)] : ["", text];
}

/** Puts text below a frontmatter block; the block always ends with a line break. */
export function joinFrontmatter(frontmatter: string, body: string): string {
  if (frontmatter && !/\n$/.test(frontmatter)) frontmatter += "\n";
  return frontmatter + body;
}

/** Counts the words of the running text: no frontmatter, annotations, comments or link targets. */
export function countWords(text: string): number {
  const body = splitFrontmatter(text)[1]
    .replace(/%%[\s\S]*?%%/g, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/\[\[[^\]|]*\|/g, "[[") // [[target|alias]] counts as the alias
    .replace(/\]\([^)\s]*(?:\s+"[^"]*")?\)/g, "]") // [text](url) counts as the text
    .replace(/\b(?:https?|obsidian):\/\/\S+/g, "url"); // a bare url is one word
  const words = body.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu);
  return words ? words.length : 0;
}

export interface Range {
  start: number;
  end: number;
}

/** The annotation (%%…%%, markers included) that contains `offset`, or null. */
export function findAnnotationAt(text: string, offset: number): Range | null {
  let from = 0;
  for (;;) {
    const start = text.indexOf("%%", from);
    if (start < 0) return null;
    const close = text.indexOf("%%", start + 2);
    if (close < 0) return null;
    const end = close + 2;
    if (offset >= start && offset <= end) return { start, end };
    if (offset < start) return null;
    from = end;
  }
}

/**
 * Wraps a selection in annotation markers, or removes them when the selection already has annotations.
 * Returns null when the selection covers only part of an annotation (odd number of markers).
 */
export function toggleAnnotationText(selection: string): string | null {
  const markers = selection.split("%%").length - 1;
  if (markers === 0) return `%%${selection}%%`;
  if (markers % 2 === 1) return null;
  return selection.split("%%").join("");
}

/** A colour as #rrggbb, which is what a colour picker needs; anything unreadable becomes grey. */
export function toHex6(color: string): string {
  const c = (color ?? "").trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(c)) return c;
  if (/^#[0-9a-f]{8}$/.test(c)) return c.slice(0, 7);
  if (/^#[0-9a-f]{3,4}$/.test(c)) return "#" + c[1] + c[1] + c[2] + c[2] + c[3] + c[3];
  return "#888888";
}

/** Makes a note title safe to use as a file name. */
export function cleanFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").trim();
}

export function joinPath(...parts: string[]): string {
  return parts
    .join("/")
    .split("/")
    .filter((p) => p !== "" && p !== ".")
    .join("/");
}

export function dirname(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "/" : path.slice(0, i);
}

export function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

export function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

export function timestamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export function formatNumber(n: number): string {
  return n.toLocaleString();
}

/**
 * The element an event happened on. Checked by shape rather than with `instanceof Element`,
 * which fails for elements of a pop-out window on older versions of Obsidian.
 */
export function eventElement(evt: Event): Element | null {
  const target = evt.target as Partial<Element> | null;
  return target && typeof target.closest === "function" ? (target as Element) : null;
}

/** A frontmatter value as text; lists and objects have no text of their own. */
export function scalarText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}
