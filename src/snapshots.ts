import { App, Modal, Notice, Setting, TFile, TFolder } from "obsidian";
import type ScrivenerInspectorPlugin from "./main";
import { dirname, joinPath, naturalCompare, timestamp } from "./util";

function splitFrontmatter(text: string): [string, string] {
  const match = text.match(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/);
  return match ? [match[0], text.slice(match[0].length)] : ["", text];
}

export class Snapshots {
  constructor(private app: App, private plugin: ScrivenerInspectorPlugin) {}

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
      new Notice("Van een snapshot kun je geen snapshot maken.");
      return null;
    }
    if (this.app.metadataCache.getFileCache(file)?.frontmatter?.longform) {
      new Notice("Van een Longform-indexbestand maakt de plug-in geen snapshot (Longform zou de kopie als tweede project zien).");
      return null;
    }
    try {
      const content = await this.app.vault.read(file);
      const dir = this.dirFor(file.path);
      await this.ensureFolder(dir);
      const clean = title.replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").trim();
      const base = `${dir}/${timestamp()}${clean ? " " + clean : ""}`;
      let path = `${base}.md`;
      for (let i = 2; this.app.vault.getAbstractFileByPath(path); i++) path = `${base} (${i}).md`;
      const snap = await this.app.vault.create(path, content);
      new Notice(`Snapshot gemaakt van "${file.basename}".`);
      this.plugin.refreshAll();
      return snap;
    } catch (err) {
      console.error("Scrivener Inspector: snapshot mislukt", err);
      new Notice("Snapshot maken is mislukt. Zie de console voor details.");
      return null;
    }
  }

  async restore(file: TFile, snapshot: TFile) {
    const saved = await this.create(file, "voor terugzetten");
    if (!saved) return;
    // Alleen de tekst gaat terug; de huidige eigenschappen (synopsis, status, …) blijven staan.
    const [frontmatter] = splitFrontmatter(await this.app.vault.read(file));
    const [, body] = splitFrontmatter(await this.app.vault.read(snapshot));
    await this.app.vault.modify(file, frontmatter + body);
    new Notice(`"${file.basename}" is teruggezet. De vorige tekst staat in een nieuwe snapshot.`);
  }

  async remove(snapshot: TFile) {
    await this.app.vault.trash(snapshot, true);
    this.plugin.refreshAll();
  }

  /** Snapshots verhuizen mee als de notitie wordt hernoemd of verplaatst. */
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
      console.error("Scrivener Inspector: snapshots verhuizen mislukt", err);
    }
  }
}

export class SnapshotModal extends Modal {
  constructor(app: App, private plugin: ScrivenerInspectorPlugin, private file: TFile) {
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
    this.titleEl.setText(`Snapshots van ${this.file.basename}`);

    let title = "";
    new Setting(contentEl)
      .setName("Nieuwe snapshot")
      .setDesc("Legt de tekst vast zoals die nu is. Een naam is optioneel.")
      .addText((text) => text.setPlaceholder("Bijv. voor herschrijven").onChange((v) => (title = v)))
      .addButton((btn) =>
        btn
          .setButtonText("Maak snapshot")
          .setCta()
          .onClick(async () => {
            await this.plugin.snapshots.create(this.file, title);
            this.draw();
          }),
      );

    const snaps = this.plugin.snapshots.list(this.file);
    if (snaps.length === 0) {
      contentEl.createEl("p", { cls: "setting-item-description", text: "Nog geen snapshots van deze notitie." });
      return;
    }
    for (const snap of snaps) {
      new Setting(contentEl)
        .setName(snap.basename)
        .addButton((btn) =>
          btn.setButtonText("Bekijken").onClick(async () => {
            this.close();
            await this.app.workspace.getLeaf("split", "vertical").openFile(snap);
          }),
        )
        .addButton((btn) =>
          btn.setButtonText("Terugzetten").onClick(async () => {
            await this.plugin.snapshots.restore(this.file, snap);
            this.draw();
          }),
        )
        .addButton((btn) =>
          btn
            .setButtonText("Verwijderen")
            .setWarning()
            .onClick(async () => {
              await this.plugin.snapshots.remove(snap);
              this.draw();
            }),
        );
    }
  }
}
