import { App, TFile, TFolder } from "obsidian";
import { FlatScene, flattenScenes, nestScenes } from "./scenes";
import { joinPath } from "./util";

export type { FlatScene } from "./scenes";
export { reorderScenes } from "./scenes";

export interface LongformProject {
  index: TFile;
  scenes: FlatScene[];
}

/** The `longform` entry of a note's frontmatter, if it has one. */
function longformOf(frontmatter: Record<string, unknown> | undefined): Record<string, unknown> | null {
  const lf: unknown = frontmatter?.longform;
  return lf && typeof lf === "object" && !Array.isArray(lf) ? (lf as Record<string, unknown>) : null;
}

/** Finds the Longform project whose scene folder is `folder`. */
export function findLongformProject(
  app: App,
  folder: TFolder,
  overrides: Map<TFile, FlatScene[]>,
): LongformProject | null {
  for (const file of app.vault.getMarkdownFiles()) {
    const lf = longformOf(app.metadataCache.getFileCache(file)?.frontmatter);
    if (!lf || lf.format !== "scenes" || !Array.isArray(lf.scenes)) continue;
    const base = !file.parent || file.parent.isRoot() ? "" : file.parent.path;
    const sceneFolder = joinPath(base, typeof lf.sceneFolder === "string" ? lf.sceneFolder : "/") || "/";
    if (sceneFolder !== folder.path) continue;
    return { index: file, scenes: overrides.get(file) ?? flattenScenes(lf.scenes) };
  }
  return null;
}

export async function writeScenes(app: App, index: TFile, scenes: FlatScene[]) {
  await app.fileManager.processFrontMatter(index, (fm: Record<string, unknown>) => {
    const lf = longformOf(fm);
    if (lf) lf.scenes = nestScenes(scenes);
  });
}
