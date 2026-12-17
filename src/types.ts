export const VIEW_INSPECTOR = "scrivdian-inspector";
export const VIEW_CORKBOARD = "scrivdian-corkboard";

export type Field = "synopsis" | "notes" | "status" | "label" | "target";
export type TextField = "synopsis" | "notes";
export type Storage = "frontmatter" | "plugin";
export const ALL_FIELDS: Field[] = ["synopsis", "notes", "status", "label", "target"];

export type ItemData = Partial<Record<Field, string>>;

export interface LabelDef {
  name: string;
  color: string;
}

export interface Features {
  inspector: boolean;
  corkboard: boolean;
  meta: boolean;
  targets: boolean;
  snapshots: boolean;
  annotations: boolean;
  binderTarget: boolean;
}

export interface Settings {
  features: Features;
  synopsisStorage: Storage;
  notesStorage: Storage;
  synopsisKey: string;
  notesKey: string;
  statusKey: string;
  labelKey: string;
  targetKey: string;
  followFolderClicks: boolean;
  corkboardOnFolderClick: boolean;
  longformOrder: boolean;
  statuses: string[];
  labels: LabelDef[];
  snapshotFolder: string;
  splitRatio: number;
}

export interface PluginData {
  settings: Settings;
  items: Record<string, ItemData>;
  order: Record<string, string[]>;
}

export const DEFAULT_SETTINGS: Settings = {
  features: {
    inspector: true,
    corkboard: true,
    meta: true,
    targets: false,
    snapshots: false,
    annotations: false,
    binderTarget: false,
  },
  synopsisStorage: "frontmatter",
  notesStorage: "plugin",
  synopsisKey: "synopsis",
  notesKey: "notes",
  statusKey: "status",
  labelKey: "label",
  targetKey: "word-target",
  followFolderClicks: true,
  corkboardOnFolderClick: false,
  longformOrder: true,
  statuses: ["To do", "In progress", "First draft", "Revised", "Done"],
  labels: [
    { name: "Red", color: "#e5484d" },
    { name: "Orange", color: "#f76b15" },
    { name: "Yellow", color: "#e2a200" },
    { name: "Green", color: "#30a46c" },
    { name: "Blue", color: "#3e63dd" },
    { name: "Purple", color: "#8e4ec6" },
  ],
  snapshotFolder: "Snapshots",
  splitRatio: 0.4,
};
