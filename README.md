# Scrivdian — Scrivener Inspector for Obsidian

Scrivener-style writing tools for [Obsidian](https://obsidian.md), in one plugin. Every part has its own
switch, so you only turn on what you use:

| Part | What you get | Default |
| --- | --- | --- |
| **Inspector** | Synopsis (top) and notes (bottom) for the open note or the folder you click | On |
| **Corkboard** | The notes and subfolders of a folder as index cards you can drag into order | On |
| **Label & status** | A status and a coloured label per note or folder, on the cards and in the Inspector | On |
| **Word target** | Word count with an optional target and progress bar, per note or per folder | Off |
| **Snapshots** | Save the text of a note before a rewrite and roll back later | Off |
| **Inline annotations** | Mark notes-to-self in the text that are left out when you compile | Off |
| **Binder target** | Lock one pane and open everything you click in the other (experimental) | Off |

It is built to sit next to [Longform](https://github.com/kevboh/longform): Longform is the binder and the
compiler, this plugin adds the Inspector, the corkboard and the rest.

<p>
  <img src="docs/corkboard.png" alt="The corkboard with six index cards" width="560">
  <img src="docs/inspector.png" alt="The Inspector with status, label, synopsis, notes and word target" width="240">
</p>

## Features

### Inspector

- One panel in the right sidebar, split vertically: synopsis at the top, notes at the bottom.
- Follows the note you open. Click a folder in the file explorer to describe a chapter, part or whole project.
- Drag the line between the two panes to resize them; double-click it to reset. The split is remembered.

### Corkboard

- Open any folder as a board of index cards: one card per note and per subfolder, with title and synopsis.
- Edit the synopsis on the card; it stays in sync with the Inspector.
- Drag a card by its title bar to change the order, or move it one place from its right-click menu.
- **Longform order.** If the folder is the scene folder of a Longform project, the cards follow Longform's
  scene order, and dragging writes the new order back to the project's index file. Each scene keeps its own
  indentation level. Notes that are not scenes, and subfolders, come after the scenes.
- In other folders the plugin keeps its own card order.
- Double-click a card's title bar to open the note, or to step into a subfolder. Right-click for status and label.

### Label & status

- Give a note or folder a status (To do, First draft, Revised…) and a coloured label (a point-of-view
  character, a storyline, anything).
- Shown on the cards and editable in the Inspector or from a card's right-click menu.
- The lists of statuses and labels are yours to edit in the settings.

### Word target

- Live word count at the bottom of the Inspector, for a note or for everything inside a folder.
- Set a target to get a progress bar. Frontmatter and annotations are not counted.

### Snapshots

- Take a snapshot of a note before you rewrite it, with an optional name.
- View a snapshot side by side with the current text (it opens in reading view), or restore it. Restoring puts back the text only,
  keeps the note's current properties, and first saves the current text as a new snapshot.
- Snapshots are ordinary notes in a folder of your choice (default `Snapshots/`), so they sync and back up
  like the rest of your vault, and they move along when you rename or move the note inside Obsidian.

### Inline annotations

- A command wraps the selection in `%%…%%`, Obsidian's own comment syntax, and removes it again.
- Annotations get a clear colour in the editor, are hidden in reading view, and are left out of your
  manuscript by Longform's **Remove Comments** compile step.
- Real footnotes stay what they are: use Obsidian's own **Insert footnote** command; those are exported.

### Binder target (experimental)

- Lock the pane you are writing in and have everything you click in the file explorer, in Longform's scene
  list, in the quick switcher or in a link open in the other pane.
- The target pane is marked with a coloured top edge. Clear the target from the status bar or with a command.
- The target is not remembered across restarts.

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

Turn parts on and off under **Settings → Scrivener Inspector → Onderdelen**. The interface is currently in
Dutch.

| Action | How |
| --- | --- |
| Show the Inspector for a note | Open the note |
| Show the Inspector for a folder | Click the folder in the file explorer |
| Open a folder as a corkboard | Right-click the folder → **Open als corkboard**, or the grid icon in the ribbon |
| Reorder cards | Drag a card by its title bar |
| Set status or label | The dropdowns in the Inspector, or right-click a card |
| Take a snapshot | **Snapshot maken** in the Inspector, or right-click a note → **Snapshots…** |
| Resize synopsis and notes | Drag the line between them (double-click to reset) |

### Commands

None of the commands has a default hotkey; assign your own under **Settings → Hotkeys**. A command only
shows up when its part is switched on.

| Command | What it does |
| --- | --- |
| **Inspector openen** | Opens and reveals the Inspector |
| **Naar synopsis springen** / **Naar notes springen** | Moves the cursor to the synopsis or the notes |
| **Corkboard openen voor de huidige map** | Opens the corkboard for the folder of the current note |
| **Snapshot maken van de huidige notitie** | Takes a snapshot right away |
| **Snapshots van de huidige notitie tonen** | Lists the snapshots to view, restore or delete |
| **Inline-annotatie aan/uit** | Wraps the selection in `%%…%%`, or removes the markers |
| **Binder-doel: vergrendel dit paneel en open bestanden in het andere** | Pins the current tab and targets the other pane |
| **Binder-doel: open bestanden voortaan in dit paneel** | Makes the current pane the target |
| **Binder-doel wissen** | Back to Obsidian's normal behaviour |

## Where your data is stored

| | Markdown note | Folder or other file |
| --- | --- | --- |
| **Synopsis** | Frontmatter property `synopsis` | Plugin data |
| **Notes** | Plugin data | Plugin data |
| **Status, label, word target** | Frontmatter properties `status`, `label`, `word-target` | Plugin data |
| **Card order** | Longform's index file (in a Longform project), otherwise plugin data | |
| **Snapshots** | Notes in the snapshot folder | – |

Synopsis and notes can each be switched between frontmatter and plugin data, and every property name can
be changed in the settings. Folders have no frontmatter, so their data always lives in plugin data.

Plugin data is the file `.obsidian/plugins/scrivener-inspector/data.json` in your vault. It is plain JSON,
keyed by path.

Good to know:

- Switching storage does not move text you have already written.
- Plugin data is linked to the path of a note or folder. Rename and move inside Obsidian, not in your
  file manager, or the link is lost.
- Deleting a note or folder also deletes its synopsis and notes from plugin data.
- When compiling with Longform, add the **Strip Frontmatter** step (and **Remove Comments** if you use
  annotations), otherwise synopsis and annotations end up in your manuscript.
- Add the snapshot folder to **Settings → Files and links → Excluded files** to keep snapshots out of
  search results and the quick switcher.
- The plugin does not take snapshots of a Longform index file, because Longform would see the copy as a
  second project.
- Synopsis and notes are plain text fields; Markdown is not rendered in the panel.
- Dragging cards uses desktop drag and drop. On mobile, long-press a card and use **Eén plek naar voren** /
  **Eén plek naar achteren** to move it.

## Compatibility

Requires Obsidian 1.5.0 or newer. Works on desktop and mobile.

## Support

Found a bug or have an idea? [Open an issue](https://github.com/wjvrgit/scrivdian/issues).

## Development

```bash
npm install
npm run dev     # rebuild on change
npm run build   # type-check and build main.js
npm test        # unit tests for the Obsidian-independent logic
```

## License

[MIT](LICENSE)

Scrivener is a trademark of Literature & Latte Ltd. This plugin is not affiliated with or endorsed by
Literature & Latte or Obsidian.
