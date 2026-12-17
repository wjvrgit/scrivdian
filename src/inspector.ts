import { ItemView, TAbstractFile, TFile, TFolder, ViewStateResult, WorkspaceLeaf, setIcon } from "obsidian";
import type ScrivdianPlugin from "./main";
import { SnapshotModal } from "./snapshots";
import { DEFAULT_SETTINGS, TextField, VIEW_INSPECTOR } from "./types";
import { formatNumber } from "./util";

const TEXT_FIELDS: TextField[] = ["synopsis", "notes"];

export class InspectorView extends ItemView {
  private shown: TAbstractFile | null = null;
  /** When pinned, the panel stays on this note or folder instead of following what you open. */
  private pinned: TAbstractFile | null = null;
  private pinnedPath: string | null = null;
  private pinButton!: HTMLElement;
  private built = false;
  private headerIcon!: HTMLElement;
  private headerTitle!: HTMLElement;
  private headerPath!: HTMLElement;
  private metaEl!: HTMLElement;
  private statusSelect!: HTMLSelectElement;
  private labelSelect!: HTMLSelectElement;
  private labelDot!: HTMLElement;
  private panesEl!: HTMLElement;
  private topPane!: HTMLElement;
  private footerEl!: HTMLElement;
  private wordsEl!: HTMLElement;
  private wordsText!: HTMLElement;
  private targetInput!: HTMLInputElement;
  private barFill!: HTMLElement;
  private snapsEl!: HTMLElement;
  private snapsButton!: HTMLButtonElement;
  private areas = {} as Record<TextField, HTMLTextAreaElement>;
  private hints = {} as Record<TextField, HTMLElement>;
  private countToken = 0;
  private lastCount: number | null = null;
  private counting = false;

  constructor(leaf: WorkspaceLeaf, private plugin: ScrivdianPlugin) {
    super(leaf);
  }

  getViewType() {
    return VIEW_INSPECTOR;
  }

  getDisplayText() {
    return "Inspector";
  }

  getIcon() {
    return "book-open";
  }

  getState(): Record<string, unknown> {
    return { pinned: this.pinned?.path ?? this.pinnedPath };
  }

  async setState(state: { pinned?: string | null } | null, result: ViewStateResult): Promise<void> {
    this.pinnedPath = state && typeof state.pinned === "string" ? state.pinned : null;
    this.pinned = null;
    await super.setState(state, result);
    this.render();
  }

  /** The note or folder this panel shows: the pinned one, or else whatever is open. */
  current(): TAbstractFile | null {
    if (!this.pinned && this.pinnedPath) {
      // Restored from a saved layout: the vault may not have been loaded when the state arrived.
      this.pinned =
        this.pinnedPath === "/" ? this.app.vault.getRoot() : this.app.vault.getAbstractFileByPath(this.pinnedPath);
      if (this.pinned) this.pinnedPath = null;
    }
    return this.pinned ?? this.plugin.target;
  }

  /** Lets the panel follow the open note or the chosen folder again. */
  unpin() {
    if (this.pinned || this.pinnedPath) this.setPinned(null);
  }

  onRenamed(file: TAbstractFile, oldPath: string) {
    // A layout saved before the vault was loaded may still hold the pin as a path.
    if (this.pinnedPath === oldPath) this.pinnedPath = file.path;
    else if (this.pinnedPath?.startsWith(oldPath + "/")) this.pinnedPath = file.path + this.pinnedPath.slice(oldPath.length);
    const p = this.pinned;
    // The saved layout holds the pin by path, so it has to be written again.
    if (this.pinnedPath || (p && (p === file || p.path.startsWith(file.path + "/")))) this.app.workspace.requestSaveLayout();
    this.render();
  }

  onDeleted(file: TAbstractFile) {
    const p = this.pinned;
    if (p && (p === file || p.path.startsWith(file.path + "/"))) this.setPinned(null);
  }

  private setPinned(target: TAbstractFile | null) {
    this.pinned = target;
    this.pinnedPath = null;
    this.app.workspace.requestSaveLayout();
    this.render();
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
    this.pinButton = header.createDiv({ cls: "clickable-icon scrinsp-pin" });
    setIcon(this.pinButton, "pin");
    this.pinButton.addEventListener("click", () => this.setPinned(this.pinned ? null : this.shown));

    root.createDiv({
      cls: "scrinsp-empty",
      text: "Open a note or click a folder to see its synopsis and notes.",
    });

    // Label & status
    this.metaEl = root.createDiv({ cls: "scrinsp-meta" });
    const statusWrap = this.metaEl.createEl("label", { cls: "scrinsp-meta-item" });
    statusWrap.createSpan({ cls: "scrinsp-meta-name", text: "Status" });
    this.statusSelect = statusWrap.createEl("select", { cls: "dropdown scrinsp-select" });
    this.statusSelect.addEventListener("change", () => {
      if (this.shown) this.plugin.write(this.shown, "status", this.statusSelect.value);
    });
    const labelWrap = this.metaEl.createEl("label", { cls: "scrinsp-meta-item" });
    const labelName = labelWrap.createSpan({ cls: "scrinsp-meta-name" });
    this.labelDot = labelName.createSpan({ cls: "scrinsp-label-dot" });
    labelName.createSpan({ text: "Label" });
    this.labelSelect = labelWrap.createEl("select", { cls: "dropdown scrinsp-select" });
    this.labelSelect.addEventListener("change", () => {
      if (this.shown) this.plugin.write(this.shown, "label", this.labelSelect.value);
    });

    // Synopsis / notes
    this.panesEl = root.createDiv({ cls: "scrinsp-panes" });
    this.topPane = this.buildPane("synopsis", "Synopsis", "What is this about, in a few sentences…");
    const divider = this.panesEl.createDiv({
      cls: "scrinsp-divider",
      attr: { "aria-label": "Drag to resize, double-click to reset" },
    });
    this.buildPane("notes", "Notes", "Loose notes, ideas, to-dos…");
    this.applyRatio(this.plugin.settings.splitRatio);
    this.setupDivider(divider);

    // Word target and snapshots
    this.footerEl = root.createDiv({ cls: "scrinsp-footer" });
    this.wordsEl = this.footerEl.createDiv({ cls: "scrinsp-words" });
    const wordsRow = this.wordsEl.createDiv({ cls: "scrinsp-words-row" });
    this.wordsText = wordsRow.createSpan({ cls: "scrinsp-words-text" });
    const targetWrap = wordsRow.createEl("label", { cls: "scrinsp-target" });
    targetWrap.createSpan({ text: "Target" });
    this.targetInput = targetWrap.createEl("input", {
      cls: "scrinsp-target-input",
      attr: { type: "number", min: "0", step: "100", placeholder: "–", "aria-label": "Word target" },
    });
    this.targetInput.addEventListener("input", () => {
      if (!this.shown) return;
      this.plugin.write(this.shown, "target", this.targetInput.value);
      this.drawWordCount();
    });
    const bar = this.wordsEl.createDiv({ cls: "scrinsp-bar" });
    this.barFill = bar.createDiv({ cls: "scrinsp-bar-fill" });

    this.snapsEl = this.footerEl.createDiv({ cls: "scrinsp-snaps" });
    const snapNow = this.snapsEl.createEl("button", { text: "Take snapshot" });
    snapNow.addEventListener("click", () => {
      if (this.shown instanceof TFile) void this.plugin.snapshots.create(this.shown);
    });
    this.snapsButton = this.snapsEl.createEl("button", { text: "Snapshots…" });
    this.snapsButton.addEventListener("click", () => {
      if (this.shown instanceof TFile) new SnapshotModal(this.app, this.plugin, this.shown).open();
    });

    this.built = true;
    this.render();
  }

  async onClose() {
    this.built = false;
    this.contentEl.empty();
  }

  private buildPane(field: TextField, label: string, placeholder: string): HTMLElement {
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

  focusField(field: TextField) {
    this.areas[field]?.focus();
  }

  private isFocused(el: HTMLElement) {
    return el.ownerDocument.activeElement === el;
  }

  private fillSelect(select: HTMLSelectElement, options: string[], value: string, emptyLabel: string, switched: boolean) {
    const wanted = ["", ...options];
    if (value && !options.includes(value)) wanted.push(value);
    const current = Array.from(select.options).map((o) => o.value);
    if (current.join("\u0000") !== wanted.join("\u0000")) {
      select.empty();
      for (const opt of wanted) {
        const el = select.createEl("option", { text: opt || emptyLabel });
        el.value = opt;
      }
    }
    if (switched || !this.isFocused(select) || select.value === "") select.value = value;
  }

  /** Updates the panel; fields that have the cursor are left alone unless the target switches. */
  render() {
    if (!this.built) return;
    const { plugin } = this;
    const f = plugin.settings.features;
    const target = this.current();
    const switched = target !== this.shown;
    this.shown = target;

    const isPinned = !!this.pinned;
    this.pinButton.toggleClass("is-active", isPinned);
    this.pinButton.toggleClass("is-hidden", !target);
    this.pinButton.setAttribute(
      "aria-label",
      isPinned ? "Unpin: follow the note you open again" : "Pin: keep the Inspector on this note",
    );

    this.contentEl.toggleClass("is-empty", !target);
    if (!target) {
      this.headerIcon.empty();
      this.headerTitle.setText("Inspector");
      this.headerPath.setText("");
      return;
    }

    const isFolder = target instanceof TFolder;
    const isRoot = isFolder && target.isRoot();
    const isNote = target instanceof TFile && target.extension === "md";
    setIcon(this.headerIcon, isFolder ? "folder" : "file-text");
    this.headerTitle.setText(
      isRoot ? this.app.vault.getName() : target instanceof TFile ? target.basename : target.name,
    );
    this.headerPath.setText(isRoot ? "/" : target.parent && !target.parent.isRoot() ? target.parent.path : "");

    for (const field of TEXT_FIELDS) {
      const area = this.areas[field];
      const hint = plugin.storageLabel(target, field);
      this.hints[field].setText(hint);
      this.hints[field].toggleClass("is-unsaved", hint.endsWith("not saved"));
      if (!switched && this.isFocused(area)) continue;
      const value = plugin.read(target, field);
      if (area.value !== value) area.value = value;
      if (switched) area.scrollTop = 0;
    }

    this.metaEl.toggleClass("is-hidden", !f.meta);
    if (f.meta) {
      const label = plugin.read(target, "label");
      this.fillSelect(this.statusSelect, plugin.settings.statuses, plugin.read(target, "status"), "No status", switched);
      this.fillSelect(
        this.labelSelect,
        plugin.labels().map((l) => l.name),
        label,
        "No label",
        switched,
      );
      const color = plugin.labelColor(label);
      this.labelDot.style.backgroundColor = color ?? "transparent";
      this.labelDot.toggleClass("is-empty", !color);
    }

    const showWords = f.targets && (isNote || isFolder);
    const showSnaps = f.snapshots && isNote && !plugin.snapshots.isSnapshotPath(target.path);
    this.footerEl.toggleClass("is-hidden", !showWords && !showSnaps);
    this.wordsEl.toggleClass("is-hidden", !showWords);
    this.snapsEl.toggleClass("is-hidden", !showSnaps);
    if (showWords) {
      if (switched || !this.isFocused(this.targetInput)) {
        const value = plugin.read(target, "target");
        if (this.targetInput.value !== value) this.targetInput.value = value;
      }
      if (switched) this.lastCount = null;
      // Also count when the word target was just switched on while this note was already open.
      if (this.lastCount === null && !this.counting) this.updateWordCount();
      this.drawWordCount();
    }
    if (showSnaps && target instanceof TFile) {
      const n = plugin.snapshots.list(target).length;
      this.snapsButton.setText(n ? `Snapshots (${n})…` : "Snapshots…");
    }
  }

  updateWordCount() {
    const target = this.shown;
    if (!this.built || !target || !this.plugin.settings.features.targets) return;
    const token = ++this.countToken;
    this.counting = true;
    void this.plugin
      .wordCount(target)
      .then((count) => {
        if (token !== this.countToken || this.shown !== target) return;
        this.lastCount = count;
        this.drawWordCount();
      })
      .finally(() => {
        if (token === this.countToken) this.counting = false;
      });
  }

  private drawWordCount() {
    const count = this.lastCount;
    const goal = parseInt(this.targetInput.value, 10);
    const hasGoal = Number.isFinite(goal) && goal > 0;
    if (count == null) {
      this.wordsText.setText("… words");
    } else if (hasGoal) {
      this.wordsText.setText(`${formatNumber(count)} / ${formatNumber(goal)} words`);
    } else {
      this.wordsText.setText(`${formatNumber(count)} ${count === 1 ? "word" : "words"}`);
    }
    const ratio = hasGoal && count != null ? Math.min(1, count / goal) : 0;
    this.barFill.style.width = `${(ratio * 100).toFixed(1)}%`;
    this.barFill.toggleClass("is-done", hasGoal && count != null && count >= goal);
    this.barFill.parentElement?.toggleClass("is-hidden", !hasGoal);
  }
}
