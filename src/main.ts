import {
  Editor,
  FileView,
  MarkdownView,
  Notice,
  Plugin,
  normalizePath,
  TAbstractFile,
  TFile,
  TFolder,
  Vault,
  WorkspaceLeaf,
  debounce,
} from "obsidian";
import { around } from "monkey-around";
import { CorkboardView } from "./corkboard";
import { InspectorView } from "./inspector";
import { FlatScene, LongformProject, writeScenes } from "./longform";
import { InspectorSettingTab } from "./settings";
import { SnapshotModal, Snapshots } from "./snapshots";
import {
  ALL_FIELDS,
  DEFAULT_SETTINGS,
  Features,
  Field,
  ItemData,
  LabelDef,
  PluginData,
  Settings,
  TextField,
  VIEW_CORKBOARD,
  VIEW_INSPECTOR,
} from "./types";
import { basename, countWords, dirname, eventElement, findAnnotationAt, scalarText, toggleAnnotationText } from "./util";

type Pending = Partial<Record<Field, string>>;

export default class ScrivdianPlugin extends Plugin {
  settings: Settings = structuredCloneSettings(DEFAULT_SETTINGS);
  items: Record<string, ItemData> = {};
  order: Record<string, string[]> = {};
  target: TAbstractFile | null = null;
  snapshots!: Snapshots;
  /** Scene order that has been written but is not in the metadata cache yet. */
  longformOverrides = new Map<TFile, FlatScene[]>();

  private pending = new Map<TFile, Pending>();
  /** Latest values entered; they win over the (slow) metadata cache until it catches up. */
  private overrides = new Map<TFile, Pending>();
  private inFlight = new Map<TFile, number>();
  /** Changes that could not be written to frontmatter (invalid YAML); retried when the file changes. */
  private failed = new Map<TFile, Pending>();
  private watchedDocs = new WeakSet<Document>();
  private failedNotified = new Set<TFile>();
  private longformWrites = new Map<TFile, number>();
  private flushTimer: number | null = null;
  private ribbons: Record<string, HTMLElement> = {};
  private binderTarget: WorkspaceLeaf | null = null;
  private statusBarEl: HTMLElement | null = null;

  private saveDataSoon = debounce(() => void this.persist(), 500, true);
  /** For text fields in the settings: do not write and refresh everything on every keystroke. */
  saveSettingsSoon = debounce(() => void this.saveSettings(), 600, true);
  private recountSoon = debounce(() => this.eachInspector((v) => v.updateWordCount()), 400, true);

  async onload() {
    const firstRun = await this.loadPluginData();
    this.snapshots = new Snapshots(this.app, this);

    this.registerView(VIEW_INSPECTOR, (leaf) => new InspectorView(leaf, this));
    this.registerView(VIEW_CORKBOARD, (leaf) => new CorkboardView(leaf, this));
    this.addSettingTab(new InspectorSettingTab(this.app, this));
    this.addCommands();
    this.patchGetLeaf();

    // Follow the open note.
    this.registerEvent(
      this.app.workspace.on("file-open", (file) => {
        if (file) this.setTarget(file);
      }),
    );
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", (leaf) => {
        const view = leaf?.view;
        if (view instanceof FileView && view.file) this.setTarget(view.file);
      }),
    );
    this.registerEvent(this.app.workspace.on("layout-change", () => this.markBinderTarget()));
    this.registerEvent(
      this.app.workspace.on("editor-change", (_editor, info) => {
        const file = info.file;
        if (this.settings.features.targets && file && this.inspectorTargets().includes(file)) this.recountSoon();
      }),
    );

    // A click on a folder in the file explorer, in every window that is or will be open.
    for (const doc of this.documents()) this.watchFolderClicks(doc);
    this.app.workspace.onLayoutReady(() => {
      for (const doc of this.documents()) this.watchFolderClicks(doc);
    });
    this.registerEvent(
      this.app.workspace.on("window-open", (_w, win) => {
        this.watchFolderClicks(win.document);
        win.document.body.classList.toggle("scrivdian-annotations", this.settings.features.annotations);
      }),
    );

    this.registerEvent(
      this.app.workspace.on("file-menu", (menu, file) => {
        const f = this.settings.features;
        if (f.inspector) {
          menu.addItem((item) =>
            item
              .setTitle("Show in Inspector")
              .setIcon("book-open")
              .onClick(async () => {
                this.setTarget(file);
                await this.activateInspector();
                // Asking for a specific note or folder wins over a pin.
                this.eachInspector((v) => v.unpin());
              }),
          );
        }
        if (f.corkboard && file instanceof TFolder) {
          menu.addItem((item) =>
            item
              .setTitle("Open as corkboard")
              .setIcon("layout-grid")
              .onClick(() => void this.openCorkboard(file)),
          );
        }
        if (f.snapshots && file instanceof TFile && file.extension === "md") {
          menu.addItem((item) =>
            item
              .setTitle("Snapshots…")
              .setIcon("camera")
              .onClick(() => new SnapshotModal(this.app, this, file).open()),
          );
        }
      }),
    );

    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => this.onRename(file, oldPath)));
    this.registerEvent(this.app.vault.on("delete", (file) => this.onDelete(file)));
    this.registerEvent(this.app.vault.on("create", (file) => this.eachCorkboard((v) => v.onVaultChange(file.path))));
    this.registerEvent(
      this.app.vault.on("modify", (file) => {
        if (!this.settings.features.targets) return;
        const affected = this.inspectorTargets().some(
          (t) => t === file || (t instanceof TFolder && (t.isRoot() || file.path.startsWith(t.path + "/"))),
        );
        if (affected) this.recountSoon();
      }),
    );
    this.registerEvent(
      this.app.metadataCache.on("changed", (file) => {
        const retry = this.failed.get(file);
        if (retry) {
          // The note changed (the YAML may have been fixed): retry the change we kept.
          this.failed.delete(file);
          this.pending.set(file, { ...retry, ...this.pending.get(file) });
          this.scheduleFlush(50);
        } else if (!this.pending.has(file) && !this.inFlight.get(file)) {
          this.overrides.delete(file);
        }
        if (!this.longformWrites.get(file)) this.longformOverrides.delete(file);
        this.notifyChanged(file);
        this.eachCorkboard((v) => v.onMetadataChange(file));
      }),
    );

    this.register(() => this.setAnnotationClass(false));

    this.app.workspace.onLayoutReady(() => {
      const active = this.app.workspace.getActiveFile();
      if (active) this.setTarget(active);
      this.applyFeatures();
      if (firstRun && this.settings.features.inspector) void this.activateInspector();
    });
  }

  onunload() {
    this.saveDataSoon.cancel();
    this.saveSettingsSoon.cancel();
    this.recountSoon.cancel();
    void this.flushFrontmatter();
    void this.persist();
    this.setBinderTarget(null);
  }

  // ------------------------------------------------------------ commands

  private addCommands() {
    const when = (feature: keyof Features, run: () => void) => (checking: boolean) => {
      if (!this.settings.features[feature]) return false;
      if (!checking) run();
      return true;
    };

    this.addCommand({
      id: "open",
      name: "Open Inspector",
      checkCallback: when("inspector", () => void this.activateInspector()),
    });
    this.addCommand({
      id: "focus-synopsis",
      name: "Go to synopsis",
      checkCallback: when("inspector", () => void this.activateInspector("synopsis")),
    });
    this.addCommand({
      id: "focus-notes",
      name: "Go to notes",
      checkCallback: when("inspector", () => void this.activateInspector("notes")),
    });
    this.addCommand({
      id: "open-corkboard",
      name: "Open corkboard for the current folder",
      checkCallback: when("corkboard", () => void this.openCorkboard(this.currentFolder())),
    });
    this.addCommand({
      id: "snapshot",
      name: "Take a snapshot of the current note",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!this.settings.features.snapshots || !file || file.extension !== "md") return false;
        if (!checking) void this.snapshots.create(file);
        return true;
      },
    });
    this.addCommand({
      id: "show-snapshots",
      name: "Show snapshots of the current note",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!this.settings.features.snapshots || !file || file.extension !== "md") return false;
        if (!checking) new SnapshotModal(this.app, this, file).open();
        return true;
      },
    });
    this.addCommand({
      id: "toggle-annotation",
      name: "Toggle inline annotation",
      editorCheckCallback: (checking, editor) => {
        if (!this.settings.features.annotations) return false;
        if (!checking) toggleAnnotation(editor);
        return true;
      },
    });
    this.addCommand({
      id: "binder-target-here",
      name: "Binder target: open files in this pane from now on",
      checkCallback: when("binderTarget", () => {
        const leaf = this.app.workspace.getMostRecentLeaf();
        if (leaf) this.setBinderTarget(leaf);
      }),
    });
    this.addCommand({
      id: "binder-lock",
      name: "Binder target: lock this pane and open files in the other",
      checkCallback: when("binderTarget", () => this.lockAndTargetOther()),
    });
    this.addCommand({
      id: "binder-clear",
      name: "Clear binder target",
      checkCallback: (checking) => {
        if (!this.settings.features.binderTarget || !this.binderTarget) return false;
        if (!checking) this.setBinderTarget(null);
        return true;
      },
    });
  }

  // ---------------------------------------------------------------- data

  private async loadPluginData(): Promise<boolean> {
    let raw = (await this.loadData()) as Partial<PluginData> | null;
    let imported = false;
    if (raw == null) {
      raw = await this.importLegacyData();
      imported = raw != null;
    }
    const saved: Partial<Settings> = raw?.settings ?? {};
    this.settings = {
      ...structuredCloneSettings(DEFAULT_SETTINGS),
      ...saved,
      features: { ...DEFAULT_SETTINGS.features, ...(saved.features ?? {}) },
    };
    this.items = raw?.items ?? {};
    this.order = raw?.order ?? {};
    if (imported) {
      await this.persist();
      new Notice(
        "Scrivdian took over your synopses, notes and settings from Scrivener Inspector. " +
          "You can now disable and remove the old plugin.",
        12000,
      );
    }
    return raw == null || imported;
  }

  /** Before 1.2.0 the plugin id was "scrivener-inspector"; take over its data once, on first run. */
  private async importLegacyData(): Promise<Partial<PluginData> | null> {
    const path = normalizePath(`${this.app.vault.configDir}/plugins/scrivener-inspector/data.json`);
    try {
      if (!(await this.app.vault.adapter.exists(path))) return null;
      const data: unknown = JSON.parse(await this.app.vault.adapter.read(path));
      return data && typeof data === "object" ? data : null;
    } catch (err) {
      console.error("Scrivdian: could not import data from Scrivener Inspector", err);
      return null;
    }
  }

  private async persist() {
    const data: PluginData = { settings: this.settings, items: this.items, order: this.order };
    await this.saveData(data);
  }

  async saveSettings() {
    await this.persist();
    this.applyFeatures();
  }

  /** Brings ribbon icons, panels and styles in line with the feature toggles. */
  applyFeatures() {
    const f = this.settings.features;
    this.toggleRibbon("inspector", f.inspector, "book-open", "Inspector (synopsis & notes)", () =>
      void this.activateInspector(),
    );
    this.toggleRibbon("corkboard", f.corkboard, "layout-grid", "Corkboard for the current folder", () =>
      void this.openCorkboard(this.currentFolder()),
    );
    if (!f.inspector) this.app.workspace.detachLeavesOfType(VIEW_INSPECTOR);
    if (!f.corkboard) this.app.workspace.detachLeavesOfType(VIEW_CORKBOARD);
    this.setAnnotationClass(f.annotations);
    if (!f.binderTarget) this.setBinderTarget(null);
    this.refreshAll();
  }

  /** The document of every open window: the main one and the pop-outs. */
  private documents(): Set<Document> {
    const docs = new Set<Document>([activeDocument]);
    this.app.workspace.iterateAllLeaves((leaf) => {
      const doc = leaf.view?.containerEl?.ownerDocument;
      if (doc) docs.add(doc);
    });
    return docs;
  }

  /** Pop-out windows too: every window has its own body. */
  private setAnnotationClass(on: boolean) {
    const bodies = [...this.documents()].map((doc) => doc.body);
    bodies.forEach((body) => body.classList.toggle("scrivdian-annotations", on));
  }

  private toggleRibbon(key: string, on: boolean, icon: string, title: string, run: () => void) {
    if (on && !this.ribbons[key]) this.ribbons[key] = this.addRibbonIcon(icon, title, run);
    if (!on && this.ribbons[key]) {
      this.ribbons[key].remove();
      delete this.ribbons[key];
    }
  }

  usesFrontmatter(target: TAbstractFile, field: Field): target is TFile {
    if (!(target instanceof TFile) || target.extension !== "md") return false;
    if (field === "synopsis") return this.settings.synopsisStorage === "frontmatter";
    if (field === "notes") return this.settings.notesStorage === "frontmatter";
    return true;
  }

  keyFor(field: Field): string {
    const s = this.settings;
    const keys: Record<Field, string> = {
      synopsis: s.synopsisKey,
      notes: s.notesKey,
      status: s.statusKey,
      label: s.labelKey,
      target: s.targetKey,
    };
    return (keys[field] ?? "").trim() || DEFAULT_SETTINGS[`${field}Key` as const];
  }

  storageLabel(target: TAbstractFile, field: Field): string {
    if (!this.usesFrontmatter(target, field)) return "plugin data";
    const unsaved = this.failed.get(target)?.[field] !== undefined;
    return `frontmatter: ${this.keyFor(field)}${unsaved ? " · not saved" : ""}`;
  }

  read(target: TAbstractFile, field: Field): string {
    if (this.usesFrontmatter(target, field)) {
      const override = this.overrides.get(target)?.[field];
      if (override !== undefined) return override;
      const value: unknown = this.app.metadataCache.getFileCache(target)?.frontmatter?.[this.keyFor(field)];
      if (Array.isArray(value)) return value.map(scalarText).join("\n");
      return scalarText(value);
    }
    return this.items[target.path]?.[field] ?? "";
  }

  write(target: TAbstractFile, field: Field, value: string) {
    if (this.usesFrontmatter(target, field)) {
      this.pending.set(target, { ...this.pending.get(target), [field]: value });
      this.overrides.set(target, { ...this.overrides.get(target), [field]: value });
      // An earlier failed change to this file goes along in the same attempt.
      const retry = this.failed.get(target);
      if (retry) {
        this.failed.delete(target);
        this.pending.set(target, { ...retry, ...this.pending.get(target) });
      }
      this.scheduleFlush(field === "synopsis" || field === "notes" ? 700 : 50);
    } else {
      const item = { ...this.items[target.path] };
      if (value.trim() === "") delete item[field];
      else item[field] = value;
      if (Object.keys(item).length === 0) delete this.items[target.path];
      else this.items[target.path] = item;
      this.saveDataSoon();
    }
    this.notifyChanged(target);
  }

  private scheduleFlush(delay: number) {
    if (this.flushTimer !== null) window.clearTimeout(this.flushTimer);
    this.flushTimer = window.setTimeout(() => void this.flushFrontmatter(), delay);
  }

  private async flushFrontmatter() {
    if (this.flushTimer !== null) {
      window.clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    const batch = [...this.pending];
    this.pending.clear();
    for (const [file, fields] of batch) {
      if (this.app.vault.getAbstractFileByPath(file.path) !== file) continue; // deleted in the meantime
      this.inFlight.set(file, (this.inFlight.get(file) ?? 0) + 1);
      try {
        await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
          for (const field of ALL_FIELDS) {
            const value = fields[field];
            if (value === undefined) continue;
            const key = this.keyFor(field);
            if (field === "target") {
              const n = parseInt(value, 10);
              if (Number.isFinite(n) && n > 0) fm[key] = n;
              else delete fm[key];
            } else if (value.trim() === "") delete fm[key];
            else fm[key] = value;
          }
        });
        // After an earlier failure the "not saved" mark has to go, also when the note itself
        // did not change and Obsidian therefore reports nothing.
        if (this.failedNotified.delete(file)) this.notifyChanged(file);
      } catch (err) {
        console.error("Scrivdian: saving to frontmatter failed", err);
        // The text stays in the panel (marked as not saved) and is written again as soon as
        // the note changes, for example after the YAML has been fixed.
        this.failed.set(file, { ...this.failed.get(file), ...fields });
        if (!this.failedNotified.has(file)) {
          this.failedNotified.add(file);
          new Notice(
            `Scrivdian could not save to the frontmatter of "${file.basename}". Fix the YAML at the top of the note; ` +
              "the text in the panel will then be saved.",
            10000,
          );
        }
        this.notifyChanged(file);
      } finally {
        const left = (this.inFlight.get(file) ?? 1) - 1;
        if (left <= 0) this.inFlight.delete(file);
        else this.inFlight.set(file, left);
      }
    }
  }

  /** The labels that can be chosen: named, and each name once. */
  labels(): LabelDef[] {
    const seen = new Set<string>();
    return this.settings.labels.filter((l) => l.name && !seen.has(l.name) && !!seen.add(l.name));
  }

  labelColor(name: string): string | null {
    return (name && this.settings.labels.find((l: LabelDef) => l.name === name)?.color) || null;
  }

  /** What the Inspector panels are showing right now (a pinned panel can differ from the target). */
  private inspectorTargets(): TAbstractFile[] {
    const shown: TAbstractFile[] = [];
    this.eachInspector((v) => {
      const t = v.current();
      if (t) shown.push(t);
    });
    return shown;
  }

  async wordCount(target: TAbstractFile): Promise<number | null> {
    if (target instanceof TFile) {
      return target.extension === "md" ? countWords(await this.currentText(target)) : null;
    }
    if (!(target instanceof TFolder)) return null;
    const files: TFile[] = [];
    Vault.recurseChildren(target, (f) => {
      if (f instanceof TFile && f.extension === "md" && !this.snapshots.isSnapshotPath(f.path)) files.push(f);
    });
    const counts = await Promise.all(files.map(async (f) => countWords(await this.currentText(f))));
    return counts.reduce((sum, n) => sum + n, 0);
  }

  /** The text as it is in the editor right now, even if Obsidian has not written it to disk yet. */
  async currentText(file: TFile, cached = true): Promise<string> {
    const open = this.app.workspace
      .getLeavesOfType("markdown")
      .map((l) => l.view)
      .find((v): v is MarkdownView => v instanceof MarkdownView && v.file === file);
    if (open) return open.editor.getValue();
    return cached ? this.app.vault.cachedRead(file) : this.app.vault.read(file);
  }

  /** Writes a new scene order to the Longform index file; the board shows it right away. */
  async writeLongformScenes(project: LongformProject, scenes: FlatScene[]) {
    const { index } = project;
    this.longformOverrides.set(index, scenes);
    this.longformWrites.set(index, (this.longformWrites.get(index) ?? 0) + 1);
    try {
      await writeScenes(this.app, index, scenes);
    } catch (err) {
      console.error("Scrivdian: saving the Longform order failed", err);
      this.longformOverrides.delete(index);
      new Notice("The new order could not be written to the Longform index file.");
      this.eachCorkboard((v) => v.renderSoon());
    } finally {
      const left = (this.longformWrites.get(index) ?? 1) - 1;
      if (left <= 0) this.longformWrites.delete(index);
      else this.longformWrites.set(index, left);
    }
  }

  setOrder(folder: TFolder, names: string[]) {
    this.order[folder.path] = names;
    this.saveDataSoon();
  }

  // ------------------------------------------------------------- events

  private watchFolderClicks(doc: Document) {
    if (this.watchedDocs.has(doc)) return;
    this.watchedDocs.add(doc);
    this.registerDomEvent(
      doc,
      "click",
      (evt: MouseEvent) => {
        const el = eventElement(evt);
        if (!el) return;
        // The arrow only collapses and expands; that does not count as choosing the folder.
        if (el.closest(".collapse-icon, .nav-folder-collapse-indicator")) return;
        const path = el.closest(".nav-folder-title")?.getAttribute("data-path");
        if (path == null) return;
        const folder = path === "/" || path === "" ? this.app.vault.getRoot() : this.app.vault.getAbstractFileByPath(path);
        if (!(folder instanceof TFolder)) return;
        if (this.settings.followFolderClicks) this.setTarget(folder);
        if (this.settings.features.corkboard && this.settings.corkboardOnFolderClick) {
          void this.openCorkboard(folder);
        }
      },
      true,
    );
  }

  private onRename(file: TAbstractFile, oldPath: string) {
    let changed = false;
    const rekey = <T>(map: Record<string, T>) => {
      if (map[oldPath] !== undefined) {
        map[file.path] = map[oldPath];
        delete map[oldPath];
        changed = true;
      }
      if (file instanceof TFolder) {
        const prefix = oldPath + "/";
        for (const key of Object.keys(map)) {
          if (!key.startsWith(prefix)) continue;
          map[file.path + "/" + key.slice(prefix.length)] = map[key];
          delete map[key];
          changed = true;
        }
      }
    };
    rekey(this.items);
    rekey(this.order);

    // Update the parent folder's own card order.
    const oldParent = dirname(oldPath);
    const list = this.order[oldParent];
    const i = list ? list.indexOf(basename(oldPath)) : -1;
    if (list && i >= 0) {
      if (dirname(file.path) === oldParent) list[i] = file.name;
      else list.splice(i, 1);
      changed = true;
    }
    if (changed) this.saveDataSoon();

    if (file instanceof TFile && this.settings.features.snapshots) void this.snapshots.onRename(file, oldPath);
    this.eachInspector((v) => v.onRenamed(file, oldPath));
    this.eachCorkboard((v) => v.onRename(file, oldPath));
  }

  private onDelete(file: TAbstractFile) {
    let changed = false;
    const prefix = file.path + "/";
    for (const map of [this.items, this.order] as Record<string, unknown>[]) {
      for (const key of Object.keys(map)) {
        if (key === file.path || (file instanceof TFolder && key.startsWith(prefix))) {
          delete map[key];
          changed = true;
        }
      }
    }
    const list = this.order[dirname(file.path)];
    const i = list ? list.indexOf(basename(file.path)) : -1;
    if (list && i >= 0) {
      list.splice(i, 1);
      changed = true;
    }
    if (changed) this.saveDataSoon();
    if (file instanceof TFile) {
      this.pending.delete(file);
      this.overrides.delete(file);
      this.failed.delete(file);
      this.failedNotified.delete(file);
    }
    const t = this.target;
    if (t && (t === file || t.path.startsWith(prefix))) this.target = null;
    this.eachInspector((v) => v.onDeleted(file));
    this.eachInspector((v) => v.render());
    this.eachCorkboard((v) => v.onVaultChange(file.path));
  }

  // --------------------------------------------------------------- views

  setTarget(target: TAbstractFile | null) {
    if (target === this.target) return;
    this.target = target;
    this.eachInspector((v) => v.render());
    this.eachCorkboard((v) => v.markSelection());
  }

  currentFolder(): TFolder {
    const t = this.target ?? this.app.workspace.getActiveFile();
    if (t instanceof TFolder) return t;
    return t?.parent ?? this.app.vault.getRoot();
  }

  private eachInspector(fn: (view: InspectorView) => void) {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_INSPECTOR)) {
      if (leaf.view instanceof InspectorView) fn(leaf.view);
    }
  }

  private eachCorkboard(fn: (view: CorkboardView) => void) {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_CORKBOARD)) {
      if (leaf.view instanceof CorkboardView) fn(leaf.view);
    }
  }

  /** The data of one note or folder changed. */
  notifyChanged(item: TAbstractFile) {
    this.eachInspector((v) => {
      if (v.current() === item) v.render();
    });
    this.eachCorkboard((v) => v.updateCard(item));
  }

  refreshAll() {
    this.eachInspector((v) => v.render());
    this.eachCorkboard((v) => v.renderSoon());
  }

  async activateInspector(focus?: TextField) {
    const { workspace } = this.app;
    let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(VIEW_INSPECTOR)[0] ?? null;
    if (!leaf) {
      leaf = workspace.getRightLeaf(false);
      if (!leaf) return;
      await leaf.setViewState({ type: VIEW_INSPECTOR, active: false });
    }
    await workspace.revealLeaf(leaf);
    if (focus && leaf.view instanceof InspectorView) leaf.view.focusField(focus);
  }

  async openCorkboard(folder: TFolder) {
    const { workspace } = this.app;
    const leaf = workspace.getLeavesOfType(VIEW_CORKBOARD)[0] ?? workspace.getLeaf("tab");
    await leaf.setViewState({ type: VIEW_CORKBOARD, active: true, state: { folder: folder.path } });
    await workspace.revealLeaf(leaf);
    this.setTarget(folder);
  }

  // ------------------------------------------------------ binder target

  private liveBinderTarget(): WorkspaceLeaf | null {
    const target = this.binderTarget;
    if (!target || !this.settings.features.binderTarget) return null;
    let alive = false;
    this.app.workspace.iterateAllLeaves((leaf) => {
      if (leaf === target) alive = true;
    });
    if (!alive) this.setBinderTarget(null);
    return alive ? target : null;
  }

  /**
   * Files that would open "in the current pane" (file explorer, Longform, quick switcher, links)
   * go to the binder target for as long as one is set.
   */
  private patchGetLeaf() {
    const liveTarget = () => this.liveBinderTarget();
    type GetLeaf = (...args: unknown[]) => WorkspaceLeaf;
    // monkey-around also removes the patch cleanly when another plugin has patched on top of it.
    const uninstall = around(this.app.workspace as unknown as { getLeaf: GetLeaf }, {
      getLeaf(next: GetLeaf): GetLeaf {
        return function (this: unknown, ...args: unknown[]) {
          if (args[0] === undefined || args[0] === false) {
            const target = liveTarget();
            if (target) return target;
          }
          return next.apply(this, args);
        };
      },
    });
    this.register(uninstall);
  }

  setBinderTarget(leaf: WorkspaceLeaf | null) {
    if (leaf === this.binderTarget) return;
    this.binderTarget = leaf;
    this.markBinderTarget();
    if (leaf) new Notice("Binder target set: files now open in that pane.");
  }

  private markBinderTarget() {
    const target = this.binderTarget;
    this.app.workspace.iterateAllLeaves((leaf) => {
      leaf.view?.containerEl?.toggleClass("scrivdian-binder-target", leaf === target);
    });
    if (target && !this.statusBarEl) {
      const el = this.addStatusBarItem();
      el.addClass("mod-clickable");
      el.setText("Binder target active ✕");
      el.setAttribute("aria-label", "Click to clear the binder target");
      el.addEventListener("click", () => this.setBinderTarget(null));
      this.statusBarEl = el;
    } else if (!target && this.statusBarEl) {
      this.statusBarEl.remove();
      this.statusBarEl = null;
    }
  }

  private lockAndTargetOther() {
    const { workspace } = this.app;
    const here = workspace.getMostRecentLeaf();
    if (!here) return;
    here.setPinned(true);
    const others: WorkspaceLeaf[] = [];
    workspace.iterateRootLeaves((leaf) => {
      if (leaf !== here && !leaf.getViewState().pinned) others.push(leaf);
    });
    const parentOf = (leaf: WorkspaceLeaf) => (leaf as unknown as { parent?: unknown }).parent;
    const other =
      others.find((leaf) => parentOf(leaf) !== parentOf(here)) ?? workspace.createLeafBySplit(here, "vertical");
    this.setBinderTarget(other);
  }
}

function structuredCloneSettings(s: Settings): Settings {
  return JSON.parse(JSON.stringify(s)) as Settings;
}

/** Adds or removes %%…%% (Obsidian comments, which Longform can leave out when compiling). */
function toggleAnnotation(editor: Editor) {
  const selection = editor.getSelection();
  if (selection) {
    const replaced = toggleAnnotationText(selection);
    if (replaced === null) {
      new Notice("The selection covers only part of an annotation. Select the whole annotation, or plain text only.");
      return;
    }
    editor.replaceSelection(replaced);
    return;
  }
  // No selection: if the cursor is inside an annotation (also across lines), remove the markers.
  const text = editor.getValue();
  const offset = editor.posToOffset(editor.getCursor());
  const range = findAnnotationAt(text, offset);
  if (range) {
    const inner = text.slice(range.start + 2, range.end - 2);
    editor.replaceRange(inner, editor.offsetToPos(range.start), editor.offsetToPos(range.end));
    const caret = Math.max(range.start, Math.min(offset - 2, range.start + inner.length));
    editor.setCursor(editor.offsetToPos(caret));
    return;
  }
  const cursor = editor.getCursor();
  editor.replaceRange("%%%%", cursor);
  editor.setCursor({ line: cursor.line, ch: cursor.ch + 2 });
}
