import { App, TFile, TFolder } from "obsidian";
import { FlatScene, flattenScenes, nestScenes } from "./scenes";
import { joinPath } from "./util";

export type { FlatScene } from "./scenes";
export { reorderScenes } from "./scenes";

export interface LongformProject {
  index: TFile;
  scenes: FlatScene[];
}

/** Zoekt het Longform-project waarvan `folder` de scènemap is. */
export function findLongformProject(
  app: App,
  folder: TFolder,
  overrides: Map<TFile, FlatScene[]>,
): LongformProject | null {
  for (const file of app.vault.getMarkdownFiles()) {
    const lf = app.metadataCache.getFileCache(file)?.frontmatter?.longform;
    if (!lf || lf.format !== "scenes" || !Array.isArray(lf.scenes)) continue;
    const base = !file.parent || file.parent.isRoot() ? "" : file.parent.path;
    const sceneFolder = joinPath(base, String(lf.sceneFolder ?? "/")) || "/";
    if (sceneFolder !== folder.path) continue;
    return { index: file, scenes: overrides.get(file) ?? flattenScenes(lf.scenes) };
  }
  return null;
}

export async function writeScenes(app: App, index: TFile, scenes: FlatScene[]) {
  await app.fileManager.processFrontMatter(index, (fm) => {
    if (!fm.longform || typeof fm.longform !== "object") return;
    fm.longform.scenes = nestScenes(scenes);
  });
}
