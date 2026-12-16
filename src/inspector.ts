import { ItemView, TAbstractFile, TFile, TFolder, WorkspaceLeaf, setIcon } from "obsidian";
import type ScrivenerInspectorPlugin from "./main";
import { SnapshotModal } from "./snapshots";
import { DEFAULT_SETTINGS, TextField, VIEW_INSPECTOR } from "./types";
import { formatNumber } from "./util";

const TEXT_FIELDS: TextField[] = ["synopsis", "notes"];

export class InspectorView extends ItemView {
  private shown: TAbstractFile | null = null;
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

  constructor(leaf: WorkspaceLeaf, private plugin: ScrivenerInspectorPlugin) {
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

  async onOpen() {
    const root = this.contentEl;
    root.empty();
    root.addClass("scrinsp");

    const header = root.createDiv({ cls: "scrinsp-header" });
    this.headerIcon = header.createSpan({ cls: "scrinsp-header-icon" });
    const titles = header.createDiv({ cls: "scrinsp-header-text" });
    this.headerTitle = titles.createDiv({ cls: "scrinsp-title" });
    this.headerPath = titles.createDiv({ cls: "scrinsp-path" });

    root.createDiv({
      cls: "scrinsp-empty",
      text: "Open een notitie of klik op een map om de synopsis en notes te zien.",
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
    this.topPane = this.buildPane("synopsis", "Synopsis", "Waar gaat dit over, in een paar zinnen…");
    const divider = this.panesEl.createDiv({
      cls: "scrinsp-divider",
      attr: { "aria-label": "Sleep om te verdelen, dubbelklik om te herstellen" },
    });
    this.buildPane("notes", "Notes", "Losse aantekeningen, ideeën, to-do's…");
    this.applyRatio(this.plugin.settings.splitRatio);
    this.setupDivider(divider);

    // Woorddoel en snapshots
    this.footerEl = root.createDiv({ cls: "scrinsp-footer" });
    this.wordsEl = this.footerEl.createDiv({ cls: "scrinsp-words" });
    const wordsRow = this.wordsEl.createDiv({ cls: "scrinsp-words-row" });
    this.wordsText = wordsRow.createSpan({ cls: "scrinsp-words-text" });
    const targetWrap = wordsRow.createEl("label", { cls: "scrinsp-target" });
    targetWrap.createSpan({ text: "Doel" });
    this.targetInput = targetWrap.createEl("input", {
      cls: "scrinsp-target-input",
      attr: { type: "number", min: "0", step: "100", placeholder: "–", "aria-label": "Woorddoel" },
    });
    this.targetInput.addEventListener("input", () => {
      if (!this.shown) return;
      this.plugin.write(this.shown, "target", this.targetInput.value);
      this.drawWordCount();
    });
    const bar = this.wordsEl.createDiv({ cls: "scrinsp-bar" });
    this.barFill = bar.createDiv({ cls: "scrinsp-bar-fill" });

    this.snapsEl = this.footerEl.createDiv({ cls: "scrinsp-snaps" });
    const snapNow = this.snapsEl.createEl("button", { text: "Snapshot maken" });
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

  /** Werkt het paneel bij; velden waarin de cursor staat blijven ongemoeid tenzij het doel wisselt. */
  render() {
    if (!this.built) return;
    const { plugin } = this;
    const f = plugin.settings.features;
    const target = plugin.target;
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
      this.hints[field].toggleClass("is-unsaved", hint.endsWith("niet opgeslagen"));
      if (!switched && this.isFocused(area)) continue;
      const value = plugin.read(target, field);
      if (area.value !== value) area.value = value;
      if (switched) area.scrollTop = 0;
    }

    this.metaEl.toggleClass("is-hidden", !f.meta);
    if (f.meta) {
      const label = plugin.read(target, "label");
      this.fillSelect(this.statusSelect, plugin.settings.statuses, plugin.read(target, "status"), "Geen status", switched);
      this.fillSelect(
        this.labelSelect,
        plugin.settings.labels.map((l) => l.name),
        label,
        "Geen label",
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
      // Ook tellen als het woorddoel net is aangezet terwijl deze notitie al open stond.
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
      this.wordsText.setText("… woorden");
    } else if (hasGoal) {
      this.wordsText.setText(`${formatNumber(count)} / ${formatNumber(goal)} woorden`);
    } else {
      this.wordsText.setText(`${formatNumber(count)} ${count === 1 ? "woord" : "woorden"}`);
    }
    const ratio = hasGoal && count != null ? Math.min(1, count / goal) : 0;
    this.barFill.style.width = `${(ratio * 100).toFixed(1)}%`;
    this.barFill.toggleClass("is-done", hasGoal && count != null && count >= goal);
    this.barFill.parentElement?.toggleClass("is-hidden", !hasGoal);
  }
}
