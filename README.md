# Vault Code

<h3 align="center" style="color: #3b82f6; margin: 1rem 0; "><strong>A workspace for your notes, code, and project files.</strong></h3>

**Vault Code** is an Obsidian plugin that turns your vault into a workspace for notes, code, and files. Plan on Kanban boards, view hidden files, edit code, view HTML, SVG and data, review Git diffs, and chat with AI in one place.

![Vault Code editor and HTML preview in Obsidian](docs/assets/vc-code-editing-gh.jpg)

**Vault Code** follows your Obsidian display language and supports English, English (GB), 繁體中文, 简体中文, 日本語, 한국어, Español, Português, Português do Brasil, Français, Italiano, Deutsch, Polski, and Русский.

---

## At a glance

* **Plan projects** with Kanban boards made from the folders and notes you already use.
* **Find and organize files** with vault-wide search, a Recent files sidebar, and controls for hidden files.
* **Edit project files** with a code editor for scripts, stylesheets, and the Markdown behind your notes.
* **Preview your work** by opening web pages, diagrams, and data tables in Obsidian.
* **Ask AI about your work** by bringing notes or selected text into a conversation with your chosen provider on desktop.
* **Review changes with Git** and commit individual files from the editor on desktop.

---

## What you can do

### 🗂️ Turn project folders into Kanban boards

Right-click a project folder in the File explorer and choose **Open as Kanban**. Subfolders become columns, and notes and nested folders become cards. Use the structure you already have or add columns like To do, In progress, and Done.

* Drag cards between columns to move their notes or folders in the vault.
* Edit titles and descriptions on note cards, tick checklist items, and see cover images at a glance.
* Find cards with search and tag filters. Use icons to distinguish boards, columns, and cards.

### 🎨 Make files and folders easier to spot

Right-click a file, folder, or Kanban card and choose **Change icon**. Built-in icons and emoji work offline. You can see your choices in the File explorer, on tabs, and beside titles.

* Type `:` followed by a name to insert an icon or emoji in a note or Kanban card description.
* Already using Iconize? Preview and import your existing icons from **Settings → Vault Code → Icons**.

### ✏️ Edit code right where you write notes

Scripts, styles, and config files open right next to your notes.

* **170+ file extensions supported**: Python, JavaScript, TypeScript, Rust, Go, SQL, HTML, CSS, JSON, YAML, and more.
* **Markdown source**: Right-click a `.md` file and choose **Edit in code editor**, or click `</>` in the tab header. Handy for frontmatter, tables, and regex edits.
* **Familiar controls**: Line numbers, bracket matching, code folding, line duplication, commenting, and go-to-line.
* **Fits your workspace**: The editor follows your theme, font size, and light or dark mode.

### 👁️ See your hidden dotfiles and configs

* Reveal `.gitignore`, `.env`, `.dockerignore`, and `.github/` in the file explorer.
* Open extensionless files such as `Makefile`, `Dockerfile`, `LICENSE`, and `CNAME`.
* Hide `.git`, `node_modules`, and other clutter with ignore rules.

### 🌐 Preview files beside your code

Switch between code and preview with the **Preview** button or **Toggle code / preview** command.

* Render HTML, SVG, and MJML, including linked styles and images.
* View Mermaid diagrams, JSON, CSV/TSV, JSONL/NDJSON, and diff/patch files.
* Edit supported table cells with **Apply** or **Cancel**. Invalid or ambiguous data stays read-only.
* Open saved website shortcuts (`.webloc`) in **Web Viewer** when it’s enabled, or in your default browser.

### 🔍 Find & replace

Press <kbd>Cmd</kbd> / <kbd>Ctrl</kbd> + <kbd>F</kbd> to search, or <kbd>Cmd</kbd> / <kbd>Ctrl</kbd> + <kbd>H</kbd> to replace.

* Search across lines with a live match count, plus case (`Aa`), whole-word (`\b`), and regex (`.*`) toggles.

### 📂 Create, rename & organize files

Right-click a file or folder in the explorer:

* **New note here**: Create a Markdown note in that folder.
* **New folder here**: Name a folder directly in the explorer.
* **New file here (any extension)**: Create any file type, including dotfiles and nested paths such as `src/components/Button.tsx`.
* **Edit file name and extension...**: Rename files or change their extensions with built-in validation.
* **Add external folder by symlink (Desktop)**: Link any folder on your disk into your vault.
* **Show unlinked media**: Find images, audio, and video no note or canvas links to, and trash them in bulk.

Lost track of what you just worked on? The **Recent files** sidebar tab lists files of any type by last edit or addition, grouped into Today, Yesterday, and earlier. Outside changes show up too; files your ignore rules hide stay hidden.

Need that one line in a config file? **Find in files** (left sidebar, or the *Find in files* command) looks through the text of every visible file, not just notes, with case, whole-word, and regex toggles. Click a result to open the file at that line; select text first and the command searches for it.

### 🌿 Review changes with Git (Desktop)

When your vault is inside a Git repository:

* Compare file contents with the last commit directly in the editor.
* Jump between changes and keep or revert individual hunks.
* See the current branch and changed-file count in the status bar.
* Commit an individual file with a message, or discard its changes.

### ✨ Ask AI (Desktop)

Ask AI about notes and code in the sidebar. Choose a connection in settings:

* **CLI**: Use Claude Code, Codex, Copilot, and other coding agents with their workspace tools. Install and update agents from settings.
* **API**: Bring your own key for OpenAI, Anthropic, Gemini, DeepSeek, Qwen, or another provider. Custom endpoints and model IDs are supported.
* **Local**: Connect Ollama, Atomic Chat, LM Studio, CC Switch, or another compatible server.

Attach notes or selections, pin context, and guide AI responses with a customizable `instructions.md` note in your chat folder. Revisit Markdown chat histories anytime.

### 🛡️ Control editing and file opening

* Single-clicking unsupported files selects them; opening them in your default app on double-click is optional and off by default.
* Disable auto-save to save manually with <kbd>Cmd</kbd> / <kbd>Ctrl</kbd> + <kbd>S</kbd>. A dot `●` marks unsaved changes, and closing an unsaved tab prompts you. **Quitting Obsidian still saves unsaved edits.**
* File management and code editing work on desktop, mobile, and tablets. Git, Ask AI, and adding external folders require desktop Obsidian.

---

## Shortcuts

| Shortcut | Action | Where |
| :--- | :--- | :--- |
| <kbd>Cmd</kbd> / <kbd>Ctrl</kbd> + <kbd>F</kbd> | Find text | Code editor |
| <kbd>Cmd</kbd> / <kbd>Ctrl</kbd> + <kbd>H</kbd> | Find and replace | Code editor |
| <kbd>Ctrl</kbd> + <kbd>G</kbd> | Go to line | Code editor |
| <kbd>Cmd</kbd> / <kbd>Ctrl</kbd> + <kbd>/</kbd> | Toggle line comment | Code editor |
| <kbd>Shift</kbd> + <kbd>Option</kbd> / <kbd>Alt</kbd> + <kbd>A</kbd> | Toggle block comment | Code editor |
| <kbd>Option</kbd> / <kbd>Alt</kbd> + <kbd>↑</kbd> / <kbd>↓</kbd> | Move line | Code editor |
| <kbd>Shift</kbd> + <kbd>Option</kbd> / <kbd>Alt</kbd> + <kbd>↑</kbd> / <kbd>↓</kbd> | Duplicate line | Code editor |
| <kbd>Cmd</kbd> / <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>K</kbd> | Delete line | Code editor |
| <kbd>Alt</kbd> + <kbd>Z</kbd> | Toggle line wrapping | Code editor |
| <kbd>Cmd</kbd> / <kbd>Ctrl</kbd> + <kbd>S</kbd> | Save file | Code editor |
| <kbd>Esc</kbd> | Close search or dismiss a popup | Relevant editor or dialog |

Assign custom shortcuts to **Vault Code: Ask AI** or **Vault Code: Toggle code / preview in code editor** in **Settings → Hotkeys**.

---

## Installation

### From Obsidian Community Plugins *(Recommended)*

1. Open **Settings → Community plugins** and turn off **Restricted mode**.
2. Click **Browse** and search for `Vault Code`.
3. Click **Install**, then **Enable**.

### Via BRAT

To test pre-release builds or update directly from GitHub:

1. Install and enable the [BRAT](https://community.obsidian.md/plugins/obsidian42-brat) plugin from Community Plugins.
2. In BRAT settings, click **Add Beta plugin** and enter `SPACESODA/obsidian-vault-code`.

### Manual installation

1. Download `main.js`, `manifest.json`, and `styles.css` from the latest [GitHub Release](https://github.com/SPACESODA/obsidian-vault-code/releases).
2. Create `.obsidian/plugins/vault-code/` inside your vault and copy those three files into it.
3. In Obsidian, open **Settings → Community plugins**, refresh the list, and enable **Vault Code**.

---

## Privacy and device access

Vault Code sends no analytics or telemetry. Network activity depends on what you use:

* **Ask AI**: CLI agents contact their configured services. API and local connections send prompts, chat history, and attached note or selection context to your chosen endpoint. A loopback endpoint runs on your device; its server may also route to cloud providers.
* **CLI installation & updates**: Contact the agent's installer or package registry.
* **Live preview**: HTML can run JavaScript and load remote resources. Remote CSS, fonts, images, or scripts may make network requests.
* **External links**: Settings links open in your default browser. Website shortcuts load the destination in Web Viewer or your browser.
* **Icon artwork**: When Vault Code starts, it downloads the Phosphor, Hugeicons Free, Kubai, and Octicons artwork in the background if a verified copy is missing: from its GitHub release, or from the same release on jsDelivr if GitHub can't be reached. The request identifies the release and artwork file, and the download is checked against a checksum built into the plugin. Once cached, the packs work offline. Built-in icons and emoji are available immediately.

On desktop, Git review runs the local Git executable. Ask AI uses local processes for CLI agent discovery, setup, and chat. Vault Code uses filesystem access to manage linked external folders and to locate and run those agents.

Vault-wide search, Recent files, unlinked media, and AI note search use the vault’s file list. Copy actions write the selected content to your clipboard.

---

## License

Brought to you by **[SPACESODA](https://github.com/SPACESODA)** under the [GNU AGPLv3 License](LICENSE).

### Icon credits

* Lucide icons are available through Obsidian’s built-in icon set. [Lucide license](https://lucide.dev/license)
* Phosphor Icons are distributed under the MIT License. [Phosphor license](https://github.com/phosphor-icons/core/blob/main/LICENSE)
* Hugeicons’ free icon set is distributed under the MIT License. [Hugeicons Free license](https://hugeicons.com/docs/faqs/license-questions#free-icons-mit-license)
* Kubai Icons are distributed under the MIT License. [Kubai icon license](https://github.com/kubai087/kubai-icons/blob/master/LICENSE-ICONS)
* GitHub’s Octicons are distributed under the MIT License. [Octicons license](https://github.com/primer/octicons/blob/main/LICENSE)

The full copyright and license notices are included in `main.js` and the downloaded artwork file.
