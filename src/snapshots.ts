import { App, Modal, Notice, Setting, TFile, TFolder } from "obsidian";
import type ScrivdianPlugin from "./main";
import { dirname, joinFrontmatter, joinPath, naturalCompare, splitFrontmatter, timestamp } from "./util";

export class Snapshots {
  constructor(private app: App, private plugin: ScrivdianPlugin) {}

  private root(): string {
    return joinPath(this.plugin.settings.snapshotFolder || "Snapshots");
  }

  isSnapshotPath(path: string): boolean {
    const root = this.root();
    return path === root || path.startsWith(root + "/");
  }

  dirFor(path: string): string {
    return joinPath(this.root(), path.replace(/\.md$/i, ""));
  }

  list(file: TFile): TFile[] {
    const dir = this.app.vault.getAbstractFileByPath(this.dirFor(file.path));
    if (!(dir instanceof TFolder)) return [];
    return dir.children
      .filter((c): c is TFile => c instanceof TFile)
      .sort((a, b) => naturalCompare(b.name, a.name));
  }

  private async ensureFolder(path: string) {
    let current = "";
    for (const part of path.split("/")) {
      current = current ? `${current}/${part}` : part;
      if (!this.app.vault.getAbstractFileByPath(current)) {
        await this.app.vault.createFolder(current);
      }
    }
  }

  async create(file: TFile, title = ""): Promise<TFile | null> {
    if (this.isSnapshotPath(file.path)) {
      new Notice("You cannot take a snapshot of a snapshot.");
      return null;
    }
    if (this.app.metadataCache.getFileCache(file)?.frontmatter?.longform) {
      new Notice("Scrivdian does not take snapshots of a Longform index file (Longform would see the copy as a second project).");
      return null;
    }
    try {
      // From the editor when the note is open: Obsidian writes typed text to disk only after a moment.
      const content = await this.plugin.currentText(file, false);
      const dir = this.dirFor(file.path);
      await this.ensureFolder(dir);
      const clean = title.replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").trim();
      const base = `${dir}/${timestamp()}${clean ? " " + clean : ""}`;
      let path = `${base}.md`;
      for (let i = 2; this.app.vault.getAbstractFileByPath(path); i++) path = `${base} (${i}).md`;
      const snap = await this.app.vault.create(path, content);
      new Notice(`Snapshot taken of "${file.basename}".`);
      this.plugin.refreshAll();
      return snap;
    } catch (err) {
      console.error("Scrivdian: snapshot failed", err);
      new Notice("Taking the snapshot failed. See the console for details.");
      return null;
    }
  }

  async restore(file: TFile, snapshot: TFile) {
    const saved = await this.create(file, "before restore");
    if (!saved) return;
    // Only the text goes back; the current properties (synopsis, status, …) stay.
    const [frontmatter] = splitFrontmatter(await this.plugin.currentText(file, false));
    const [, body] = splitFrontmatter(await this.app.vault.read(snapshot));
    await this.app.vault.modify(file, joinFrontmatter(frontmatter, body));
    new Notice(`"${file.basename}" was restored. The previous text is in a new snapshot.`);
  }

  async remove(snapshot: TFile) {
    // trashFile follows the user's preference (system trash, .trash or permanent); exists since Obsidian 1.6.6.
    const fm = this.app.fileManager as { trashFile?: (f: TFile) => Promise<unknown> };
    if (typeof fm.trashFile === "function") await fm.trashFile(snapshot);
    else await this.app.vault.trash(snapshot, true);
    this.plugin.refreshAll();
  }

  /** Snapshots move along when the note is renamed or moved. */
  async onRename(file: TFile, oldPath: string) {
    if (file.extension !== "md" || this.isSnapshotPath(oldPath) || this.isSnapshotPath(file.path)) return;
    const oldDir = this.app.vault.getAbstractFileByPath(this.dirFor(oldPath));
    if (!(oldDir instanceof TFolder)) return;
    const newDir = this.dirFor(file.path);
    if (this.app.vault.getAbstractFileByPath(newDir)) return;
    try {
      const parent = dirname(newDir);
      if (parent !== "/") await this.ensureFolder(parent);
      await this.app.vault.rename(oldDir, newDir);
    } catch (err) {
      console.error("Scrivdian: moving snapshots failed", err);
    }
  }
}

export class SnapshotModal extends Modal {
  constructor(app: App, private plugin: ScrivdianPlugin, private file: TFile) {
    super(app);
  }

  onOpen() {
    this.draw();
  }

  onClose() {
    this.contentEl.empty();
  }

  private draw() {
    const { contentEl } = this;
    contentEl.empty();
    this.titleEl.setText(`Snapshots of ${this.file.basename}`);

    let title = "";
    const create = async () => {
      await this.plugin.snapshots.create(this.file, title);
      this.draw();
    };
    new Setting(contentEl)
      .setName("New snapshot")
      .setDesc("Captures the text as it is now. A name is optional.")
      .addText((text) => {
        text.setPlaceholder("E.g. before rewrite").onChange((v) => (title = v));
        text.inputEl.addEventListener("keydown", (evt) => {
          if (evt.key === "Enter" && !evt.isComposing) {
            evt.preventDefault();
            void create();
          }
        });
      })
      .addButton((btn) => btn.setButtonText("Take snapshot").setCta().onClick(create));

    const snaps = this.plugin.snapshots.list(this.file);
    if (snaps.length === 0) {
      contentEl.createEl("p", { cls: "setting-item-description", text: "No snapshots of this note yet." });
      return;
    }
    for (const snap of snaps) {
      new Setting(contentEl)
        .setName(snap.basename)
        .addButton((btn) =>
          btn.setButtonText("View").onClick(async () => {
            this.close();
            // In reading view, so you do not keep writing in an old version by accident.
            await this.app.workspace.getLeaf("split", "vertical").openFile(snap, { state: { mode: "preview" } });
          }),
        )
        .addButton((btn) =>
          btn.setButtonText("Restore").onClick(async () => {
            await this.plugin.snapshots.restore(this.file, snap);
            this.draw();
          }),
        )
        .addButton((btn) =>
          btn
            .setButtonText("Delete")
            .setWarning()
            .onClick(async () => {
              await this.plugin.snapshots.remove(snap);
              this.draw();
            }),
        );
    }
  }
}
