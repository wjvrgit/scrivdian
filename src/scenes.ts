export interface FlatScene {
  name: string;
  indent: number;
}

/** Longform bewaart inspringing als geneste lijsten: ["A", ["B", "C"], "D"]. */
export function flattenScenes(value: unknown, indent = 0, out: FlatScene[] = []): FlatScene[] {
  if (!Array.isArray(value)) return out;
  for (const el of value) {
    if (Array.isArray(el)) flattenScenes(el, indent + 1, out);
    else if (el != null) out.push({ name: String(el), indent });
  }
  return out;
}

export function nestScenes(flat: FlatScene[]): unknown[] {
  const result: unknown[] = [];
  const nestingAt: unknown[][] = [result];
  let currentIndent = 0;
  let current = result;
  for (const { name, indent } of flat) {
    if (indent > currentIndent) {
      while (currentIndent < indent) {
        currentIndent++;
        const next: unknown[] = [];
        current.push(next);
        nestingAt[currentIndent] = next;
        current = next;
      }
    } else if (indent < currentIndent) {
      current = nestingAt[indent];
      currentIndent = indent;
    }
    current.push(name);
  }
  return result;
}

/**
 * Zet de scènes die een kaartje hebben in de nieuwe volgorde. Elke scène houdt zijn eigen
 * inspringing; scènes zonder kaartje (bestand ontbreekt) blijven op hun plek staan.
 */
export function reorderScenes(scenes: FlatScene[], orderedNames: string[]): FlatScene[] {
  const indentOf = new Map(scenes.map((s) => [s.name, s.indent]));
  const queue = orderedNames.filter((n) => indentOf.has(n));
  const moving = new Set(queue);
  return scenes.map((s) => {
    if (!moving.has(s.name)) return s;
    const name = queue.shift() as string;
    return { name, indent: indentOf.get(name) ?? 0 };
  });
}
