import {
  Editor,
  FileView,
  MarkdownView,
  Notice,
  Plugin,
  TAbstractFile,
  TFile,
  TFolder,
  Vault,
  WorkspaceLeaf,
  debounce,
} from "obsidian";
import { CorkboardView } from "./corkboard";
import { InspectorView } from "./inspector";
import { FlatScene } from "./longform";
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
import { basename, countWords, dirname } from "./util";

type Pending = Partial<Record<Field, string>>;

export default class ScrivenerInspectorPlugin extends Plugin {
  settings: Settings = structuredCloneSettings(DEFAULT_SETTINGS);
  items: Record<string, ItemData> = {};
  order: Record<string, string[]> = {};
  target: TAbstractFile | null = null;
  snapshots!: Snapshots;
  /** Scènevolgorde die al is weggeschreven maar nog niet in de metadata-cache staat. */
  longformOverrides = new Map<TFile, FlatScene[]>();

  private pending = new Map<TFile, Pending>();
  /** Laatst ingevoerde waarden; winnen van de (trage) metadata-cache tot die is bijgewerkt. */
  private overrides = new Map<TFile, Pending>();
  private inFlight = new Map<TFile, number>();
  private flushTimer: number | null = null;
  private ribbons: Record<string, HTMLElement> = {};
  private binderTarget: WorkspaceLeaf | null = null;
  private statusBarEl: HTMLElement | null = null;

  private saveDataSoon = debounce(() => void this.persist(), 500, true);
  private recountSoon = debounce(() => this.eachInspector((v) => v.updateWordCount()), 400, true);

  async onload() {
    const firstRun = await this.loadPluginData();
    this.snapshots = new Snapshots(this.app, this);

    this.registerView(VIEW_INSPECTOR, (leaf) => new InspectorView(leaf, this));
    this.registerView(VIEW_CORKBOARD, (leaf) => new CorkboardView(leaf, this));
    this.addSettingTab(new InspectorSettingTab(this.app, this));
    this.addCommands();
    this.patchGetLeaf();

    // Open notitie volgen.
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
        if (this.settings.features.targets && info.file && info.file === this.target) this.recountSoon();
      }),
    );

    // Klik op een map in de bestandsverkenner.
    this.watchFolderClicks(document);
    this.registerEvent(
      this.app.workspace.on("window-open", (_w, win) => this.watchFolderClicks(win.document)),
    );

    this.registerEvent(
      this.app.workspace.on("file-menu", (menu, file) => {
        const f = this.settings.features;
        if (f.inspector) {
          menu.addItem((item) =>
            item
              .setTitle("Toon in Inspector")
              .setIcon("book-open")
              .onClick(async () => {
                this.setTarget(file);
                await this.activateInspector();
              }),
          );
        }
        if (f.corkboard && file instanceof TFolder) {
          menu.addItem((item) =>
            item
              .setTitle("Open als corkboard")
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
        const t = this.target;
        if (!this.settings.features.targets || !t) return;
        if (t === file || (t instanceof TFolder && (t.isRoot() || file.path.startsWith(t.path + "/")))) {
          this.recountSoon();
        }
      }),
    );
    this.registerEvent(
      this.app.metadataCache.on("changed", (file) => {
        if (!this.pending.has(file) && !this.inFlight.get(file)) this.overrides.delete(file);
        this.longformOverrides.delete(file);
        this.notifyChanged(file);
        this.eachCorkboard((v) => v.onMetadataChange(file));
      }),
    );

    this.register(() => document.body.classList.remove("scrivdian-annotations"));

    this.app.workspace.onLayoutReady(() => {
      const active = this.app.workspace.getActiveFile();
      if (active) this.setTarget(active);
      this.applyFeatures();
      if (firstRun && this.settings.features.inspector) void this.activateInspector();
    });
  }

  onunload() {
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
      name: "Inspector openen",
      checkCallback: when("inspector", () => void this.activateInspector()),
    });
    this.addCommand({
      id: "focus-synopsis",
      name: "Naar synopsis springen",
      checkCallback: when("inspector", () => void this.activateInspector("synopsis")),
    });
    this.addCommand({
      id: "focus-notes",
      name: "Naar notes springen",
      checkCallback: when("inspector", () => void this.activateInspector("notes")),
    });
    this.addCommand({
      id: "open-corkboard",
      name: "Corkboard openen voor de huidige map",
      checkCallback: when("corkboard", () => void this.openCorkboard(this.currentFolder())),
    });
    this.addCommand({
      id: "snapshot",
      name: "Snapshot maken van de huidige notitie",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!this.settings.features.snapshots || !file || file.extension !== "md") return false;
        if (!checking) void this.snapshots.create(file);
        return true;
      },
    });
    this.addCommand({
      id: "show-snapshots",
      name: "Snapshots van de huidige notitie tonen",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!this.settings.features.snapshots || !file || file.extension !== "md") return false;
        if (!checking) new SnapshotModal(this.app, this, file).open();
        return true;
      },
    });
    this.addCommand({
      id: "toggle-annotation",
      name: "Inline-annotatie aan/uit",
      editorCheckCallback: (checking, editor) => {
        if (!this.settings.features.annotations) return false;
        if (!checking) toggleAnnotation(editor);
        return true;
      },
    });
    this.addCommand({
      id: "binder-target-here",
      name: "Binder-doel: open bestanden voortaan in dit paneel",
      checkCallback: when("binderTarget", () => {
        const leaf = this.app.workspace.getMostRecentLeaf();
        if (leaf) this.setBinderTarget(leaf);
      }),
    });
    this.addCommand({
      id: "binder-lock",
      name: "Binder-doel: vergrendel dit paneel en open bestanden in het andere",
      checkCallback: when("binderTarget", () => this.lockAndTargetOther()),
    });
    this.addCommand({
      id: "binder-clear",
      name: "Binder-doel wissen",
      checkCallback: (checking) => {
        if (!this.settings.features.binderTarget || !this.binderTarget) return false;
        if (!checking) this.setBinderTarget(null);
        return true;
      },
    });
  }

  // ---------------------------------------------------------------- data

  private async loadPluginData(): Promise<boolean> {
    const raw = (await this.loadData()) as Partial<PluginData> | null;
    const saved: Partial<Settings> = raw?.settings ?? {};
    this.settings = {
      ...structuredCloneSettings(DEFAULT_SETTINGS),
      ...saved,
      features: { ...DEFAULT_SETTINGS.features, ...(saved.features ?? {}) },
    };
    this.items = raw?.items ?? {};
    this.order = raw?.order ?? {};
    return raw == null;
  }

  private async persist() {
    const data: PluginData = { settings: this.settings, items: this.items, order: this.order };
    await this.saveData(data);
  }

  async saveSettings() {
    await this.persist();
    this.applyFeatures();
  }

  /** Zet lintknoppen, panelen en stijlen in lijn met de schuifjes. */
  applyFeatures() {
    const f = this.settings.features;
    this.toggleRibbon("inspector", f.inspector, "book-open", "Inspector (synopsis & notes)", () =>
      void this.activateInspector(),
    );
    this.toggleRibbon("corkboard", f.corkboard, "layout-grid", "Corkboard van de huidige map", () =>
      void this.openCorkboard(this.currentFolder()),
    );
    if (!f.inspector) this.app.workspace.detachLeavesOfType(VIEW_INSPECTOR);
    if (!f.corkboard) this.app.workspace.detachLeavesOfType(VIEW_CORKBOARD);
    document.body.classList.toggle("scrivdian-annotations", f.annotations);
    if (!f.binderTarget) this.setBinderTarget(null);
    this.refreshAll();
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
    return this.usesFrontmatter(target, field) ? `frontmatter: ${this.keyFor(field)}` : "plugin-data";
  }

  read(target: TAbstractFile, field: Field): string {
    if (this.usesFrontmatter(target, field)) {
      const override = this.overrides.get(target)?.[field];
      if (override !== undefined) return override;
      const value = this.app.metadataCache.getFileCache(target)?.frontmatter?.[this.keyFor(field)];
      if (value == null) return "";
      if (Array.isArray(value)) return value.map(String).join("\n");
      return String(value);
    }
    return this.items[target.path]?.[field] ?? "";
  }

  write(target: TAbstractFile, field: Field, value: string) {
    if (this.usesFrontmatter(target, field)) {
      this.pending.set(target, { ...this.pending.get(target), [field]: value });
      this.overrides.set(target, { ...this.overrides.get(target), [field]: value });
      if (this.flushTimer !== null) window.clearTimeout(this.flushTimer);
      const delay = field === "synopsis" || field === "notes" ? 700 : 50;
      this.flushTimer = window.setTimeout(() => void this.flushFrontmatter(), delay);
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

  private async flushFrontmatter() {
    if (this.flushTimer !== null) {
      window.clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    const batch = [...this.pending];
    this.pending.clear();
    for (const [file, fields] of batch) {
      if (this.app.vault.getAbstractFileByPath(file.path) !== file) continue; // intussen verwijderd
      this.inFlight.set(file, (this.inFlight.get(file) ?? 0) + 1);
      try {
        await this.app.fileManager.processFrontMatter(file, (fm) => {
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
      } catch (err) {
        console.error("Scrivener Inspector: opslaan in frontmatter mislukt", err);
        new Notice(
          `Inspector: kon niet opslaan in de frontmatter van "${file.basename}". Controleer of de YAML bovenaan de notitie geldig is.`,
          8000,
        );
      } finally {
        const left = (this.inFlight.get(file) ?? 1) - 1;
        if (left <= 0) this.inFlight.delete(file);
        else this.inFlight.set(file, left);
      }
    }
  }

  labelColor(name: string): string | null {
    return this.settings.labels.find((l: LabelDef) => l.name === name)?.color ?? null;
  }

  async wordCount(target: TAbstractFile): Promise<number | null> {
    if (target instanceof TFile) {
      if (target.extension !== "md") return null;
      const open = this.app.workspace
        .getLeavesOfType("markdown")
        .map((l) => l.view)
        .find((v): v is MarkdownView => v instanceof MarkdownView && v.file === target);
      return countWords(open ? open.editor.getValue() : await this.app.vault.cachedRead(target));
    }
    if (!(target instanceof TFolder)) return null;
    const files: TFile[] = [];
    Vault.recurseChildren(target, (f) => {
      if (f instanceof TFile && f.extension === "md" && !this.snapshots.isSnapshotPath(f.path)) files.push(f);
    });
    let total = 0;
    for (const f of files) total += countWords(await this.app.vault.cachedRead(f));
    return total;
  }

  setOrder(folder: TFolder, names: string[]) {
    this.order[folder.path] = names;
    this.saveDataSoon();
  }

  // ------------------------------------------------------------- events

  private watchFolderClicks(doc: Document) {
    this.registerDomEvent(
      doc,
      "click",
      (evt: MouseEvent) => {
        const el = evt.target instanceof Element ? evt.target.closest(".nav-folder-title") : null;
        const path = el?.getAttribute("data-path");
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
    const rekey = <T>(map: Record<string, T>) => {
      if (map[oldPath] !== undefined) {
        map[file.path] = map[oldPath];
        delete map[oldPath];
      }
      if (file instanceof TFolder) {
        const prefix = oldPath + "/";
        for (const key of Object.keys(map)) {
          if (!key.startsWith(prefix)) continue;
          map[file.path + "/" + key.slice(prefix.length)] = map[key];
          delete map[key];
        }
      }
    };
    rekey(this.items);
    rekey(this.order);

    // Eigen kaartvolgorde van de bovenliggende map bijwerken.
    const oldParent = dirname(oldPath);
    const list = this.order[oldParent];
    if (list) {
      const i = list.indexOf(basename(oldPath));
      if (i >= 0) {
        if (dirname(file.path) === oldParent) list[i] = file.name;
        else list.splice(i, 1);
      }
    }
    this.saveDataSoon();

    if (file instanceof TFile && this.settings.features.snapshots) void this.snapshots.onRename(file, oldPath);
    this.eachInspector((v) => v.render());
    this.eachCorkboard((v) => v.onRename(file, oldPath));
  }

  private onDelete(file: TAbstractFile) {
    const prefix = file.path + "/";
    for (const map of [this.items, this.order] as Record<string, unknown>[]) {
      for (const key of Object.keys(map)) {
        if (key === file.path || (file instanceof TFolder && key.startsWith(prefix))) delete map[key];
      }
    }
    this.saveDataSoon();
    if (file instanceof TFile) {
      this.pending.delete(file);
      this.overrides.delete(file);
    }
    const t = this.target;
    if (t && (t === file || t.path.startsWith(prefix))) this.target = null;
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

  /** De gegevens van één notitie of map zijn gewijzigd. */
  notifyChanged(item: TAbstractFile) {
    if (item === this.target) this.eachInspector((v) => v.render());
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

  // ------------------------------------------------------- binder-doel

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
   * Bestanden die "in het huidige paneel" geopend zouden worden (verkenner, Longform, snelkiezer,
   * links) gaan naar het binder-doel zolang dat is ingesteld.
   */
  private patchGetLeaf() {
    const workspace = this.app.workspace;
    const original = workspace.getLeaf;
    const plugin = this;
    const patched = function (this: unknown, ...args: unknown[]) {
      if (args[0] === undefined || args[0] === false) {
        const target = plugin.liveBinderTarget();
        if (target) return target;
      }
      return (original as (...a: unknown[]) => WorkspaceLeaf).apply(workspace, args);
    };
    workspace.getLeaf = patched as typeof workspace.getLeaf;
    this.register(() => {
      if (workspace.getLeaf === (patched as typeof workspace.getLeaf)) workspace.getLeaf = original;
    });
  }

  setBinderTarget(leaf: WorkspaceLeaf | null) {
    if (leaf === this.binderTarget) return;
    this.binderTarget = leaf;
    this.markBinderTarget();
    if (leaf) new Notice("Binder-doel ingesteld: bestanden openen voortaan in dat paneel.");
  }

  private markBinderTarget() {
    const target = this.binderTarget;
    this.app.workspace.iterateAllLeaves((leaf) => {
      leaf.view?.containerEl?.toggleClass("scrivdian-binder-target", leaf === target);
    });
    if (target && !this.statusBarEl) {
      const el = this.addStatusBarItem();
      el.addClass("mod-clickable");
      el.setText("Binder-doel actief ✕");
      el.setAttribute("aria-label", "Klik om het binder-doel te wissen");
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

/** Zet of verwijdert %%…%% rond de selectie (Obsidians commentaar, dat Longform bij compileren weglaat). */
function toggleAnnotation(editor: Editor) {
  const selection = editor.getSelection();
  if (selection) {
    const wrapped = /^%%[\s\S]*%%$/.test(selection) && selection.length >= 4;
    editor.replaceSelection(wrapped ? selection.slice(2, -2) : `%%${selection}%%`);
    return;
  }
  const cursor = editor.getCursor();
  const line = editor.getLine(cursor.line);
  // Cursor binnen een bestaande annotatie op deze regel? Dan de tekens weghalen.
  const re = /%%(.*?)%%/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) {
    const start = m.index;
    const end = start + m[0].length;
    if (cursor.ch >= start && cursor.ch <= end) {
      editor.replaceRange(m[1], { line: cursor.line, ch: start }, { line: cursor.line, ch: end });
      editor.setCursor({ line: cursor.line, ch: Math.max(start, Math.min(cursor.ch - 2, start + m[1].length)) });
      return;
    }
  }
  editor.replaceRange("%%%%", cursor);
  editor.setCursor({ line: cursor.line, ch: cursor.ch + 2 });
}
