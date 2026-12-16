import { ItemView, Menu, Notice, TAbstractFile, TFile, TFolder, ViewStateResult, WorkspaceLeaf, setIcon } from "obsidian";
import { LongformProject, findLongformProject, reorderScenes } from "./longform";
import type ScrivenerInspectorPlugin from "./main";
import { VIEW_CORKBOARD } from "./types";
import { dirname, naturalCompare } from "./util";

interface Card {
  item: TAbstractFile;
  el: HTMLElement;
  synopsis: HTMLTextAreaElement;
  status: HTMLElement;
}

export class CorkboardView extends ItemView {
  private folderPath = "/";
  private project: LongformProject | null = null;
  private cards = new Map<TAbstractFile, Card>();
  private headerTitle!: HTMLElement;
  private headerInfo!: HTMLElement;
  private upButton!: HTMLElement;
  private boardEl!: HTMLElement;
  private built = false;
  private dragged: TAbstractFile | null = null;
  private dropMark: { el: HTMLElement; before: boolean } | null = null;
  private renderTimer: number | null = null;

  constructor(leaf: WorkspaceLeaf, private plugin: ScrivenerInspectorPlugin) {
    super(leaf);
  }

  getViewType() {
    return VIEW_CORKBOARD;
  }

  getDisplayText() {
    const folder = this.folder();
    if (!folder) return "Corkboard";
    return `${folder.isRoot() ? this.app.vault.getName() : folder.name} – corkboard`;
  }

  getIcon() {
    return "layout-grid";
  }

  getState(): Record<string, unknown> {
    return { folder: this.folderPath };
  }

  async setState(state: { folder?: string } | null, result: ViewStateResult): Promise<void> {
    if (state && typeof state.folder === "string") this.folderPath = state.folder || "/";
    await super.setState(state, result);
    this.renderNow();
  }

  private folder(): TFolder | null {
    const f = this.folderPath === "/" ? this.app.vault.getRoot() : this.app.vault.getAbstractFileByPath(this.folderPath);
    return f instanceof TFolder ? f : null;
  }

  async onOpen() {
    const root = this.contentEl;
    root.empty();
    root.addClass("scrivcork");

    const header = root.createDiv({ cls: "scrivcork-header" });
    this.upButton = header.createDiv({
      cls: "clickable-icon scrivcork-up",
      attr: { "aria-label": "Naar bovenliggende map" },
    });
    setIcon(this.upButton, "arrow-up");
    this.upButton.addEventListener("click", () => {
      const parent = this.folder()?.parent;
      if (parent) this.navigate(parent);
    });
    this.headerTitle = header.createDiv({ cls: "scrivcork-title" });
    this.headerInfo = header.createDiv({ cls: "scrivcork-info" });

    this.boardEl = root.createDiv({ cls: "scrivcork-board" });
    this.boardEl.addEventListener("dragover", (evt) => this.onDragOver(evt));
    this.boardEl.addEventListener("dragleave", (evt) => {
      if (evt.target === this.boardEl) this.clearDropMarks();
    });
    this.boardEl.addEventListener("drop", (evt) => this.onDrop(evt));

    this.built = true;
    this.renderNow();
  }

  async onClose() {
    this.built = false;
    if (this.renderTimer !== null) window.clearTimeout(this.renderTimer);
    this.contentEl.empty();
  }

  private navigate(folder: TFolder) {
    this.folderPath = folder.path;
    this.plugin.setTarget(folder);
    this.renderNow();
    this.app.workspace.requestSaveLayout();
  }

  // ------------------------------------------------------------ gegevens

  private collect(folder: TFolder): TAbstractFile[] {
    const { plugin } = this;
    this.project = plugin.settings.longformOrder
      ? findLongformProject(this.app, folder, plugin.longformOverrides)
      : null;
    const index = this.project?.index;

    const items = folder.children.filter((c) => {
      if (c === index) return false;
      if (plugin.snapshots.isSnapshotPath(c.path)) return false;
      return c instanceof TFolder || (c instanceof TFile && c.extension === "md");
    });

    const local = plugin.order[folder.path] ?? [];
    const localRank = (c: TAbstractFile) => {
      const i = local.indexOf(c.name);
      return i < 0 ? Number.MAX_SAFE_INTEGER : i;
    };
    const sceneRank = new Map<string, number>();
    this.project?.scenes.forEach((s, i) => {
      if (!sceneRank.has(s.name)) sceneRank.set(s.name, i);
    });
    const sceneOf = (c: TAbstractFile) =>
      c instanceof TFile && sceneRank.has(c.basename) ? (sceneRank.get(c.basename) as number) : -1;

    return items.sort((a, b) => {
      const sa = sceneOf(a);
      const sb = sceneOf(b);
      if (sa >= 0 || sb >= 0) {
        if (sa >= 0 && sb >= 0) return sa - sb;
        return sa >= 0 ? -1 : 1; // Longform-scènes eerst, in Longform-volgorde
      }
      return localRank(a) - localRank(b) || naturalCompare(a.name, b.name);
    });
  }

  // -------------------------------------------------------------- render

  renderSoon() {
    if (!this.built) return;
    if (this.renderTimer !== null) window.clearTimeout(this.renderTimer);
    this.renderTimer = window.setTimeout(() => this.renderNow(), 60);
  }

  private renderNow() {
    if (!this.built) return;
    if (this.renderTimer !== null) {
      window.clearTimeout(this.renderTimer);
      this.renderTimer = null;
    }
    const folder = this.folder();
    this.cards.clear();
    this.boardEl.empty();
    (this.leaf as unknown as { updateHeader?: () => void }).updateHeader?.();

    if (!folder) {
      this.headerTitle.setText("Corkboard");
      this.headerInfo.setText("");
      this.upButton.toggleClass("is-hidden", true);
      this.boardEl.createDiv({ cls: "scrivcork-empty", text: "Deze map bestaat niet meer." });
      return;
    }

    const items = this.collect(folder);
    this.headerTitle.setText(folder.isRoot() ? this.app.vault.getName() : folder.name);
    const count = `${items.length} ${items.length === 1 ? "kaart" : "kaarten"}`;
    this.headerInfo.setText(this.project ? `${count} · volgorde uit Longform` : count);
    this.upButton.toggleClass("is-hidden", folder.isRoot());

    if (items.length === 0) {
      this.boardEl.createDiv({ cls: "scrivcork-empty", text: "Deze map bevat nog geen notities of submappen." });
      return;
    }
    items.forEach((item, i) => this.buildCard(item, i + 1));
    this.markSelection();
  }

  private buildCard(item: TAbstractFile, number: number) {
    const isFolder = item instanceof TFolder;
    const el = this.boardEl.createDiv({ cls: "scrivcork-card" + (isFolder ? " is-folder" : "") });
    el.setAttribute("data-path", item.path);

    const head = el.createDiv({ cls: "scrivcork-card-head", attr: { draggable: "true" } });
    const icon = head.createSpan({ cls: "scrivcork-card-icon" });
    setIcon(icon, isFolder ? "folder" : "file-text");
    head.createSpan({
      cls: "scrivcork-card-title",
      text: item instanceof TFile ? item.basename : item.name,
    });
    head.createSpan({ cls: "scrivcork-card-number", text: String(number) });

    const synopsis = el.createEl("textarea", {
      cls: "scrivcork-card-synopsis",
      attr: { placeholder: "Synopsis…", spellcheck: "true", "aria-label": "Synopsis" },
    });
    synopsis.addEventListener("input", () => this.plugin.write(item, "synopsis", synopsis.value));

    const status = el.createDiv({ cls: "scrivcork-card-status" });

    el.addEventListener("click", () => this.plugin.setTarget(item));
    head.addEventListener("dblclick", () => this.open(item, false));
    el.addEventListener("contextmenu", (evt) => this.showMenu(evt, item));
    head.addEventListener("dragstart", (evt) => {
      this.dragged = item;
      el.addClass("is-dragging");
      evt.dataTransfer?.setData("text/plain", item.path);
      if (evt.dataTransfer) {
        evt.dataTransfer.effectAllowed = "move";
        evt.dataTransfer.setDragImage(el, 20, 20);
      }
    });
    head.addEventListener("dragend", () => {
      this.dragged = null;
      el.removeClass("is-dragging");
      this.clearDropMarks();
    });

    const card: Card = { item, el, synopsis, status };
    this.cards.set(item, card);
    this.fillCard(card, true);
  }

  private fillCard(card: Card, force: boolean) {
    const { plugin } = this;
    const meta = plugin.settings.features.meta;
    if (force || card.synopsis.ownerDocument.activeElement !== card.synopsis) {
      const value = plugin.read(card.item, "synopsis");
      if (card.synopsis.value !== value) card.synopsis.value = value;
    }
    const status = meta ? plugin.read(card.item, "status") : "";
    card.status.setText(status);
    card.status.toggleClass("is-hidden", !status);
    const color = meta ? plugin.labelColor(plugin.read(card.item, "label")) : null;
    card.el.toggleClass("has-label", !!color);
    if (color) card.el.style.setProperty("--scrivcork-label", color);
    else card.el.style.removeProperty("--scrivcork-label");
  }

  updateCard(item: TAbstractFile) {
    const card = this.cards.get(item);
    if (card) this.fillCard(card, false);
  }

  markSelection() {
    for (const card of this.cards.values()) {
      card.el.toggleClass("is-selected", card.item === this.plugin.target);
    }
  }

  private open(item: TAbstractFile, newTab: boolean) {
    if (item instanceof TFolder) this.navigate(item);
    else if (item instanceof TFile) void this.app.workspace.getLeaf(newTab ? "tab" : false).openFile(item);
  }

  private showMenu(evt: MouseEvent, item: TAbstractFile) {
    if (evt.target instanceof HTMLTextAreaElement) return; // gewone tekstmenu in de synopsis
    evt.preventDefault();
    const { plugin } = this;
    const menu = new Menu();
    menu.addItem((i) =>
      i
        .setTitle(item instanceof TFolder ? "Open map als corkboard" : "Openen")
        .setIcon(item instanceof TFolder ? "layout-grid" : "file-text")
        .onClick(() => this.open(item, false)),
    );
    if (item instanceof TFile) {
      menu.addItem((i) => i.setTitle("Openen in nieuw tabblad").setIcon("file-plus").onClick(() => this.open(item, true)));
    }
    const position = Array.from(this.cards.keys()).indexOf(item);
    menu.addSeparator();
    menu.addItem((i) =>
      i
        .setTitle("Eén plek naar voren")
        .setIcon("arrow-left")
        .setDisabled(position <= 0)
        .onClick(() => this.moveBy(item, -1)),
    );
    menu.addItem((i) =>
      i
        .setTitle("Eén plek naar achteren")
        .setIcon("arrow-right")
        .setDisabled(position < 0 || position >= this.cards.size - 1)
        .onClick(() => this.moveBy(item, 1)),
    );
    if (plugin.settings.features.meta) {
      const status = plugin.read(item, "status");
      const label = plugin.read(item, "label");
      menu.addSeparator();
      for (const s of plugin.settings.statuses) {
        menu.addItem((i) =>
          i
            .setTitle(`Status: ${s}`)
            .setChecked(s === status)
            .onClick(() => plugin.write(item, "status", s === status ? "" : s)),
        );
      }
      menu.addSeparator();
      for (const l of plugin.settings.labels) {
        menu.addItem((i) =>
          i
            .setTitle(`Label: ${l.name}`)
            .setChecked(l.name === label)
            .onClick(() => plugin.write(item, "label", l.name === label ? "" : l.name)),
        );
      }
    }
    menu.showAtMouseEvent(evt);
  }

  // -------------------------------------------------------------- slepen

  private clearDropMarks() {
    if (!this.dropMark) return;
    this.dropMark.el.removeClass("drop-before");
    this.dropMark.el.removeClass("drop-after");
    this.dropMark = null;
  }

  private dropPosition(evt: DragEvent): { card: Card; before: boolean } | null {
    const el = evt.target instanceof Element ? evt.target.closest(".scrivcork-card") : null;
    if (!el) return null;
    for (const card of this.cards.values()) {
      if (card.el !== el) continue;
      const rect = el.getBoundingClientRect();
      return { card, before: evt.clientX < rect.left + rect.width / 2 };
    }
    return null;
  }

  private onDragOver(evt: DragEvent) {
    if (!this.dragged) return;
    evt.preventDefault();
    if (evt.dataTransfer) evt.dataTransfer.dropEffect = "move";
    const pos = this.dropPosition(evt);
    const target = pos && pos.card.item !== this.dragged ? pos : null;
    // Alleen de DOM aanraken als de doelpositie echt verandert.
    if (target?.card.el === this.dropMark?.el && target?.before === this.dropMark?.before) return;
    this.clearDropMarks();
    if (target) {
      target.card.el.addClass(target.before ? "drop-before" : "drop-after");
      this.dropMark = { el: target.card.el, before: target.before };
    }
  }

  private onDrop(evt: DragEvent) {
    const dragged = this.dragged;
    if (!dragged) return;
    evt.preventDefault();
    const pos = this.dropPosition(evt);
    this.clearDropMarks();
    this.dragged = null;

    const order = Array.from(this.cards.keys()).filter((i) => i !== dragged);
    if (pos && pos.card.item !== dragged) {
      const at = order.indexOf(pos.card.item);
      order.splice(pos.before ? at : at + 1, 0, dragged);
    } else if (!pos) {
      order.push(dragged); // losgelaten op het lege deel van het bord: achteraan
    } else {
      return;
    }
    this.applyOrder(order);
  }

  /** Verplaatst een kaartje één plek; ook bruikbaar waar slepen niet werkt (mobiel). */
  private moveBy(item: TAbstractFile, delta: number) {
    const order = Array.from(this.cards.keys());
    const from = order.indexOf(item);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= order.length) return;
    order.splice(from, 1);
    order.splice(to, 0, item);
    this.applyOrder(order);
  }

  private applyOrder(order: TAbstractFile[]) {
    const folder = this.folder();
    if (!folder) return;
    this.plugin.setOrder(
      folder,
      order.map((i) => i.name),
    );

    const project = this.project;
    if (project) {
      const names = order.filter((i): i is TFile => i instanceof TFile).map((f) => f.basename);
      const scenes = reorderScenes(project.scenes, names);
      if (scenes.some((s, i) => s.name !== project.scenes[i].name)) {
        void this.plugin.writeLongformScenes(project, scenes);
      }
    }
    this.renderNow();

    // In een Longform-project staan de scènes altijd vóór de overige notities en submappen.
    const shown = Array.from(this.cards.keys());
    if (project && shown.some((item, i) => item !== order[i])) {
      new Notice(
        "Longform-scènes staan op het bord altijd vóór andere notities en submappen. " +
          "Voeg een notitie in Longform toe als scène om haar tussen de scènes te zetten.",
        7000,
      );
    }
  }

  // ------------------------------------------------------------- events

  /** Er is iets aangemaakt of verwijderd op dit pad. */
  onVaultChange(path: string) {
    if (path === this.folderPath || dirname(path) === this.folderPath) this.renderSoon();
  }

  onRename(file: TAbstractFile, oldPath: string) {
    if (file instanceof TFolder && (this.folderPath === oldPath || this.folderPath.startsWith(oldPath + "/"))) {
      this.folderPath = file.path + this.folderPath.slice(oldPath.length);
      this.app.workspace.requestSaveLayout();
      this.renderSoon();
      return;
    }
    if (dirname(oldPath) === this.folderPath || dirname(file.path) === this.folderPath) this.renderSoon();
  }

  onMetadataChange(file: TFile) {
    // Volgorde in Longform gewijzigd (of een indexbestand erbij gekomen): bord opnieuw opbouwen.
    if (file === this.project?.index || this.app.metadataCache.getFileCache(file)?.frontmatter?.longform) {
      if (!this.contentEl.contains(this.contentEl.ownerDocument.activeElement)) this.renderSoon();
    }
  }
}
