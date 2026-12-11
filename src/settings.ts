import { App, PluginSettingTab, Setting } from "obsidian";
import type ScrivenerInspectorPlugin from "./main";
import { DEFAULT_SETTINGS, Features, LabelDef, Storage } from "./types";

const FEATURES: { key: keyof Features; name: string; desc: string }[] = [
  {
    key: "inspector",
    name: "Inspector: synopsis & notes",
    desc: "Paneel in de rechter zijbalk met boven de synopsis en onder de notes van de open notitie of aangeklikte map.",
  },
  {
    key: "corkboard",
    name: "Corkboard",
    desc: "Toont de notities en submappen van een map als kaartjes met titel en synopsis; sleep om de volgorde te wijzigen.",
  },
  {
    key: "meta",
    name: "Label & status",
    desc: "Geef notities en mappen een status (bijv. Eerste versie) en een gekleurd label. Zichtbaar in de Inspector en op de kaartjes.",
  },
  {
    key: "targets",
    name: "Woorddoel",
    desc: "Woordtelling met optioneel doel en voortgangsbalk onderaan de Inspector, per notitie of per map.",
  },
  {
    key: "snapshots",
    name: "Snapshots",
    desc: "Leg de tekst van een notitie vast vóór een herschrijving en zet een eerdere versie terug.",
  },
  {
    key: "annotations",
    name: "Inline-annotaties",
    desc: "Commando om tekst als annotatie (%%…%%) te markeren, en een opvallende kleur voor annotaties in de editor. Longform laat ze weg met de compile-stap Remove Comments.",
  },
  {
    key: "binderTarget",
    name: "Binder-doel (editor vergrendelen) — experimenteel",
    desc: "Vergrendel een paneel en laat alles wat je in de verkenner of Longform aanklikt in het andere paneel openen.",
  },
];

export class InspectorSettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: ScrivenerInspectorPlugin) {
    super(app, plugin);
  }

  display() {
    const { containerEl, plugin } = this;
    const s = plugin.settings;
    const f = s.features;
    containerEl.empty();

    new Setting(containerEl).setName("Onderdelen").setHeading();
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
          "Mappen (en bestanden die geen Markdown zijn) hebben geen frontmatter; hun gegevens staan altijd in de plugin-data. " +
          "Wisselen van opslagplaats verhuist bestaande tekst niet mee.",
      });
      this.storageSetting(
        "Synopsis opslaan in",
        "In de frontmatter is de synopsis ook bruikbaar in Bases, Dataview en de eigenschappen van de notitie.",
        "synopsisStorage",
        "synopsisKey",
      );
      this.storageSetting(
        "Notes opslaan in",
        "Plugin-data houdt lange aantekeningen buiten de notitie zelf.",
        "notesStorage",
        "notesKey",
      );
      new Setting(containerEl)
        .setName("Map volgen bij klik")
        .setDesc("Een klik op een map in de bestandsverkenner toont die map in de Inspector.")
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
        .setName("Corkboard openen bij klik op een map")
        .setDesc(
          "Uit: open het bord via rechtsklik op een map → Open als corkboard, de lintknop of het commando. " +
            "Aan: elke klik op een map in de verkenner opent het bord.",
        )
        .addToggle((toggle) =>
          toggle.setValue(s.corkboardOnFolderClick).onChange(async (value) => {
            s.corkboardOnFolderClick = value;
            await plugin.saveSettings();
          }),
        );
      new Setting(containerEl)
        .setName("Volgorde van Longform gebruiken")
        .setDesc(
          "Is de map de scènemap van een Longform-project, dan volgen de kaartjes de scènevolgorde van Longform " +
            "en schrijft slepen de nieuwe volgorde terug naar het indexbestand van het project.",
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
        .setName("Statussen")
        .setDesc("Eén status per regel.")
        .addTextArea((area) => {
          area.inputEl.rows = 6;
          area.setValue(s.statuses.join("\n")).onChange(async (value) => {
            s.statuses = unique(value.split("\n").map((l) => l.trim()).filter(Boolean));
            await plugin.saveSettings();
          });
        });
      new Setting(containerEl)
        .setName("Labels")
        .setDesc("Eén label per regel, als: Naam | #kleur. Bijvoorbeeld: Marit | #3e63dd")
        .addTextArea((area) => {
          area.inputEl.rows = 7;
          area.setValue(s.labels.map((l) => `${l.name} | ${l.color}`).join("\n")).onChange(async (value) => {
            s.labels = parseLabels(value);
            await plugin.saveSettings();
          });
        });
      this.keySetting("Eigenschap voor status", "statusKey");
      this.keySetting("Eigenschap voor label", "labelKey");
    }

    if (f.targets) {
      new Setting(containerEl).setName("Woorddoel").setHeading();
      this.keySetting("Eigenschap voor woorddoel", "targetKey");
    }

    if (f.snapshots) {
      new Setting(containerEl).setName("Snapshots").setHeading();
      new Setting(containerEl)
        .setName("Map voor snapshots")
        .setDesc(
          "Snapshots zijn gewone notities in deze map. Voeg de map toe aan Instellingen → Bestanden en links → Uitgesloten bestanden " +
            "om ze uit zoekresultaten en de snelkiezer te houden.",
        )
        .addText((text) =>
          text
            .setPlaceholder(DEFAULT_SETTINGS.snapshotFolder)
            .setValue(s.snapshotFolder)
            .onChange(async (value) => {
              s.snapshotFolder = value.trim().replace(/^\/+|\/+$/g, "") || DEFAULT_SETTINGS.snapshotFolder;
              await plugin.saveSettings();
            }),
        );
    }

    if (f.annotations) {
      new Setting(containerEl).setName("Inline-annotaties").setHeading();
      containerEl.createEl("p", {
        cls: "setting-item-description",
        text:
          "Selecteer tekst en gebruik het commando “Inline-annotatie aan/uit” (stel zelf een sneltoets in). " +
          "Annotaties zijn Obsidian-commentaar (%%…%%): onzichtbaar in de leesweergave en weg te laten bij het compileren. " +
          "Echte voetnoten maak je met Obsidians eigen commando “Voetnoot invoegen”; die gaan wel mee in de export.",
      });
    }

    if (f.binderTarget) {
      new Setting(containerEl).setName("Binder-doel").setHeading();
      containerEl.createEl("p", {
        cls: "setting-item-description",
        text:
          "Gebruik het commando “Binder-doel: vergrendel dit paneel en open bestanden in het andere”. " +
          "Het huidige tabblad wordt vastgepind; alles wat je daarna aanklikt opent in het andere paneel (gemarkeerd met een gekleurde rand). " +
          "Wis het doel met het commando “Binder-doel wissen” of via de statusbalk. Het doel wordt niet onthouden na een herstart.",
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
      this.keySetting(`Eigenschap voor ${keyProp === "synopsisKey" ? "synopsis" : "notes"}`, keyProp);
    }
  }

  private keySetting(name: string, prop: "synopsisKey" | "notesKey" | "statusKey" | "labelKey" | "targetKey") {
    const s = this.plugin.settings;
    new Setting(this.containerEl)
      .setName(name)
      .setDesc("Naam van de eigenschap (property) in de frontmatter van een notitie.")
      .addText((text) =>
        text
          .setPlaceholder(DEFAULT_SETTINGS[prop])
          .setValue(s[prop])
          .onChange(async (value) => {
            s[prop] = value.trim() || DEFAULT_SETTINGS[prop];
            await this.plugin.saveSettings();
          }),
      );
  }
}

function unique(list: string[]): string[] {
  return Array.from(new Set(list));
}

function parseLabels(text: string): LabelDef[] {
  const labels: LabelDef[] = [];
  for (const line of text.split("\n")) {
    const [rawName, rawColor] = line.split("|").map((p) => p.trim());
    if (!rawName || labels.some((l) => l.name === rawName)) continue;
    const color = /^#[0-9a-f]{3,8}$/i.test(rawColor ?? "") ? rawColor : "#888888";
    labels.push({ name: rawName, color });
  }
  return labels;
}
