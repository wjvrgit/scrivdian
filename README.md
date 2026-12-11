# Scrivdian — Scrivener Inspector for Obsidian

A Scrivener-style **Inspector** for [Obsidian](https://obsidian.md). Every note and every folder gets a
**synopsis** and a set of **notes**, shown in a split panel in the right sidebar: synopsis on top, notes below.

Open a note, or click a folder in the file explorer, and the Inspector follows along.

<img src="docs/inspector.png" alt="The Inspector panel with a synopsis on top and notes below" width="320">

## Features

- **Synopsis and notes side by side with your text.** One panel in the right sidebar, split vertically:
  synopsis at the top, notes at the bottom.
- **Works for folders too.** Click a folder in the file explorer to describe a chapter, part or whole
  project, not just single scenes.
- **Follows what you are working on.** The panel switches to the note you open; click back into the editor
  after selecting a folder and it returns to that note.
- **Resizable split.** Drag the line between the two panes; double-click it to reset. The split is remembered.
- **Your choice of storage.** Keep the synopsis in the note's frontmatter, where Bases, Dataview and the
  Properties view can use it, or keep everything out of your manuscript in the plugin's own data.
- **Survives reorganising.** Renaming or moving notes and folders inside Obsidian takes their synopsis and
  notes along.
- **Plays well with Longform.** Use Longform for projects, scenes and compiling, and the Inspector for what
  each scene is about.

## Installation

### From Obsidian

1. Open **Settings → Community plugins** and turn off Restricted mode if needed.
2. Select **Browse** and search for **Scrivener Inspector**.
3. Select **Install**, then **Enable**.

### With BRAT

1. Install the [BRAT](https://github.com/TfTHacker/obsidian42-brat) plugin.
2. Run **BRAT: Add a beta plugin for testing** and enter `wjvrgit/scrivdian`.

### Manually

1. Download `main.js`, `manifest.json` and `styles.css` from the
   [latest release](https://github.com/wjvrgit/scrivdian/releases/latest).
2. Put them in `<your vault>/.obsidian/plugins/scrivener-inspector/`.
3. Restart Obsidian and enable **Scrivener Inspector** under **Settings → Community plugins**.

## Usage

The Inspector opens in the right sidebar the first time you enable the plugin. After that, use the book
icon in the ribbon or the command palette.

| Action | How |
| --- | --- |
| Show the Inspector for a note | Open the note |
| Show the Inspector for a folder | Click the folder in the file explorer |
| Show the Inspector for any file or folder | Right-click → **Toon in Inspector** |
| Resize the two panes | Drag the line between them (double-click to reset) |

### Commands

The interface is currently in Dutch. None of the commands has a default hotkey; assign your own under
**Settings → Hotkeys**.

| Command | What it does |
| --- | --- |
| **Inspector openen** | Opens and reveals the Inspector |
| **Naar synopsis springen** | Moves the cursor to the synopsis |
| **Naar notes springen** | Moves the cursor to the notes |

## Where your text is stored

| | Markdown note | Folder or other file |
| --- | --- | --- |
| **Synopsis** | Frontmatter property `synopsis` | Plugin data |
| **Notes** | Plugin data | Plugin data |

Both can be changed per field under **Settings → Scrivener Inspector**: frontmatter or plugin data, and
the name of the frontmatter property. Folders have no frontmatter, so their text always lives in plugin data.

Plugin data is the file `.obsidian/plugins/scrivener-inspector/data.json` in your vault. It is plain JSON,
keyed by path.

Good to know:

- Switching storage does not move text you have already written.
- Plugin data is linked to the path of a note or folder. Rename and move inside Obsidian, not in your
  file manager, or the link is lost.
- Deleting a note or folder also deletes its synopsis and notes from plugin data.
- When compiling with Longform, add a step that strips frontmatter, otherwise the synopsis ends up in
  your manuscript.
- Synopsis and notes are plain text fields; Markdown is not rendered in the panel.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| Synopsis opslaan in | Frontmatter | Where the synopsis of a Markdown note is stored |
| Eigenschap voor synopsis | `synopsis` | Frontmatter property used for the synopsis |
| Notes opslaan in | Plugin data | Where the notes of a Markdown note are stored |
| Eigenschap voor notes | `notes` | Frontmatter property used for the notes (when stored in frontmatter) |
| Map volgen bij klik | On | Show a folder in the Inspector when you click it in the file explorer |

## Compatibility

Requires Obsidian 1.5.0 or newer. Works on desktop and mobile.

## Support

Found a bug or have an idea? [Open an issue](https://github.com/wjvrgit/scrivdian/issues).

## Development

```bash
npm install
npm run dev     # rebuild on change
npm run build   # type-check and build main.js
```

## License

[MIT](LICENSE)

Scrivener is a trademark of Literature & Latte Ltd. This plugin is not affiliated with or endorsed by
Literature & Latte or Obsidian.
