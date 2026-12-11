import {
  App,
  FileView,
  ItemView,
  Notice,
  Plugin,
  PluginSettingTab,
  Setting,
  TAbstractFile,
  TFile,
  TFolder,
  WorkspaceLeaf,
  debounce,
  setIcon,
} from "obsidian";

const VIEW_TYPE = "scrivener-inspector";

type Field = "synopsis" | "notes";
type Storage = "frontmatter" | "plugin";
const FIELDS: Field[] = ["synopsis", "notes"];

interface ItemData {
  synopsis?: string;
  notes?: string;
}

interface InspectorSettings {
  synopsisStorage: Storage;
  notesStorage: Storage;
  synopsisKey: string;
  notesKey: string;
  followFolderClicks: boolean;
  splitRatio: number;
}

interface PluginData {
  settings: InspectorSettings;
  items: Record<string, ItemData>;
}

const DEFAULT_SETTINGS: InspectorSettings = {
  synopsisStorage: "frontmatter",
  notesStorage: "plugin",
  synopsisKey: "synopsis",
  notesKey: "notes",
  followFolderClicks: true,
  splitRatio: 0.4,
};

export default class ScrivenerInspectorPlugin extends Plugin {
  settings: InspectorSettings = { ...DEFAULT_SETTINGS };
  items: Record<string, ItemData> = {};
  target: TAbstractFile | null = null;

  /** Frontmatter-wijzigingen die nog weggeschreven moeten worden. */
  private pending = new Map<TFile, Partial<Record<Field, string>>>();
  /** Laatst getypte waarden; winnen van de (trage) metadata-cache tot die is bijgewerkt. */
  private overrides = new Map<TFile, Partial<Record<Field, string>>>();
  private inFlight = new Map<TFile, number>();
  private flushTimer: number | null = null;

  private saveDataSoon = debounce(() => void this.persist(), 500, true);

  async onload() {
    const firstRun = await this.loadPluginData();

    this.registerView(VIEW_TYPE, (leaf) => new InspectorView(leaf, this));

    this.addRibbonIcon("book-open", "Inspector (synopsis & notes)", () => void this.activateView());

    this.addCommand({
      id: "open",
      name: "Inspector openen",
      callback: () => void this.activateView(),
    });
    this.addCommand({
      id: "focus-synopsis",
      name: "Naar synopsis springen",
      callback: () => void this.activateView("synopsis"),
    });
    this.addCommand({
      id: "focus-notes",
      name: "Naar notes springen",
      callback: () => void this.activateView("notes"),
    });

    this.addSettingTab(new InspectorSettingTab(this.app, this));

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

    // Klik op een map in de bestandsverkenner.
    this.watchFolderClicks(document);
    this.registerEvent(
      this.app.workspace.on("window-open", (_w, win) => this.watchFolderClicks(win.document)),
    );

    this.registerEvent(
      this.app.workspace.on("file-menu", (menu, file) => {
        menu.addItem((item) =>
          item
            .setTitle("Toon in Inspector")
            .setIcon("book-open")
            .onClick(async () => {
              this.setTarget(file);
              await this.activateView();
            }),
        );
      }),
    );

    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => this.onRename(file, oldPath)));
    this.registerEvent(this.app.vault.on("delete", (file) => this.onDelete(file)));
    this.registerEvent(
      this.app.metadataCache.on("changed", (file) => {
        if (!this.pending.has(file) && !this.inFlight.get(file)) this.overrides.delete(file);
        if (file === this.target) this.refreshViews(false);
      }),
    );

    this.app.workspace.onLayoutReady(() => {
      const active = this.app.workspace.getActiveFile();
      if (active) this.setTarget(active);
      if (firstRun) void this.activateView();
    });
  }

  onunload() {
    void this.flushFrontmatter();
    void this.persist();
  }

  // ---------------------------------------------------------------- data

  private async loadPluginData(): Promise<boolean> {
    const raw = (await this.loadData()) as Partial<PluginData> | null;
    this.settings = { ...DEFAULT_SETTINGS, ...(raw?.settings ?? {}) };
    this.items = raw?.items ?? {};
    return raw == null;
  }

  private async persist() {
    const data: PluginData = { settings: this.settings, items: this.items };
    await this.saveData(data);
  }

  async saveSettings() {
    await this.persist();
    this.refreshViews(true);
  }

  private usesFrontmatter(target: TAbstractFile, field: Field): target is TFile {
    const storage = field === "synopsis" ? this.settings.synopsisStorage : this.settings.notesStorage;
    return storage === "frontmatter" && target instanceof TFile && target.extension === "md";
  }

  private keyFor(field: Field): string {
    const key = (field === "synopsis" ? this.settings.synopsisKey : this.settings.notesKey).trim();
    return key || field;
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
      this.flushTimer = window.setTimeout(() => void this.flushFrontmatter(), 700);
      return;
    }
    const item = { ...this.items[target.path] };
    if (value.trim() === "") delete item[field];
    else item[field] = value;
    if (Object.keys(item).length === 0) delete this.items[target.path];
    else this.items[target.path] = item;
    this.saveDataSoon();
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
          for (const field of FIELDS) {
            const value = fields[field];
            if (value === undefined) continue;
            if (value.trim() === "") delete fm[this.keyFor(field)];
            else fm[this.keyFor(field)] = value;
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

  // ------------------------------------------------------------- events

  private watchFolderClicks(doc: Document) {
    this.registerDomEvent(
      doc,
      "click",
      (evt: MouseEvent) => {
        if (!this.settings.followFolderClicks) return;
        const el = evt.target instanceof Element ? evt.target.closest(".nav-folder-title") : null;
        const path = el?.getAttribute("data-path");
        if (path == null) return;
        const folder = path === "/" || path === "" ? this.app.vault.getRoot() : this.app.vault.getAbstractFileByPath(path);
        if (folder instanceof TFolder) this.setTarget(folder);
      },
      true,
    );
  }

  private onRename(file: TAbstractFile, oldPath: string) {
    let changed = false;
    if (this.items[oldPath]) {
      this.items[file.path] = this.items[oldPath];
      delete this.items[oldPath];
      changed = true;
    }
    if (file instanceof TFolder) {
      const prefix = oldPath + "/";
      for (const key of Object.keys(this.items)) {
        if (!key.startsWith(prefix)) continue;
        this.items[file.path + "/" + key.slice(prefix.length)] = this.items[key];
        delete this.items[key];
        changed = true;
      }
    }
    if (changed) this.saveDataSoon();
    this.refreshViews(false);
  }

  private onDelete(file: TAbstractFile) {
    let changed = false;
    const prefix = file.path + "/";
    for (const key of Object.keys(this.items)) {
      if (key === file.path || (file instanceof TFolder && key.startsWith(prefix))) {
        delete this.items[key];
        changed = true;
      }
    }
    if (changed) this.saveDataSoon();
    if (file instanceof TFile) {
      this.pending.delete(file);
      this.overrides.delete(file);
    }
    const t = this.target;
    if (t && (t === file || t.path.startsWith(prefix))) {
      this.target = null;
      this.refreshViews(true);
    }
  }

  // --------------------------------------------------------------- view

  setTarget(target: TAbstractFile | null) {
    if (target === this.target) return;
    this.target = target;
    this.refreshViews(true);
  }

  private views(): InspectorView[] {
    return this.app.workspace
      .getLeavesOfType(VIEW_TYPE)
      .map((leaf) => leaf.view)
      .filter((view): view is InspectorView => view instanceof InspectorView);
  }

  refreshViews(force: boolean) {
    for (const view of this.views()) view.render(force);
  }

  async activateView(focus?: Field) {
    const { workspace } = this.app;
    let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(VIEW_TYPE)[0] ?? null;
    if (!leaf) {
      leaf = workspace.getRightLeaf(false);
      if (!leaf) return;
      await leaf.setViewState({ type: VIEW_TYPE, active: false });
    }
    await workspace.revealLeaf(leaf);
    if (focus && leaf.view instanceof InspectorView) leaf.view.focusField(focus);
  }
}

class InspectorView extends ItemView {
  private plugin: ScrivenerInspectorPlugin;
  private shown: TAbstractFile | null = null;
  private headerIcon!: HTMLElement;
  private headerTitle!: HTMLElement;
  private headerPath!: HTMLElement;
  private emptyEl!: HTMLElement;
  private panesEl!: HTMLElement;
  private topPane!: HTMLElement;
  private areas = {} as Record<Field, HTMLTextAreaElement>;
  private hints = {} as Record<Field, HTMLElement>;

  constructor(leaf: WorkspaceLeaf, plugin: ScrivenerInspectorPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType() {
    return VIEW_TYPE;
  }

  getDisplayText() {
    return "Inspector";
  }

  getIcon() {
    return "book-open";
  }

  async onOpen() {
    const root = this.contentEl;
    root.empty();
    root.addClass("scrinsp");

    const header = root.createDiv({ cls: "scrinsp-header" });
    this.headerIcon = header.createSpan({ cls: "scrinsp-header-icon" });
    const titles = header.createDiv({ cls: "scrinsp-header-text" });
    this.headerTitle = titles.createDiv({ cls: "scrinsp-title" });
    this.headerPath = titles.createDiv({ cls: "scrinsp-path" });

    this.emptyEl = root.createDiv({
      cls: "scrinsp-empty",
      text: "Open een notitie of klik op een map om de synopsis en notes te zien.",
    });

    this.panesEl = root.createDiv({ cls: "scrinsp-panes" });
    this.topPane = this.buildPane("synopsis", "Synopsis", "Waar gaat dit over, in een paar zinnen…");
    const divider = this.panesEl.createDiv({
      cls: "scrinsp-divider",
      attr: { "aria-label": "Sleep om te verdelen, dubbelklik om te herstellen" },
    });
    this.buildPane("notes", "Notes", "Losse aantekeningen, ideeën, to-do's…");
    this.applyRatio(this.plugin.settings.splitRatio);
    this.setupDivider(divider);

    this.render(true);
  }

  async onClose() {
    this.contentEl.empty();
  }

  private buildPane(field: Field, label: string, placeholder: string): HTMLElement {
    const pane = this.panesEl.createDiv({ cls: `scrinsp-pane scrinsp-pane-${field}` });
    const head = pane.createDiv({ cls: "scrinsp-pane-header" });
    head.createSpan({ cls: "scrinsp-pane-label", text: label });
    this.hints[field] = head.createSpan({ cls: "scrinsp-pane-hint" });
    const area = pane.createEl("textarea", {
      cls: "scrinsp-textarea",
      attr: { placeholder, spellcheck: "true", "aria-label": label },
    });
    area.addEventListener("input", () => {
      if (this.shown) this.plugin.write(this.shown, field, area.value);
    });
    this.areas[field] = area;
    return pane;
  }

  private applyRatio(ratio: number) {
    const clamped = Math.min(0.85, Math.max(0.15, ratio));
    this.topPane.style.flex = `0 0 ${(clamped * 100).toFixed(2)}%`;
    return clamped;
  }

  private setupDivider(divider: HTMLElement) {
    let dragging = false;
    let ratio = this.plugin.settings.splitRatio;

    divider.addEventListener("pointerdown", (evt) => {
      dragging = true;
      divider.setPointerCapture(evt.pointerId);
      divider.addClass("is-dragging");
      evt.preventDefault();
    });
    divider.addEventListener("pointermove", (evt) => {
      if (!dragging) return;
      const rect = this.panesEl.getBoundingClientRect();
      if (rect.height <= 0) return;
      ratio = this.applyRatio((evt.clientY - rect.top) / rect.height);
    });
    const stop = (evt: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      divider.removeClass("is-dragging");
      if (divider.hasPointerCapture(evt.pointerId)) divider.releasePointerCapture(evt.pointerId);
      this.plugin.settings.splitRatio = ratio;
      void this.plugin.saveSettings();
    };
    divider.addEventListener("pointerup", stop);
    divider.addEventListener("pointercancel", stop);
    divider.addEventListener("dblclick", () => {
      ratio = this.applyRatio(DEFAULT_SETTINGS.splitRatio);
      this.plugin.settings.splitRatio = ratio;
      void this.plugin.saveSettings();
    });
  }

  focusField(field: Field) {
    this.areas[field]?.focus();
  }

  /**
   * @param force ook velden overschrijven waarin de cursor staat (bij wisselen van notitie/map).
   */
  render(force: boolean) {
    if (!this.panesEl) return;
    const target = this.plugin.target;
    const switched = target !== this.shown;
    this.shown = target;

    this.contentEl.toggleClass("is-empty", !target);
    if (!target) {
      this.headerIcon.empty();
      this.headerTitle.setText("Inspector");
      this.headerPath.setText("");
      return;
    }

    const isFolder = target instanceof TFolder;
    const isRoot = isFolder && target.isRoot();
    setIcon(this.headerIcon, isFolder ? "folder" : "file-text");
    this.headerTitle.setText(
      isRoot ? this.app.vault.getName() : target instanceof TFile ? target.basename : target.name,
    );
    this.headerPath.setText(isRoot ? "/" : target.parent && !target.parent.isRoot() ? target.parent.path : "");

    for (const field of FIELDS) {
      const area = this.areas[field];
      this.hints[field].setText(this.plugin.storageLabel(target, field));
      const editing = area.ownerDocument.activeElement === area;
      if (!switched && !force && editing) continue;
      if (!switched && editing) continue; // instellingen gewijzigd terwijl er getypt wordt
      const value = this.plugin.read(target, field);
      if (area.value !== value) area.value = value;
      if (switched) area.scrollTop = 0;
    }
  }
}

class InspectorSettingTab extends PluginSettingTab {
  private plugin: ScrivenerInspectorPlugin;

  constructor(app: App, plugin: ScrivenerInspectorPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();
    const s = this.plugin.settings;

    containerEl.createEl("p", {
      cls: "setting-item-description",
      text:
        "Mappen (en bestanden die geen Markdown zijn) hebben geen frontmatter; hun synopsis en notes staan altijd in de plugin-data. " +
        "Wisselen van opslagplaats verhuist bestaande tekst niet mee.",
    });

    const storageSetting = (name: string, desc: string, field: Field) => {
      const storageProp = field === "synopsis" ? "synopsisStorage" : "notesStorage";
      const keyProp = field === "synopsis" ? "synopsisKey" : "notesKey";
      new Setting(containerEl)
        .setName(name)
        .setDesc(desc)
        .addDropdown((dd) =>
          dd
            .addOption("frontmatter", "Frontmatter van de notitie")
            .addOption("plugin", "Plugin-data (onzichtbaar in de notitie)")
            .setValue(s[storageProp])
            .onChange(async (value) => {
              s[storageProp] = value as Storage;
              await this.plugin.saveSettings();
              this.display();
            }),
        );
      if (s[storageProp] === "frontmatter") {
        new Setting(containerEl)
          .setName(`Eigenschap voor ${field}`)
          .setDesc("Naam van de eigenschap (property) in de frontmatter.")
          .addText((text) =>
            text
              .setPlaceholder(field)
              .setValue(s[keyProp])
              .onChange(async (value) => {
                s[keyProp] = value.trim() || field;
                await this.plugin.saveSettings();
              }),
          );
      }
    };

    storageSetting(
      "Synopsis opslaan in",
      "In de frontmatter is de synopsis ook bruikbaar in Bases, Dataview en de eigenschappen van de notitie.",
      "synopsis",
    );
    storageSetting(
      "Notes opslaan in",
      "Plugin-data houdt lange aantekeningen buiten de notitie zelf.",
      "notes",
    );

    new Setting(containerEl)
      .setName("Map volgen bij klik")
      .setDesc("Een klik op een map in de bestandsverkenner toont de synopsis en notes van die map.")
      .addToggle((toggle) =>
        toggle.setValue(s.followFolderClicks).onChange(async (value) => {
          s.followFolderClicks = value;
          await this.plugin.saveSettings();
        }),
      );
  }
}
