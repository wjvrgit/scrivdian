import type { LabelDef } from "./types";

const FRONTMATTER = /^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/;

/** Splitst een notitie in het frontmatter-blok (met afsluitende regel) en de tekst erna. */
export function splitFrontmatter(text: string): [string, string] {
  const match = text.match(FRONTMATTER);
  return match ? [match[0], text.slice(match[0].length)] : ["", text];
}

/** Zet tekst onder een frontmatter-blok; het blok eindigt altijd op een regeleinde. */
export function joinFrontmatter(frontmatter: string, body: string): string {
  if (frontmatter && !/\n$/.test(frontmatter)) frontmatter += "\n";
  return frontmatter + body;
}

/** Telt woorden in de lopende tekst: zonder frontmatter, annotaties, commentaar en linkdoelen. */
export function countWords(text: string): number {
  const body = splitFrontmatter(text)[1]
    .replace(/%%[\s\S]*?%%/g, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/\[\[[^\]|]*\|/g, "[[") // [[doel|alias]] telt als alias
    .replace(/\]\([^)\s]*(?:\s+"[^"]*")?\)/g, "]") // [tekst](url) telt als tekst
    .replace(/\b(?:https?|obsidian):\/\/\S+/g, "url"); // een kale url is één woord
  const words = body.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu);
  return words ? words.length : 0;
}

export interface Range {
  start: number;
  end: number;
}

/** De annotatie (%%…%%, tekens inbegrepen) waarin `offset` valt, of null. */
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
 * Zet annotatietekens om een selectie, of haalt ze weg als de selectie al annotaties bevat.
 * Geeft null als de selectie een annotatie maar half raakt (oneven aantal tekens).
 */
export function toggleAnnotationText(selection: string): string | null {
  const markers = selection.split("%%").length - 1;
  if (markers === 0) return `%%${selection}%%`;
  if (markers % 2 === 1) return null;
  return selection.split("%%").join("");
}

export function parseLabels(text: string): LabelDef[] {
  const labels: LabelDef[] = [];
  for (const line of text.split("\n")) {
    const [rawName, rawColor] = line.split("|").map((p) => p.trim());
    if (!rawName || labels.some((l) => l.name === rawName)) continue;
    const color = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(rawColor ?? "") ? rawColor : "#888888";
    labels.push({ name: rawName, color });
  }
  return labels;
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
  return n.toLocaleString("nl-NL");
}
