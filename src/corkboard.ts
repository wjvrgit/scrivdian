import {
  App,
  ItemView,
  Menu,
  Modal,
  Notice,
  Setting,
  TAbstractFile,
  TFile,
  TFolder,
  ViewStateResult,
  WorkspaceLeaf,
  setIcon,
} from "obsidian";
import { LongformProject, findLongformProject, reorderScenes } from "./longform";
import type ScrivdianPlugin from "./main";
import { VIEW_CORKBOARD } from "./types";
import { cleanFileName, dirname, eventElement, naturalCompare } from "./util";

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
  /** Filter on status and label: null shows everything, "" shows cards without one. */
  private filter: { status: string | null; label: string | null } = { status: null, label: null };
  private filtersEl!: HTMLElement;
  private addButton!: HTMLElement;
  private statusFilter!: HTMLSelectElement;
  private labelFilter!: HTMLSelectElement;
  private focusAfterRender: string | null = null;
  private renderTimer: number | null = null;

  constructor(leaf: WorkspaceLeaf, private plugin: ScrivdianPlugin) {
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
      attr: { "aria-label": "Go to parent folder" },
    });
    setIcon(this.upButton, "arrow-up");
    this.upButton.addEventListener("click", () => {
      const parent = this.folder()?.parent;
      if (parent) this.navigate(parent);
    });
    this.headerTitle = header.createDiv({ cls: "scrivcork-title" });
    this.headerInfo = header.createDiv({ cls: "scrivcork-info" });

    this.filtersEl = header.createDiv({ cls: "scrivcork-filters" });
    this.statusFilter = this.filtersEl.createEl("select", {
      cls: "dropdown",
      attr: { "aria-label": "Show only cards with this status" },
    });
    this.statusFilter.addEventListener("change", () => {
      this.filter.status = decodeFilter(this.statusFilter.value);
      this.renderNow();
    });
    this.labelFilter = this.filtersEl.createEl("select", {
      cls: "dropdown",
      attr: { "aria-label": "Show only cards with this label" },
    });
    this.labelFilter.addEventListener("change", () => {
      this.filter.label = decodeFilter(this.labelFilter.value);
      this.renderNow();
    });

    this.addButton = header.createDiv({ cls: "clickable-icon scrivcork-add", attr: { "aria-label": "New card" } });
    setIcon(this.addButton, "plus");
    this.addButton.addEventListener("click", () => this.promptNewCard());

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

  // ---------------------------------------------------------------- data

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
        return sa >= 0 ? -1 : 1; // Longform scenes first, in Longform order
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
      this.filtersEl.toggleClass("is-hidden", true);
      this.addButton.toggleClass("is-hidden", true);
      this.boardEl.createDiv({ cls: "scrivcork-empty", text: "This folder no longer exists." });
      return;
    }
    this.addButton.toggleClass("is-hidden", false);

    const all = this.collect(folder);
    this.drawFilters();
    const numbered = all.map((item, i) => ({ item, number: i + 1 }));
    const visible = numbered.filter(({ item }) => this.matches(item));

    this.headerTitle.setText(folder.isRoot() ? this.app.vault.getName() : folder.name);
    const count = this.isFiltered()
      ? `${visible.length} of ${all.length} cards`
      : `${all.length} ${all.length === 1 ? "card" : "cards"}`;
    this.headerInfo.setText(this.project ? `${count} · order from Longform` : count);
    this.upButton.toggleClass("is-hidden", folder.isRoot());

    if (visible.length === 0) {
      this.boardEl.createDiv({
        cls: "scrivcork-empty",
        text: all.length ? "No cards match the filter." : "This folder has no notes or subfolders yet.",
      });
      return;
    }
    visible.forEach(({ item, number }) => this.buildCard(item, number));
    this.markSelection();

    if (this.focusAfterRender) {
      for (const card of this.cards.values()) {
        if (card.item.path === this.focusAfterRender) card.synopsis.focus();
      }
      this.focusAfterRender = null;
    }
  }

  // -------------------------------------------------------------- filter

  private isFiltered(): boolean {
    return this.plugin.settings.features.meta && (this.filter.status !== null || this.filter.label !== null);
  }

  private matches(item: TAbstractFile): boolean {
    if (!this.isFiltered()) return true;
    const { status, label } = this.filter;
    if (status !== null && this.plugin.read(item, "status") !== status) return false;
    if (label !== null && this.plugin.read(item, "label") !== label) return false;
    return true;
  }

  private drawFilters() {
    const { plugin } = this;
    this.filtersEl.toggleClass("is-hidden", !plugin.settings.features.meta);
    const fill = (select: HTMLSelectElement, all: string, none: string, values: string[], current: string | null) => {
      const wanted = [ALL, ...values, NONE];
      if (current && !values.includes(current)) wanted.splice(wanted.length - 1, 0, current);
      const have = Array.from(select.options).map((o) => o.value);
      if (have.join("\u0000") !== wanted.join("\u0000")) {
        select.empty();
        for (const value of wanted) {
          const option = select.createEl("option", { text: value === ALL ? all : value === NONE ? none : value });
          option.value = value;
        }
      }
      select.value = encodeFilter(current);
      select.toggleClass("is-filtering", current !== null);
    };
    fill(this.statusFilter, "All statuses", "No status", plugin.settings.statuses, this.filter.status);
    fill(
      this.labelFilter,
      "All labels",
      "No label",
      plugin.labels().map((l) => l.name),
      this.filter.label,
    );
  }

  // ------------------------------------------------------------ new card

  private promptNewCard() {
    const folder = this.folder();
    if (!folder) return;
    new NewCardModal(this.app, (title) => void this.createCard(folder, title)).open();
  }

  private async createCard(folder: TFolder, rawTitle: string) {
    const title = cleanFileName(rawTitle);
    if (!title) return;
    const path = folder.isRoot() ? `${title}.md` : `${folder.path}/${title}.md`;
    if (this.app.vault.getAbstractFileByPath(path)) {
      new Notice(`There is already a note called "${title}" in this folder.`);
      return;
    }
    let file: TFile;
    try {
      file = await this.app.vault.create(path, "");
    } catch (err) {
      console.error("Scrivdian: creating the note failed", err);
      new Notice("The note could not be created. See the console for details.");
      return;
    }
    // In a Longform project a new note only counts as a scene once it is in the scene list.
    const project = this.plugin.settings.longformOrder
      ? findLongformProject(this.app, folder, this.plugin.longformOverrides)
      : null;
    if (project && !project.scenes.some((s) => s.name === file.basename)) {
      await this.plugin.writeLongformScenes(project, [...project.scenes, { name: file.basename, indent: 0 }]);
    }
    // A new card has no status or label yet, so it would be hidden by a filter.
    this.filter = { status: null, label: null };
    this.focusAfterRender = file.path;
    this.plugin.setTarget(file);
    this.renderNow();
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
    // Long-pressing a card is unreliable on phones and tablets, so the menu also has its own button.
    const more = head.createDiv({ cls: "clickable-icon scrivcork-card-menu", attr: { "aria-label": "Card menu" } });
    setIcon(more, "more-vertical");
    more.addEventListener("click", (evt) => this.openMenu(evt, item));
    more.addEventListener("dblclick", (evt) => evt.stopPropagation());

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
      if (this.isFiltered()) {
        // With a filter on, the board does not show the whole order.
        evt.preventDefault();
        new Notice("Clear the filter to reorder cards.");
        return;
      }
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
    // With a filter on, a changed status or label can make a card appear or disappear.
    if (this.isFiltered() && dirname(item.path) === this.folderPath && this.matches(item) !== !!card) {
      this.renderSoon();
      return;
    }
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
    if (eventElement(evt)?.tagName === "TEXTAREA") return; // the normal text menu inside the synopsis
    this.openMenu(evt, item);
  }

  private openMenu(evt: MouseEvent, item: TAbstractFile) {
    evt.preventDefault();
    const { plugin } = this;
    const menu = new Menu();
    menu.addItem((i) =>
      i
        .setTitle(item instanceof TFolder ? "Open folder as corkboard" : "Open")
        .setIcon(item instanceof TFolder ? "layout-grid" : "file-text")
        .onClick(() => this.open(item, false)),
    );
    if (item instanceof TFile) {
      menu.addItem((i) => i.setTitle("Open in new tab").setIcon("file-plus").onClick(() => this.open(item, true)));
    }
    const position = this.isFiltered() ? -1 : Array.from(this.cards.keys()).indexOf(item);
    menu.addSeparator();
    menu.addItem((i) =>
      i
        .setTitle("Move one place forward")
        .setIcon("arrow-left")
        .setDisabled(position <= 0)
        .onClick(() => this.moveBy(item, -1)),
    );
    menu.addItem((i) =>
      i
        .setTitle("Move one place back")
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
      for (const l of plugin.labels()) {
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

  // ------------------------------------------------------------ dragging

  private clearDropMarks() {
    if (!this.dropMark) return;
    this.dropMark.el.removeClass("drop-before");
    this.dropMark.el.removeClass("drop-after");
    this.dropMark = null;
  }

  private dropPosition(evt: DragEvent): { card: Card; before: boolean } | null {
    const el = eventElement(evt)?.closest(".scrivcork-card") ?? null;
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
    // Only touch the DOM when the drop position really changes.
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
      order.push(dragged); // dropped on the empty part of the board: goes last
    } else {
      return;
    }
    this.applyOrder(order);
  }

  /** Moves a card one place; also works where dragging does not (mobile). */
  private moveBy(item: TAbstractFile, delta: number) {
    if (this.isFiltered()) return;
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

    // In a Longform project the scenes always come before the other notes and subfolders.
    const shown = Array.from(this.cards.keys());
    if (project && shown.some((item, i) => item !== order[i])) {
      new Notice(
        "Longform scenes always come before other notes and subfolders on the board. " +
          "Add a note as a scene in Longform to place it between the scenes.",
        7000,
      );
    }
  }

  // ------------------------------------------------------------- events

  /** Something was created or deleted at this path. */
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
    // The order changed in Longform (or an index file appeared): rebuild the board.
    if (file === this.project?.index || this.app.metadataCache.getFileCache(file)?.frontmatter?.longform) {
      if (!this.contentEl.contains(this.contentEl.ownerDocument.activeElement)) this.renderSoon();
    }
  }
}

const ALL = "\u0001all";
const NONE = "\u0001none";

function encodeFilter(value: string | null): string {
  return value === null ? ALL : value === "" ? NONE : value;
}

function decodeFilter(value: string): string | null {
  return value === ALL ? null : value === NONE ? "" : value;
}

class NewCardModal extends Modal {
  constructor(app: App, private onSubmit: (title: string) => void) {
    super(app);
  }

  onOpen() {
    this.titleEl.setText("New card");
    let title = "";
    const submit = () => {
      if (!title.trim()) return;
      this.close();
      this.onSubmit(title);
    };
    new Setting(this.contentEl)
      .setName("Title")
      .setDesc("Becomes the name of the new note.")
      .addText((text) => {
        text.onChange((value) => (title = value));
        text.inputEl.addEventListener("keydown", (evt) => {
          if (evt.key === "Enter" && !evt.isComposing) {
            evt.preventDefault();
            submit();
          }
        });
        window.setTimeout(() => text.inputEl.focus(), 0);
      })
      .addButton((btn) => btn.setButtonText("Create").setCta().onClick(submit));
  }

  onClose() {
    this.contentEl.empty();
  }
}
