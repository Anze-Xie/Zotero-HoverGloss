# Zotero HoverGloss

**English** | [简体中文](README_zh.md)

[![Zotero Version](https://img.shields.io/badge/Zotero-7%20--%2011-CC2936?style=flat-square)](https://www.zotero.org/)
[![Version](https://img.shields.io/badge/Version-1.0.9-007AFF?style=flat-square)](https://github.com/Anze-Xie/Zotero-HoverGloss)
[![License](https://img.shields.io/badge/License-MIT-34C759?style=flat-square)](LICENSE)
[![Listed in Zotero Chinese](https://zotero-chinese.com/badges/listed.svg)](https://zotero-chinese.com/plugins/)

A lightweight PDF hover-translation bubble plugin for **Zotero 7 – 11**. Designed to pair seamlessly with **[Translate for Zotero](https://github.com/windingwind/zotero-pdf-translate)**, HoverGloss lets you optionally save translations for words or phrases and automatically displays minimalist frosted-glass hover bubbles across every occurrence in the PDF—no repeated selection or re-translation needed.

## Preview

![Zotero HoverGloss Demo](image/demo1.png)

![operation](image/demo2.png)
---

## Features

- **Seamless Integration with Translate for Zotero (Optional Save)**
  - When you select an English word, term, or phrase in the PDF reader, a minimalist save bar appears at the bottom of the selection popup and automatically syncs the translation from `Translate for Zotero`.
  - Automatically trims trailing periods (`。`, `.`) appended by translation engines (while preserving ellipses `...` and common abbreviations such as `e.g.`), and lets you edit the translation before saving.
  - Simply click away if you do not want to save—leaving zero highlights or clutter behind.
- **Whole-PDF Matching & Pixel-Accurate Alignment**
  - Once a term is saved, all occurrences across the entire PDF are subtly underlined (toggleable at any time).
  - Prioritizes Zotero's native per-character PDF bounding boxes (`chars`) and unmerged vector text runs, ensuring crisp alignment even in two-column justified layouts, hyphenated line wraps, and `fi`/`fl` ligatures.
- **Minimalist Frosted-Glass Hover Bubbles**
  - Hover over any saved term to display a compact translation bubble automatically—no clicking or re-selecting required.
  - Automatically adapts to Zotero Light, Sepia, and Dark reader themes. Move the pointer onto the bubble to quickly edit (`✎`) or delete (`×`) an entry.
- **Dedicated Left-Sidebar "Bubbles" Tab**
  - Adds a dedicated 5th tab with a live count badge to the PDF reader's left sidebar (next to Thumbnails / Annotations / Outline / Bookmarks) to manage all saved bubbles for the current paper.
  - Supports instant search, inline editing, single-item deletion, confirmed bulk clear, underline/annotation-hover toggles, and one-click Markdown table export.
- **Non-Invasive & Compatible with Existing Highlights**
  - Never mutates PDF.js native text layers, preserving normal text selection, copying, zooming, search, and annotation workflows.
  - Works out of the box with existing highlight annotation comments (can be toggled off anytime in the sidebar or toolbar).

---

## Requirements

| Item | Details |
| :--- | :--- |
| **Zotero Version** | Zotero 7.0 – 11.* (`strict_min_version: 6.999`, `strict_max_version: 11.*` in `manifest.json`) |
| **Recommended Companion** | [Translate for Zotero](https://github.com/windingwind/zotero-pdf-translate) (optional; you can also type translations manually in the save bar) |

---

## Installation

1. Download the latest `zotero-hover-gloss.xpi` from [GitHub Releases](https://github.com/Anze-Xie/Zotero-HoverGloss/releases) or the root directory of this repository.
2. Open Zotero and go to **Tools → Plugins** (or **Add-ons**).
3. Click the gear icon in the top-right corner and choose **Install Plugin From File...** (or drag and drop the `.xpi` file directly into the Plugins Manager window).
4. Select `zotero-hover-gloss.xpi` and restart Zotero to activate the plugin.

---

## Usage

1. **Select & Optionally Save**: Highlight an English word or phrase in Zotero's built-in PDF reader. Once `Translate for Zotero` returns a result, the save bar auto-fills the cleaned translation; click **Save** (or edit and press `Enter`) to save it.
2. **Hover Anywhere in the PDF**: Move your cursor over any occurrence of that term in the current PDF to view its frosted-glass translation bubble immediately.
3. **Quick Edit & Delete**:
   - **In the bubble**: Move your cursor into the hover bubble and click `✎` to edit inline or `×` to remove.
   - **In the left sidebar**: Open the 5th **Bubbles** tab to search, edit, delete individual entries, or clear all entries for the paper.
   - **In the selection popup**: Re-select a saved term and click **Update** or **Delete**.
4. **Export Glossary**: Click **Copy** in the sidebar panel to copy the current paper's glossary as a Markdown table.

---

## Data Storage & Zotero Data Directory

HoverGloss uses **per-paper independent storage** instead of piling all papers into a single monolithic file:

1. **Standard Library Items (Default & Recommended) — Child Note Under Each Paper**
   - Saving your first bubble on a paper automatically creates a dedicated child note titled **`Hover Gloss 气泡词表`** right underneath the `PDF` attachment:
     ```text
     ▾ A Multi-Segment, Soft Growing Robot with Selective Steering
       ├─ PDF
       └─ Hover Gloss 气泡词表
     ```
   - The note stores a clean two-column HTML table (English Term / Translation) that you can inspect, search, or edit directly in Zotero's Note Editor—manual edits sync back to your PDF hover bubbles automatically.
   - **Syncs natively across devices via Zotero Sync** and stays organized with each paper. Clearing all bubbles for a paper automatically removes the empty child note.
2. **Standalone PDFs Without a Parent Item (Fallback)**
   - For top-level standalone PDFs without parent bibliographic metadata, terms are stored individually per PDF at `<Zotero Data Directory>/hover-gloss/<AttachmentKey>.json`.

### How to Locate Your Zotero Data Directory (Recommended)

Regardless of whether you have customized your storage path, the most reliable way to locate it is inside Zotero:

1. Open Zotero.
2. Navigate to **Edit → Settings / Preferences → Advanced → Files and Folders**.
3. Under **Data Directory Location**, click **Show Data Directory**.

The opened folder is your active Zotero Data Directory, which typically contains:

- `zotero.sqlite`: Core library database containing items, metadata, and per-paper child notes (`Hover Gloss 气泡词表`)
- `storage/`: Local storage directory for PDF attachments
- `hover-gloss/`: Per-file glossary folder for standalone PDFs without parent items (created only when needed)

### Default Data Directory Paths by OS

| Operating System | Default Data Directory | Notes |
| :--- | :--- | :--- |
| **Windows** | `C:\Users\<Username>\Zotero` | Profile/configuration files typically live in `C:\Users\<Username>\AppData\Roaming\Zotero` |
| **macOS** | `~/Zotero` | Profile/configuration files typically live in `~/Library/Application Support/Zotero` |
| **Linux** | `~/Zotero` | Profile/configuration files typically live in `~/.zotero/zotero/` |

### Backup & Migration Precautions

- **Fully quit Zotero first**: Always close Zotero completely before backing up, copying, or moving your data directory to prevent file locks or partial copies.
- **Never place the data directory directly inside cloud-sync folders**: Avoid storing the Zotero Data Directory inside OneDrive, iCloud, Nutstore, or Dropbox sync folders, as concurrent syncing can corrupt `zotero.sqlite`. Use Zotero's official Sync or WebDAV instead.
- **Copy everything when migrating to a custom path**: If you switch to a **Custom** location (e.g., `D:\ZoteroData`), copy `zotero.sqlite`, `storage/`, and `hover-gloss/` completely and keep a full backup before and after migration.

---

## Development & Build

### Project Structure

```text
Zotero-HoverGloss/
├── addon/
│   ├── manifest.json                 # Zotero 7–11 plugin manifest
│   ├── bootstrap.js                  # Restartless plugin lifecycle entry
│   └── chrome/content/
│       ├── icon.svg                  # Plugin icon
│       ├── matcher.js                # Term normalization, per-char matching & translation cleaning
│       ├── storage.js                # Per-paper child note storage, standalone fallback & Markdown export
│       ├── readerBridge.js           # Zotero reader bridge, hover bubbles & left sidebar panel
│       └── styles.css                # Minimalist frosted-glass theme styles
├── image/
│   └── demo.png                      # Demo screenshot
├── scripts/
│   └── build-xpi.mjs                 # Zero-dependency Node.js XPI packager
├── tests/
│   └── matcher.test.mjs              # Unit tests for matching, cleaning & note serialization
├── LICENSE
├── README.md                         # English README
└── README_zh.md                      # Simplified Chinese README
```

### Run Tests & Build `.xpi`

Requires Node.js 18+ (no external `npm install` dependencies):

```bash
# Run unit tests
node --test tests/matcher.test.mjs

# Build zotero-hover-gloss.xpi in the repository root
node scripts/build-xpi.mjs
```

---

## Author & License

- **Author**: [Anze Xie](https://github.com/Anze-Xie)
- **Repository**: [https://github.com/Anze-Xie/Zotero-HoverGloss](https://github.com/Anze-Xie/Zotero-HoverGloss)
- **License**: [MIT License](LICENSE)
