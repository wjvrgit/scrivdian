import { App, PluginSettingTab, Setting } from "obsidian";
import type ScrivdianPlugin from "./main";
import { DEFAULT_SETTINGS, Features, Storage } from "./types";
import { toHex6 } from "./util";

const FEATURES: { key: keyof Features; name: string; desc: string }[] = [
  {
    key: "inspector",
    name: "Inspector: synopsis & notes",
    desc: "Panel in the right sidebar with the synopsis on top and the notes below, for the open note or the folder you click.",
  },
  {
    key: "corkboard",
    name: "Corkboard",
    desc: "Shows the notes and subfolders of a folder as cards with title and synopsis; drag to change the order.",
  },
  {
    key: "meta",
    name: "Label & status",
    desc: "Give notes and folders a status (e.g. First draft) and a coloured label. Shown in the Inspector and on the cards.",
  },
  {
    key: "targets",
    name: "Word target",
    desc: "Word count with an optional target and progress bar at the bottom of the Inspector, per note or per folder.",
  },
  {
    key: "snapshots",
    name: "Snapshots",
    desc: "Capture the text of a note before a rewrite and restore an earlier version.",
  },
  {
    key: "annotations",
    name: "Inline annotations",
    desc: "A command to mark text as an annotation (%%…%%), and a clear colour for annotations in the editor. Longform leaves them out with the Remove Comments compile step.",
  },
  {
    key: "binderTarget",
    name: "Binder target (editor locking) — experimental",
    desc: "Lock a pane and have everything you click in the file explorer or Longform open in the other pane.",
  },
];

export class InspectorSettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: ScrivdianPlugin) {
    super(app, plugin);
  }

  display() {
    const { containerEl, plugin } = this;
    const s = plugin.settings;
    const f = s.features;
    containerEl.empty();

    new Setting(containerEl).setName("Parts").setHeading();
    for (const feature of FEATURES) {
      new Setting(containerEl)
        .setName(feature.name)
        .setDesc(feature.desc)
        .addToggle((toggle) =>
          toggle.setValue(f[feature.key]).onChange(async (value) => {
            f[feature.key] = value;
            await plugin.saveSettings();
            this.display();
          }),
        );
    }

    if (f.inspector || f.corkboard) {
      new Setting(containerEl).setName("Synopsis & notes").setHeading();
      containerEl.createEl("p", {
        cls: "setting-item-description",
        text:
          "Folders (and files that are not Markdown) have no frontmatter; their data always lives in plugin data. " +
          "Switching storage does not move text you have already written.",
      });
      this.storageSetting(
        "Store synopsis in",
        "In frontmatter the synopsis can also be used in Bases, Dataview and the note's properties.",
        "synopsisStorage",
        "synopsisKey",
      );
      this.storageSetting(
        "Store notes in",
        "Plugin data keeps long notes out of the note itself.",
        "notesStorage",
        "notesKey",
      );
      new Setting(containerEl)
        .setName("Follow folder clicks")
        .setDesc("Clicking a folder in the file explorer shows that folder in the Inspector.")
        .addToggle((toggle) =>
          toggle.setValue(s.followFolderClicks).onChange(async (value) => {
            s.followFolderClicks = value;
            await plugin.saveSettings();
          }),
        );
    }

    if (f.corkboard) {
      new Setting(containerEl).setName("Corkboard").setHeading();
      new Setting(containerEl)
        .setName("Open corkboard when clicking a folder")
        .setDesc(
          "Off: open the board by right-clicking a folder → Open as corkboard, with the ribbon icon or the command. " +
            "On: every click on a folder in the file explorer opens the board.",
        )
        .addToggle((toggle) =>
          toggle.setValue(s.corkboardOnFolderClick).onChange(async (value) => {
            s.corkboardOnFolderClick = value;
            await plugin.saveSettings();
          }),
        );
      new Setting(containerEl)
        .setName("Use Longform's order")
        .setDesc(
          "When the folder is the scene folder of a Longform project, the cards follow Longform's scene order " +
            "and dragging writes the new order back to the project's index file.",
        )
        .addToggle((toggle) =>
          toggle.setValue(s.longformOrder).onChange(async (value) => {
            s.longformOrder = value;
            await plugin.saveSettings();
          }),
        );
    }

    if (f.meta) {
      new Setting(containerEl).setName("Label & status").setHeading();
      new Setting(containerEl)
        .setName("Statuses")
        .setDesc("One status per line.")
        .addTextArea((area) => {
          area.inputEl.rows = 6;
          area.setValue(s.statuses.join("\n")).onChange(async (value) => {
            s.statuses = unique(value.split("\n").map((l) => l.trim()).filter(Boolean));
            plugin.saveSettingsSoon();
          });
        });
      new Setting(containerEl)
        .setName("Labels")
        .setDesc(
          "A label is a name with a colour, for example a point-of-view character or a storyline. " +
            "Notes remember a label by its name, so a renamed label has to be chosen again on the notes that used it.",
        )
        .addButton((btn) =>
          btn.setButtonText("Add label").onClick(async () => {
            s.labels.push({ name: "", color: "#888888" });
            await plugin.saveSettings();
            this.display();
          }),
        );
      s.labels.forEach((label, i) => {
        new Setting(containerEl)
          .setClass("scrivdian-label-row")
          .addText((text) =>
            text
              .setPlaceholder("Label name")
              .setValue(label.name)
              .onChange((value) => {
                label.name = value.trim();
                plugin.saveSettingsSoon();
              }),
          )
          .addColorPicker((picker) =>
            picker.setValue(toHex6(label.color)).onChange((value) => {
              label.color = value;
              plugin.saveSettingsSoon();
            }),
          )
          .addExtraButton((btn) =>
            btn
              .setIcon("trash-2")
              .setTooltip("Remove label")
              .onClick(async () => {
                s.labels.splice(i, 1);
                await plugin.saveSettings();
                this.display();
              }),
          );
      });
      this.keySetting("Property for status", "statusKey");
      this.keySetting("Property for label", "labelKey");
    }

    if (f.targets) {
      new Setting(containerEl).setName("Word target").setHeading();
      this.keySetting("Property for word target", "targetKey");
    }

    if (f.snapshots) {
      new Setting(containerEl).setName("Snapshots").setHeading();
      new Setting(containerEl)
        .setName("Snapshot folder")
        .setDesc(
          "Snapshots are ordinary notes in this folder. Add the folder to Settings → Files and links → Excluded files " +
            "to keep them out of search results and the quick switcher.",
        )
        .addText((text) =>
          text
            .setPlaceholder(DEFAULT_SETTINGS.snapshotFolder)
            .setValue(s.snapshotFolder)
            .onChange(async (value) => {
              s.snapshotFolder = value.trim().replace(/^\/+|\/+$/g, "") || DEFAULT_SETTINGS.snapshotFolder;
              plugin.saveSettingsSoon();
            }),
        );
    }

    if (f.annotations) {
      new Setting(containerEl).setName("Inline annotations").setHeading();
      containerEl.createEl("p", {
        cls: "setting-item-description",
        text:
          "Select text and run the command “Toggle inline annotation” (assign your own hotkey). " +
          "Annotations are Obsidian comments (%%…%%): hidden in reading view and easy to leave out when compiling. " +
          "For real footnotes use Obsidian's own command “Insert footnote”; those are exported.",
      });
    }

    if (f.binderTarget) {
      new Setting(containerEl).setName("Binder target").setHeading();
      containerEl.createEl("p", {
        cls: "setting-item-description",
        text:
          "Run the command “Binder target: lock this pane and open files in the other”. " +
          "The current tab is pinned; everything you click after that opens in the other pane (marked with a coloured edge). " +
          "Clear the target with the command “Clear binder target” or from the status bar. The target is not remembered after a restart.",
      });
    }
  }

  private storageSetting(
    name: string,
    desc: string,
    storageProp: "synopsisStorage" | "notesStorage",
    keyProp: "synopsisKey" | "notesKey",
  ) {
    const s = this.plugin.settings;
    new Setting(this.containerEl)
      .setName(name)
      .setDesc(desc)
      .addDropdown((dd) =>
        dd
          .addOption("frontmatter", "The note's frontmatter")
          .addOption("plugin", "Plugin data (not visible in the note)")
          .setValue(s[storageProp])
          .onChange(async (value) => {
            s[storageProp] = value as Storage;
            await this.plugin.saveSettings();
            this.display();
          }),
      );
    if (s[storageProp] === "frontmatter") {
      this.keySetting(`Property for ${keyProp === "synopsisKey" ? "synopsis" : "notes"}`, keyProp);
    }
  }

  private keySetting(name: string, prop: "synopsisKey" | "notesKey" | "statusKey" | "labelKey" | "targetKey") {
    const s = this.plugin.settings;
    new Setting(this.containerEl)
      .setName(name)
      .setDesc("Name of the property in a note's frontmatter.")
      .addText((text) =>
        text
          .setPlaceholder(DEFAULT_SETTINGS[prop])
          .setValue(s[prop])
          .onChange(async (value) => {
            s[prop] = value.trim() || DEFAULT_SETTINGS[prop];
            this.plugin.saveSettingsSoon();
          }),
      );
  }
}

function unique(list: string[]): string[] {
  return Array.from(new Set(list));
}
