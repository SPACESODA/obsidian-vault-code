import { ButtonComponent, Component, FileView, MarkdownRenderChild, MarkdownView, Modal, Notice, Platform, Scope, Setting, SuggestModal, TFile, editorInfoField, getIconIds, normalizePath, parseLinktext, requestUrl, setIcon, type App, type Menu, type Plugin, type TAbstractFile, type WorkspaceLeaf } from "obsidian";
import type { EditorView } from "@codemirror/view";
import { createCustomMenu } from "./custom-menu";
import { VIEW_TYPE_DOTFILE } from "./editor-extensions";
import { t } from "./i18n";
import { iconizeEnabled, onIconizeLoaded, observeIconizeExplorer, pathIcon, prependPathIcon, renderIconShortcodes } from "./iconize";
import { kanbanMarkerPath } from "./kanban-file";
import { KANBAN_VIEW, KanbanView } from "./kanban-view";
import { DEFAULT_ICON_PREFERENCES, ICON_SHORTCODE_DELIMITER, hasIconAssignment, iconCatalog, importIconizeData, moveIconPaths, nativeEmojiLabel, nativeEmojiSuggestions, noteIconShortcodes, rankIconSuggestions, rememberIcon, sameIconAssignments, type VaultIcon, type VaultIconSettings } from "./vault-icons-data";
import { refreshVaultIcons, vaultIconsEditor } from "./vault-icons-editor";
import type { VaultIconStore } from "./vault-icon-store";
import { VaultIconSuggest } from "./vault-icon-suggest";
import { appendIconTags, availablePackIcons, iconFamily, iconFamilyLabel, iconName, scopeKubaiMasks, type IconFamily, type IconPackArtwork } from "./icon-packs";
import { ICON_ARTWORK_FILENAME } from "./icon-pack-data";
import { IconArtworkCache } from "./icon-artwork-cache";

/** Long enough for the 2 MB artwork on a slow connection, short enough to move on to the next source. */
const ARTWORK_DOWNLOAD_TIMEOUT = 90_000;

/** requestUrl can't be cancelled, so a request that hangs is abandoned after the timeout and the next source is tried. */
async function downloadArtwork(url: string): Promise<ArrayBuffer | undefined> {
	let timer: number | undefined;
	const timeout = new Promise<undefined>(resolve => { timer = window.setTimeout(() => resolve(undefined), ARTWORK_DOWNLOAD_TIMEOUT); });
	try {
		const response = await Promise.race([requestUrl({ url, throw: false }), timeout]);
		return response?.status === 200 ? response.arrayBuffer : undefined;
	} finally {
		window.clearTimeout(timer);
	}
}

const nativeEmoji = new Map([
	["📁", "folder"], ["📝", "memo"], ["⭐", "star"], ["📌", "pushpin"],
	["✅", "check mark"], ["🔖", "bookmark"], ["💡", "light bulb"], ["📚", "books"],
	["🗂️", "card dividers"], ["🗓️", "calendar"], ["🔍", "magnifying glass"], ["🚀", "rocket"],
	["🎯", "target"], ["❤️", "red heart"], ["🔥", "fire"], ["😀", "grinning face"],
	["🎨", "artist palette"], ["💻", "laptop"], ["🛠️", "hammer and wrench"], ["⚠️", "warning"],
	["🍎", "red apple"], ["🍏", "green apple"],
]);
const featuredIcons = [
	"lucide-folder", "lucide-file-text", "phosphor-regular-star", "hugeicons-star",
	"lucide-pin", "lucide-circle-check", "phosphor-fill-bookmark", "hugeicons-bookmark-01",
	"lucide-star", "lucide-bookmark", "lucide-lightbulb", "lucide-book-open", "lucide-calendar",
	"lucide-search", "lucide-heart", "lucide-tag", "phosphor-fill-star", "phosphor-regular-bookmark",
];
const IMPORT_PAGE_SIZE = 30;
const PACK_ICON_CACHE_SIZE = 180;

interface PickerIcon {
	id: string;
	family: IconFamily;
	name?: string;
	setName?: string;
}

class IconPicker extends SuggestModal<string> {
	private color = "";
	private navigatingGrid = false;
	private family: IconFamily | "all" = "all";
	private familyMenu?: Menu;
	private browse: PickerIcon[] = [];
	constructor(app: App, private svgIcons: ReadonlyMap<string, PickerIcon>, recent: string[], private resolve: (name: string) => string | undefined,
		private shortcode: (name: string) => string | undefined,
		private draw: (element: HTMLElement, icon: VaultIcon) => void, private choose: (icon: VaultIcon) => void,
		current?: VaultIcon, private changeColor?: (color: string) => void) {
		super(app);
		this.limit = this.modalEl.doc.body.hasClass("is-phone") ? 48 : 60;
		this.modalEl.addClass("vault-code-icon-picker");
		this.setPlaceholder(t("iconsSearch"));
		this.updateCatalog(svgIcons, recent);
		this.scope = new Scope(this.scope);
		this.addFamilyFilter();
		this.color = current?.color ?? "";
		if (current) this.addColorSetting();
		this.inputEl.addEventListener("input", () => { this.navigatingGrid = false; });
		this.inputEl.addEventListener("pointerdown", () => { this.navigatingGrid = false; });
		const chooser = (this as unknown as { chooser?: { setSelectedItem?: (index: number, event: KeyboardEvent) => void } }).chooser;
		if (chooser?.setSelectedItem) {
			for (const key of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]) {
				this.scope.register([], key, event => this.navigateGrid(event, (index, keyEvent) => chooser.setSelectedItem?.(index, keyEvent)));
			}
		}
	}

	updateCatalog(icons: ReadonlyMap<string, PickerIcon>, recent: string[]): void {
		this.svgIcons = icons;
		const recentChoices = recent.filter(id => icons.has(id) || iconFamily(id) === "emoji");
		const ordered = new Set([...recentChoices, ...featuredIcons.filter(id => icons.has(id)), ...nativeEmoji.keys(), ...icons.keys()]);
		this.browse = Array.from(ordered, id => icons.get(id) ?? { id, family: "emoji" });
		if (this.modalEl.isConnected) this.inputEl.dispatchEvent(new Event("input", { bubbles: true }));
	}

	private addFamilyFilter(): void {
		const families = { all: t("iconsAllSets"), lucide: "Lucide", phosphor: "Phosphor", hugeicons: "Hugeicons", kubai: "Kubai", octicons: "Octicons", emoji: t("iconsEmoji") };
		const button = this.modalEl.createEl("button", {
			cls: "vault-code-icon-picker-filter",
			attr: { type: "button", "aria-haspopup": "menu", "aria-expanded": "false" },
		});
		const label = button.createSpan();
		const glyph = button.createSpan({ cls: "vault-code-icon-picker-filter-glyph", attr: { "aria-hidden": "true" } });
		setIcon(glyph, "list-filter");
		const chevron = button.createSpan({ cls: "vault-code-icon-picker-filter-chevron", attr: { "aria-hidden": "true" } });
		setIcon(chevron, "chevron-down");
		const updateLabel = () => {
			label.setText(families[this.family]);
			button.toggleClass("is-filtered", this.family !== "all");
			button.setAttribute("aria-label", `${t("iconsSet")}: ${families[this.family]}`);
		};
		updateLabel();
		this.inputEl.after(button);
		// The filter and the search field share SuggestModal's Enter shortcut.
		this.scope.register([], "Enter", event => {
			if (event.isComposing) return;
			if (event.target === this.inputEl) {
				this.resultContainerEl.querySelector<HTMLElement>(".vault-code-icon-picker-tile.is-selected")?.click();
			} else if (event.target === button) {
				if (!event.repeat) button.click();
			} else return;
			return false;
		});
		button.onclick = () => {
			if (this.familyMenu) {
				this.familyMenu.hide();
				return;
			}
			const menu = createCustomMenu();
			const available = new Set(Array.from(this.svgIcons.values(), icon => icon.family));
			for (const family of Object.keys(families) as (keyof typeof families)[]) {
				if (family !== "all" && family !== "emoji" && !available.has(family)) continue;
				menu.addItem(item => item.setTitle(families[family]).setChecked(this.family === family).onClick(() => {
					this.family = family;
					updateLabel();
					this.inputEl.dispatchEvent(new Event("input", { bubbles: true }));
					if (!Platform.isMobile) this.inputEl.focus();
				}));
			}
			menu.onHide(() => {
				this.familyMenu = undefined;
				button.setAttribute("aria-expanded", "false");
			});
			this.familyMenu = menu;
			button.setAttribute("aria-expanded", "true");
			const rect = button.getBoundingClientRect();
			menu.showAtPosition({ x: rect.right, y: rect.bottom + 4, left: true }, button.doc);
		};
	}

	onClose(): void {
		this.familyMenu?.hide();
		super.onClose();
	}

	private navigateGrid(event: KeyboardEvent, select: (index: number, event: KeyboardEvent) => void): false | void {
		if (event.target !== this.inputEl || event.isComposing) return;
		const { key } = event;
		const horizontal = key === "ArrowLeft" || key === "ArrowRight";
		if (!horizontal && key !== "ArrowUp" && key !== "ArrowDown") return;
		const rtl = this.resultContainerEl.win.getComputedStyle(this.resultContainerEl).direction === "rtl";
		const forward = (key === "ArrowRight") !== rtl;
		if (horizontal && !this.navigatingGrid && this.inputEl.value) {
			const atEdge = this.inputEl.selectionStart === (forward ? this.inputEl.value.length : 0);
			if (!atEdge || this.inputEl.selectionStart !== this.inputEl.selectionEnd) return;
		}
		const tiles = Array.from(this.resultContainerEl.querySelectorAll<HTMLElement>(".vault-code-icon-picker-tile"));
		const first = tiles[0];
		if (!first) return;
		const firstRowEnd = tiles.findIndex(tile => tile.offsetTop !== first.offsetTop);
		const columns = firstRowEnd > 0 ? firstRowEnd : tiles.length;
		const selected = Math.max(0, tiles.findIndex(tile => tile.hasClass("is-selected")));
		const rowStart = selected - selected % columns;
		const rowEnd = Math.min(rowStart + columns, tiles.length) - 1;
		let next = selected;
		if (horizontal) next = Math.min(rowEnd, Math.max(rowStart, selected + (forward ? 1 : -1)));
		else if (key === "ArrowUp" && rowStart > 0) next = selected - columns;
		else if (key === "ArrowDown" && rowEnd < tiles.length - 1) next = Math.min(tiles.length - 1, selected + columns);
		this.navigatingGrid = true;
		// Selecting through Obsidian keeps Enter and its scroll position in sync.
		if (next !== selected) select(next, event);
		return false;
	}

	private addColorSetting(): void {
		const footer = this.modalEl.createDiv({ cls: "vault-code-icon-picker-color" });
		footer.createSpan({ text: t("iconsColor") });
		const swatch = footer.createDiv({ cls: "vault-code-icon-color-swatch" });
		const picker = swatch.createEl("input", { attr: { type: "color", "aria-label": t("iconsColor") } });
		if (this.color) {
			const rgb = this.color.length <= 5 ? this.color.slice(1, 4).replace(/./g, "$&$&") : this.color.slice(1, 7);
			picker.value = "#" + rgb;
		}
		const automatic = new ButtonComponent(footer).setButtonText(t("iconsAutomatic"));
		const refresh = () => {
			automatic.buttonEl.setAttribute("aria-pressed", String(!this.color));
			swatch.toggleClass("is-automatic", !this.color);
			this.modalEl.setCssProps({ "--vault-code-picker-icon-color": this.color || "inherit" });
		};
		picker.oninput = () => { this.color = picker.value; refresh(); };
		picker.onchange = () => {
			this.color = picker.value;
			refresh();
			this.changeColor?.(this.color);
		};
		automatic.onClick(() => {
			this.color = "";
			picker.value = "#000000";
			refresh();
			this.changeColor?.(this.color);
		});
		refresh();
	}

	getSuggestions(query: string): string[] {
		const value = query.trim().toLowerCase();
		const included = (family: IconFamily) => this.family === "all" || family === this.family;
		if (!value) {
			const results: string[] = [];
			for (const icon of this.browse) {
				if (!included(icon.family)) continue;
				results.push(icon.id);
				if (results.length === this.limit) return results;
			}
			if (this.family !== "emoji") return results;
			return [...new Set([...results, ...nativeEmojiSuggestions().slice(0, this.limit).map(choice => choice.icon)])].slice(0, this.limit);
		}
		const exact = this.resolve(query.trim());
		if (exact) {
			const family = iconFamily(exact);
			if (included(family) && (this.svgIcons.has(exact) || family === "emoji")) return [exact];
		}
		const words = value.split(/\s+/);
		const prefix: string[] = [];
		const matches: string[] = [];
		for (const { id, family, name, setName } of this.browse) {
			if (!name || !included(family)) continue;
			if (name.startsWith(value)) {
				prefix.push(id);
				if (prefix.length === this.limit) return prefix;
			} else if (matches.length < this.limit && (words.length === 1
				? name.includes(value) || setName?.includes(value)
				: words.every(word => name.includes(word) || setName?.includes(word)))) {
				matches.push(id);
			}
		}
		const emoji = this.family === "all" || this.family === "emoji"
			? rankIconSuggestions(nativeEmojiSuggestions(), value, this.limit).map(choice => choice.icon) : [];
		return [...prefix, ...emoji, ...matches].slice(0, this.limit);
	}

	renderSuggestion(name: string, element: HTMLElement): void {
		element.addClass("vault-code-icon-picker-tile");
		const label = this.svgIcons.get(name)?.name ?? nativeEmoji.get(name) ?? nativeEmojiLabel(name);
		const icon = element.createSpan({ cls: "vault-code-note-icon" });
		if (label) icon.setAttribute("aria-hidden", "true");
		this.draw(icon, { name });
		if (label) element.createSpan({ cls: "vault-code-icon-picker-label", text: label });
		const code = this.shortcode(name);
		const tooltip = code && ICON_SHORTCODE_DELIMITER + code + ICON_SHORTCODE_DELIMITER;
		appendIconTags(element, name, t("iconsEmoji"), tooltip);
	}

	onChooseSuggestion(name: string): void {
		this.choose(this.color && this.svgIcons.has(name) ? { name, color: this.color } : { name });
	}
}

export class VaultIcons extends Component {
	private readonly ids = getIconIds().filter(id => id.startsWith("lucide-"));
	private readonly nativeIds = new Set(this.ids);
	private readonly catalog = iconCatalog(this.ids);
	private pickerCatalog?: readonly string[];
	private pickerIcons?: ReadonlyMap<string, PickerIcon>;
	private readonly packGlyphs = new Map<string, Element>();
	private readonly listeners = new Set<(paths?: ReadonlySet<string>, refreshExcerpts?: boolean, artworkReady?: boolean) => void>();
	private readonly rendered = new Map<HTMLElement, string>();
	private readonly observers = new Map<HTMLElement, MutationObserver>();
	private readonly tabSlots = new Set<HTMLElement>();
	private readonly chromeIcons = new Map<HTMLElement, { element: HTMLElement; key: string; remove: () => void }>();
	private readonly editors = new Set<EditorView>();
	private queued = false;
	private stopped = false;
	private saving = Promise.resolve();
	private legacy = false;
	private importOpening = false;
	private importModal?: Modal;
	private picker?: IconPicker;
	private noteSuggestions?: VaultIconSuggest;
	private artwork?: IconPackArtwork;
	private artworkCache?: IconArtworkCache;

	constructor(private plugin: Plugin, private settings: VaultIconSettings, private store: VaultIconStore, private save: () => Promise<void>) { super(); }

	private get app(): App { return this.plugin.app; }

	onload(): void {
		this.stopped = false;
		this.legacy = iconizeEnabled(this.app);
		this.plugin.registerMarkdownPostProcessor((root, ctx) => {
			if (!ctx.sourcePath || root.closest(".vault-code-kanban, .vault-code-ai-chat-view")) return;
			if (this.active()) this.render(root, ctx.sourcePath);
			const child = new MarkdownRenderChild(root);
			child.register(() => { this.rendered.delete(root); this.clearRendered(root); });
			ctx.addChild(child);
			this.rendered.set(root, ctx.sourcePath);
		});
		this.plugin.registerEditorExtension(vaultIconsEditor({
			active: () => this.active(),
			legacyDelimiters: () => this.settings.legacyDelimiters,
			resolve: name => {
				const id = this.catalog.resolve(name);
				return id && this.canDraw(id) ? id : undefined;
			},
			links: path => this.app.metadataCache.getCache(path)?.links ?? [],
			linkIcon: (link, source) => this.linkIcon(link, source),
			draw: (element, icon) => this.draw(element, icon),
			renderTableCell: (cell, path) => this.render(cell, path),
			clearTableCell: cell => this.clearRendered(cell),
			opened: view => this.editors.add(view),
			closed: view => this.editors.delete(view),
		}));
		this.noteSuggestions = new VaultIconSuggest(this.app, () => this.pickerIds(), id => this.catalog.shortcode(id),
			(element, icon) => this.draw(element, { name: icon }),
			() => this.active(), icon => {
				this.settings.recent = rememberIcon(this.settings.recent, icon);
				void this.persist();
			});
		this.plugin.registerEditorSuggest(this.noteSuggestions);
		this.plugin.addCommand({
			id: "insert-vault-icon",
			name: t("iconsInsert"),
			editorCheckCallback: (checking, editor, context) => {
				if (!this.active()) return false;
				const file = context.file;
				if (!checking) this.pick(icon => {
					if (context.file !== file) return;
					const name = this.catalog.shortcode(icon.name);
					editor.replaceSelection(name ? ICON_SHORTCODE_DELIMITER + name + ICON_SHORTCODE_DELIMITER : icon.name);
					void this.persist();
				});
				return true;
			},
		});
		this.registerEvent(this.app.workspace.on("file-menu", (menu, file) => {
			if (!this.addChangeIconMenuItem(menu, file)) return;
			if (this.assignment(file.path)) {
				menu.addItem(item => item.setTitle(t("iconsRemove")).setIcon("circle-x").onClick(() => {
					this.moveAssignments(file.path, false, undefined, new Set([file.path]));
				}));
			}
		}));
		this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
			this.moveAssignments(oldPath, !(file instanceof TFile), file.path);
		}));
		this.registerEvent(this.app.vault.on("delete", file => {
			this.moveAssignments(file.path, !(file instanceof TFile));
		}));
		this.registerEvent(this.app.workspace.on("layout-change", () => this.scheduleChromeRefresh()));
		this.registerEvent(this.app.workspace.on("file-open", () => this.scheduleChromeRefresh()));
		this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.scheduleChromeRefresh()));
		this.registerEvent(this.app.metadataCache.on("changed", file => queueMicrotask(() => {
			if (!this.stopped) this.refreshEditors(file.path);
		})));
		const { id, dir, version } = this.plugin.manifest;
		const pluginFolder = dir ?? this.app.vault.configDir + "/plugins/" + id;
		const cache = new IconArtworkCache(this.app.vault.adapter, normalizePath(pluginFolder + "/" + ICON_ARTWORK_FILENAME),
			[
				// The release asset first, then the same file from the version's git tag on jsDelivr,
				// for networks that block GitHub downloads.
				() => downloadArtwork("https://github.com/SPACESODA/obsidian-vault-code/releases/download/" + encodeURIComponent(version) + "/" + ICON_ARTWORK_FILENAME),
				() => downloadArtwork("https://cdn.jsdelivr.net/gh/SPACESODA/obsidian-vault-code@" + encodeURIComponent(version) + "/assets/" + ICON_ARTWORK_FILENAME),
			],
			artwork => {
				this.artwork = artwork;
				this.pickerCatalog = undefined;
				this.pickerIcons = undefined;
				this.picker?.updateCatalog(this.pickerIconMap(), this.settings.recent);
				this.refreshContent(undefined, true);
				this.scheduleChromeRefresh();
			});
		this.artworkCache = cache;
		this.registerDomEvent(window, "online", () => cache.start());
		this.app.workspace.onLayoutReady(() => {
			this.scheduleChromeRefresh();
			cache.start();
		});
	}

	onunload(): void {
		this.stopped = true;
		this.artworkCache?.stop();
		this.artwork = undefined;
		this.picker?.close();
		this.importModal?.close();
		this.clearChrome();
		for (const observer of this.observers.values()) observer.disconnect();
		this.observers.clear();
		for (const root of this.rendered.keys()) this.clearRendered(root);
		this.rendered.clear();
		this.editors.clear();
		this.packGlyphs.clear();
	}

	private active(): boolean { return !this.stopped && !iconizeEnabled(this.app); }

	private assignment(path: string): VaultIcon | undefined {
		return hasIconAssignment(this.settings.assignments, path) ? this.settings.assignments[path] : undefined;
	}

	private canDraw(id: string): boolean {
		const family = iconFamily(id);
		return family === "lucide" || family === "emoji" || !!this.artwork;
	}

	private visibleAssignment(path: string): VaultIcon | undefined {
		const icon = this.assignment(path);
		return icon && this.canDraw(icon.name) ? icon : undefined;
	}

	pathIcon(path: string, folder: boolean): VaultIcon | undefined {
		return this.active() ? this.visibleAssignment(path) : pathIcon(this.app, path, folder);
	}

	prependKanbanIcon(parent: HTMLElement, icon: VaultIcon): boolean {
		if (!this.active()) return prependPathIcon(this.app, parent, icon);
		if (!this.catalog.resolve(icon.name) || !this.canDraw(icon.name)) return false;
		const slot = parent.createSpan({ cls: "vault-code-kanban-icon", attr: { "aria-hidden": "true" } });
		this.draw(slot, icon);
		parent.prepend(slot);
		return true;
	}

	watchKanban(changed: (paths?: ReadonlySet<string>, refreshExcerpts?: boolean, artworkReady?: boolean) => void): () => void {
		this.listeners.add(changed);
		const stopLoaded = onIconizeLoaded(this.app, () => changed());
		const stopExplorer = observeIconizeExplorer(this.app, paths => changed(paths, false));
		return () => {
			this.listeners.delete(changed);
			stopLoaded();
			stopExplorer();
		};
	}

	renderKanban(root: HTMLElement, path: string): void {
		if (this.active()) this.render(root, path);
		else renderIconShortcodes(this.app, root);
	}

	suggestKanbanIcons(input: HTMLTextAreaElement, scope: Scope) {
		return this.active() ? this.noteSuggestions?.attachDescription(input, scope) : undefined;
	}

	refreshKanbanLinks(root: HTMLElement, source: string, paths: ReadonlySet<string>): void {
		if (this.active()) this.renderLinks(root, source, paths);
	}

	addChangeIconMenuItem(menu: Menu, file: TAbstractFile): boolean {
		if (!this.active() || file.path === "/") return false;
		menu.addItem(item => item.setTitle(t("iconsChange")).setIcon("shapes").onClick(() => this.openAssignmentPicker(file)));
		return true;
	}

	private openAssignmentPicker(file: TAbstractFile): void {
		if (!this.active()) return;
		const original = this.assignment(file.path);
		const changeColor = original && iconFamily(original.name) !== "emoji" ? (color: string) => {
			if (!this.active()) return;
			const path = file.path;
			void this.updateAssignments(current => {
				const icon = current[path];
				if (this.app.vault.getAbstractFileByPath(path) !== file || icon?.name !== original.name || (icon.color ?? "") === color) return;
				return { ...current, [path]: color ? { name: icon.name, color } : { name: icon.name } };
			}, new Set([path]));
		} : undefined;
		this.pick(icon => {
			const path = file.path;
			void this.updateAssignments(current => {
				if (this.app.vault.getAbstractFileByPath(path) !== file) return;
				return { ...current, [path]: icon };
			}, new Set([path]), true);
		}, original ?? { name: "" }, changeColor);
	}

	private pick(choose: (icon: VaultIcon) => void, current?: VaultIcon, changeColor?: (color: string) => void): void {
		if (!this.active()) return;
		this.picker?.close();
		const picker = new IconPicker(this.app, this.pickerIconMap(), this.settings.recent.filter(name => !!this.catalog.resolve(name)),
			name => this.catalog.resolve(name), name => this.catalog.shortcode(name), (element, icon) => this.draw(element, icon), icon => {
				if (!this.active()) return;
				this.settings.recent = rememberIcon(this.settings.recent, icon.name);
				choose(icon);
			}, current, changeColor);
		const onClose = picker.onClose.bind(picker);
		picker.onClose = () => {
			if (this.picker === picker) this.picker = undefined;
			onClose();
		};
		this.picker = picker;
		picker.open();
	}

	private pickerIds(): readonly string[] {
		return this.pickerCatalog ??= this.artwork ? [...this.ids, ...availablePackIcons()] : this.ids;
	}

	private pickerIconMap(): ReadonlyMap<string, PickerIcon> {
		return this.pickerIcons ??= new Map(this.pickerIds().map(id => [id, {
			id,
			family: iconFamily(id),
			name: iconName(id),
			setName: iconFamilyLabel(id).toLowerCase(),
		}]));
	}

	private moveAssignments(path: string, includeDescendants: boolean, destination?: string, refreshPaths?: ReadonlySet<string>): void {
		void this.updateAssignments(current => {
			if (!hasIconAssignment(current, path) && (!includeDescendants || !Object.keys(current).some(key => key.startsWith(path + "/")))) return;
			const next = { ...current };
			const moved = moveIconPaths(next, path, destination, includeDescendants);
			return { ...next, ...moved };
		}, refreshPaths);
	}

	private async updateAssignments(update: (current: Readonly<VaultIconSettings["assignments"]>) => VaultIconSettings["assignments"] | undefined,
		paths?: ReadonlySet<string>, saveRecent = false): Promise<void> {
		try {
			await this.queueSave(async () => {
				if (this.stopped) return;
				const next = update(this.settings.assignments);
				if (!next) return;
				const saved = await this.saveAssignments(next);
				if (this.stopped) return;
				if (!saved) { new Notice(t("iconsStoreReloaded")); return; }
				this.refreshContent(paths);
				this.scheduleChromeRefresh();
				if (saveRecent) await this.save().catch(() => { new Notice(t("iconsSaveFailed")); });
			});
		} catch {
			new Notice(t("iconsStoreSaveFailed"));
		}
	}

	private async saveAssignments(next: VaultIconSettings["assignments"]): Promise<boolean> {
		try {
			await this.store.save(next);
		} catch (error) {
			const current = await this.store.reloadIfChanged().catch(() => undefined);
			if (!current) throw error;
			this.settings.assignments = current;
			if (!this.stopped) {
				this.refreshContent();
				this.scheduleChromeRefresh();
			}
			return false;
		}
		this.settings.assignments = next;
		return true;
	}

	private persist(): Promise<void> {
		return this.queueSave(async () => {
			if (!this.stopped) await this.save();
		}).catch(() => { new Notice(t("iconsSaveFailed")); });
	}

	private queueSave<T>(save: () => Promise<T>): Promise<T> {
		const done = this.saving.then(save);
		this.saving = done.then(() => {}, () => {});
		return done;
	}

	async resetPreferences(): Promise<void> {
		await this.queueSave(async () => {
			const refreshTitle = this.settings.titlePosition !== DEFAULT_ICON_PREFERENCES.titlePosition;
			Object.assign(this.settings, DEFAULT_ICON_PREFERENCES);
			if (refreshTitle) this.scheduleChromeRefresh();
			await this.save();
		});
	}

	private draw(element: HTMLElement, icon: VaultIcon): void {
		if (this.nativeIds.has(icon.name)) setIcon(element, icon.name);
		else {
			let graphics = this.packGlyphs.get(icon.name);
			if (!graphics) {
				const svg = this.artwork?.svg(icon.name);
				if (svg) {
					const parsed = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
					if (parsed.localName === "svg") graphics = parsed;
				}
			}
			if (graphics) {
				this.packGlyphs.delete(icon.name);
				this.packGlyphs.set(icon.name, graphics);
				if (this.packGlyphs.size > PACK_ICON_CACHE_SIZE) {
					const oldest = this.packGlyphs.keys().next();
					if (!oldest.done) this.packGlyphs.delete(oldest.value);
				}
				const glyph = element.doc.importNode(graphics, true);
				if (graphics.getAttribute("data-vault-code-icon-family") === "kubai") scopeKubaiMasks(glyph);
				element.appendChild(glyph);
			} else if (iconFamily(icon.name) === "emoji" && this.catalog.resolve(icon.name)) {
				element.createSpan({ cls: "vault-code-icon-emoji", text: icon.name });
			} else setIcon(element, "file-question");
		}
		if (icon.color) element.setCssProps({ color: icon.color });
	}

	private linkIcon(link: string, source: string): VaultIcon | undefined {
		const file = this.linkFile(link, source);
		return file ? this.visibleAssignment(file.path) : undefined;
	}

	private linkFile(link: string, source: string): TFile | undefined {
		const path = parseLinktext(link).path;
		const file = path ? this.app.metadataCache.getFirstLinkpathDest(path, source) : this.app.vault.getAbstractFileByPath(source);
		return file instanceof TFile ? file : undefined;
	}

	private renderLinks(root: HTMLElement, source: string, paths?: ReadonlySet<string>): void {
		for (const anchor of root.querySelectorAll<HTMLElement>("a.internal-link[data-href], a.vault-code-kanban-link[data-href]")) {
			const file = this.linkFile(anchor.dataset.href ?? "", source);
			if (paths && (!file || !paths.has(file.path))) continue;
			const existing = anchor.querySelector(":scope > [data-vault-code-link-icon]");
			if (existing && !paths) continue;
			const icon = file && this.visibleAssignment(file.path);
			existing?.remove();
			if (!icon) continue;
			const span = anchor.createSpan({ cls: "vault-code-note-icon vault-code-link-icon", attr: { "aria-hidden": "true", "data-vault-code-link-icon": "" } });
			this.draw(span, icon);
			anchor.prepend(span);
		}
	}

	private render(root: HTMLElement, source: string): void {
		this.renderLinks(root, source);
		const walker = root.doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
			acceptNode: node => node.parentElement?.closest("code, pre, a, .vault-code-note-icon, .math, mjx-container, textarea, script, style")
				? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
		});
		const texts: Text[] = [];
		for (let node = walker.nextNode(); node; node = walker.nextNode()) texts.push(node as Text);
		for (const text of texts) {
			for (const match of noteIconShortcodes(text.data, this.settings.legacyDelimiters).reverse()) {
				const name = this.catalog.resolve(match.name);
				if (!name || !this.canDraw(name)) continue;
				const rest = text.splitText(match.index);
				const literal = rest.data.slice(0, match.length);
				rest.data = rest.data.slice(match.length);
				const span = createSpan();
				span.className = "vault-code-note-icon";
				span.dataset.vaultCodeShortcode = literal;
				span.setAttribute("role", "img");
				span.setAttribute("aria-label", literal);
				this.draw(span, { name });
				text.after(span);
			}
		}
	}

	private clearRendered(root: HTMLElement): void {
		const parents = new Set<HTMLElement>();
		for (const span of root.querySelectorAll<HTMLElement>("[data-vault-code-shortcode]")) {
			if (span.parentElement) parents.add(span.parentElement);
			span.replaceWith(root.doc.createTextNode(span.dataset.vaultCodeShortcode ?? ""));
		}
		for (const parent of parents) parent.normalize();
		root.querySelectorAll("[data-vault-code-link-icon]").forEach(icon => icon.remove());
	}

	private refreshEditors(path?: string): void {
		for (const editor of this.editors) {
			if (!path || editor.state.field(editorInfoField, false)?.file?.path === path) {
				editor.dispatch({ effects: refreshVaultIcons.of(null) });
			}
		}
	}

	private refreshContent(paths?: ReadonlySet<string>, artworkReady = false): void {
		for (const listener of this.listeners) listener(paths, true, artworkReady);
		const active = this.active();
		for (const [root, path] of this.rendered) {
			if (artworkReady && active) this.render(root, path);
			else if (paths && active) this.renderLinks(root, path, paths);
			else if (!paths) {
				this.clearRendered(root);
				if (active) this.render(root, path);
			}
		}
		this.refreshEditors();
	}

	scheduleChromeRefresh(): void {
		if (this.queued || this.stopped) return;
		this.queued = true;
		queueMicrotask(() => {
			this.queued = false;
			if (!this.stopped) this.refreshChrome();
		});
	}

	private tabFile(leaf: WorkspaceLeaf): TFile | undefined {
		const { view } = leaf;
		if (view instanceof FileView) return view.file ?? undefined;
		if (view instanceof KanbanView) return view.boardFile;
		// Obsidian added deferred background tabs in 1.7.2. Their saved state is available before the view loads.
		if (!(leaf as { isDeferred?: boolean }).isDeferred) return;
		const { type, state } = leaf.getViewState();
		if (!state) return;
		const path = type === KANBAN_VIEW
			? kanbanMarkerPath(typeof state.path === "string" ? state.path : "", state.markerPath)
			: state.file;
		if (typeof path !== "string") return;
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) return;
		const extension = file.extension.toLowerCase();
		if (type === KANBAN_VIEW) return extension === "kanban" ? file : undefined;
		if (type === "markdown" || type === VIEW_TYPE_DOTFILE) return file;
		// Other file viewers register their extension. Sidebars like Backlinks can also save a file reference.
		const registry = (this.app as App & { viewRegistry?: { getTypeByExtension?: (ext: string) => string | undefined } }).viewRegistry;
		return registry?.getTypeByExtension?.(extension) === type ? file : undefined;
	}

	private refreshChrome(): void {
		const legacy = iconizeEnabled(this.app);
		if (legacy !== this.legacy) {
			this.legacy = legacy;
			if (legacy) this.picker?.close();
			this.refreshContent();
		}
		const containers = new Set<HTMLElement>();
		const slots = new Set<HTMLElement>();
		const decorated = new Set<HTMLElement>();
		if (this.active()) {
			if (Object.keys(this.settings.assignments).length) {
				for (const leaf of this.app.workspace.getLeavesOfType("file-explorer")) {
					const root = leaf.view.containerEl;
					containers.add(root);
					for (const row of root.querySelectorAll<HTMLElement>(".nav-file-title[data-path], .nav-folder-title[data-path]")) {
						const icon = this.visibleAssignment(row.dataset.path ?? "");
						const label = row.querySelector<HTMLElement>(".nav-file-title-content, .nav-folder-title-content");
						if (icon && label) {
							decorated.add(label);
							this.placeChromeIcon(label, icon, "vault-code-explorer-icon");
						}
					}
				}
			}
			this.app.workspace.iterateAllLeaves(leaf => {
				const view = leaf.view;
				const file = this.tabFile(leaf);
				if (!file) return;
				const isBoard = view.getViewType() === KANBAN_VIEW;
				const icon = this.visibleAssignment(file.path);
				const header = (leaf as typeof leaf & { tabHeaderEl?: HTMLElement }).tabHeaderEl;
				const slot = header?.querySelector<HTMLElement>(".workspace-tab-header-inner-icon");
				if (slot) {
					slots.add(slot);
					slot.toggleClass("vault-code-file-tab-no-icon", !icon && !isBoard);
					slot.toggleClass("vault-code-file-tab-custom-icon", !!icon);
					if (icon) {
						decorated.add(slot);
						this.placeChromeIcon(slot, icon, "vault-code-tab-icon", { inside: true });
					}
				}
				if (!icon) return;
				if (view instanceof KanbanView) {
					const title = view.contentEl.querySelector<HTMLElement>(".vault-code-kanban-title");
					if (title) {
						decorated.add(title);
						this.placeChromeIcon(title, icon, "vault-code-note-icon vault-code-kanban-board-icon", {
							onClick: () => { if (view.boardFile) this.openAssignmentPicker(view.boardFile); },
						});
					}
					return;
				}
				if (!(view instanceof MarkdownView) || this.settings.titlePosition === "off") return;
				containers.add(view.contentEl);
				const position = this.settings.titlePosition === "above" ? "is-above" : "is-beside";
				for (const title of view.contentEl.querySelectorAll<HTMLElement>(".inline-title")) {
					decorated.add(title);
					this.placeChromeIcon(title, icon, "vault-code-title-icon " + position, {
						followTitleDirection: true,
						onClick: () => { if (view.file) this.openAssignmentPicker(view.file); },
					});
				}
			});
		}
		for (const slot of this.tabSlots) {
			if (!slots.has(slot)) slot.removeClass("vault-code-file-tab-no-icon", "vault-code-file-tab-custom-icon");
		}
		this.tabSlots.clear();
		for (const slot of slots) this.tabSlots.add(slot);
		for (const [anchor, entry] of this.chromeIcons) {
			if (decorated.has(anchor)) continue;
			entry.remove();
			this.chromeIcons.delete(anchor);
		}
		for (const [container, observer] of this.observers) {
			if (containers.has(container)) continue;
			observer.disconnect();
			this.observers.delete(container);
		}
		for (const container of containers) {
			if (this.observers.has(container)) continue;
			const win = container.win as Window & { MutationObserver: typeof MutationObserver };
			const selector = ".nav-file-title, .nav-folder-title, .inline-title";
			const observer = new win.MutationObserver(records => {
				if (records.some(record => record.type === "attributes" || [...record.addedNodes, ...record.removedNodes].some(node =>
					node.instanceOf(Element) && (node.matches(selector) || !!node.querySelector(selector))))) this.scheduleChromeRefresh();
			});
			observer.observe(container, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-path"] });
			this.observers.set(container, observer);
		}
	}

	private placeChromeIcon(anchor: HTMLElement, icon: VaultIcon, classes: string, options?: { inside?: boolean; followTitleDirection?: boolean; onClick?: () => void }): void {
		const key = JSON.stringify([icon.name, icon.color, classes]);
		const previous = this.chromeIcons.get(anchor);
		if (previous?.key === key && previous.element.isConnected) return;
		previous?.remove();
		// Obsidian uses plaintext bidi for titles. Share the browser's resolved direction with the adjacent icon.
		const addedDirection = options?.followTitleDirection && !anchor.hasAttribute("dir");
		if (addedDirection) anchor.dir = "auto";
		const element = createSpan({ cls: classes });
		if (options?.onClick) {
			const button = element.createEl("button", {
				cls: "vault-code-title-icon-button",
				attr: { type: "button", "aria-label": t("iconsChange") },
			});
			button.onclick = options.onClick;
			this.draw(button, icon);
		} else {
			element.setAttribute("aria-hidden", "true");
			this.draw(element, icon);
		}
		if (options?.inside) anchor.appendChild(element);
		else anchor.before(element);
		let titleObserver: MutationObserver | undefined;
		if (options?.followTitleDirection) {
			const syncTitle = () => {
				element.dir = anchor.matches(":dir(rtl)") ? "rtl" : "ltr";
				element.toggleClass("is-title-hidden", anchor.hidden || anchor.style.display === "none");
			};
			const win = anchor.win as Window & { MutationObserver: typeof MutationObserver };
			titleObserver = new win.MutationObserver(syncTitle);
			titleObserver.observe(anchor, {
				attributes: true, attributeFilter: ["dir", "style", "hidden"],
				characterData: true, childList: true, subtree: true,
			});
			syncTitle();
		}
		this.chromeIcons.set(anchor, { key, element, remove: () => {
			titleObserver?.disconnect();
			element.remove();
			if (addedDirection && anchor.dir === "auto") anchor.removeAttribute("dir");
		} });
	}

	private clearChrome(): void {
		for (const slot of this.tabSlots) slot.removeClass("vault-code-file-tab-no-icon", "vault-code-file-tab-custom-icon");
		this.tabSlots.clear();
		for (const entry of this.chromeIcons.values()) entry.remove();
		this.chromeIcons.clear();
	}

	displaySettings(parent: HTMLElement): void {
		new Setting(parent).setName(t("iconsTitlePosition")).addDropdown(dropdown => dropdown
			.addOption("off", t("iconsOff"))
			.addOption("above", t("iconsAbove"))
			.addOption("beside", t("iconsBeside"))
			.setValue(this.settings.titlePosition)
			.onChange(async value => {
				if (value !== "off" && value !== "above" && value !== "beside") return;
				this.settings.titlePosition = value;
				this.scheduleChromeRefresh();
				await this.persist();
			}));
		const importPosition = parent.doc.createComment("");
		parent.appendChild(importPosition);
		void this.hasIconizeData().then(exists => {
			if (!exists || !importPosition.isConnected || this.stopped) return;
			const setting = new Setting(parent).setName(t("iconsImport")).setDesc(t("iconsImportDesc"))
				.addButton(button => button.setButtonText(t("iconsPreview")).onClick(() => this.previewImport()));
			importPosition.replaceWith(setting.settingEl);
		});
	}

	private get iconizeDataPath(): string {
		return this.app.vault.configDir + "/plugins/obsidian-icon-folder/data.json";
	}

	private async hasIconizeData(): Promise<boolean> {
		try { return await this.app.vault.adapter.exists(this.iconizeDataPath); }
		catch { return false; }
	}

	private importRows(parent: HTMLElement, entries: readonly [string, VaultIcon?, string?][]): void {
		const pageCount = Math.ceil(entries.length / IMPORT_PAGE_SIZE);
		const section = pageCount > 1 ? parent.createDiv() : parent;
		const pager = pageCount > 1 ? section.createDiv({ cls: "vault-code-icon-import-pager" }) : undefined;
		const status = pager?.createSpan({ attr: { "aria-live": "polite" } });
		const previous = pager && new ButtonComponent(pager).setButtonText(t("iconsImportPrevious"));
		const next = pager && new ButtonComponent(pager).setButtonText(t("iconsImportNext"));
		const list = section.createEl("ul", { cls: "vault-code-icon-import-list", attr: { role: "list" } });
		let page = 0;
		const render = () => {
			const start = page * IMPORT_PAGE_SIZE;
			list.empty();
			for (const [path, icon, reason] of entries.slice(start, start + IMPORT_PAGE_SIZE)) {
				const row = list.createEl("li");
				const preview = row.createSpan({ cls: "vault-code-icon-import-preview", attr: { "aria-hidden": "true" } });
				if (icon) this.draw(preview, icon);
				else setIcon(preview, "file-question");
				const separator = path.lastIndexOf("/");
				const label = row.createDiv({ cls: "vault-code-icon-import-label" });
				label.createDiv({ cls: "vault-code-icon-import-name", text: path.slice(separator + 1) });
				if (separator > 0) label.createDiv({ cls: "vault-code-icon-import-path", text: path.slice(0, separator) });
				if (reason) label.createDiv({ cls: "vault-code-icon-import-path", text: reason });
			}
			status?.setText(t("iconsImportPage", String(page + 1), String(pageCount)));
			previous?.setDisabled(page === 0);
			next?.setDisabled(page === pageCount - 1);
		};
		const returnToPageStart = () => {
			const scroll = section.closest<HTMLElement>(".vault-code-icon-import-body");
			if (!scroll) return;
			const offset = section.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
			if (offset < 0) scroll.scrollTop += offset;
		};
		previous?.onClick(() => {
			page--;
			render();
			returnToPageStart();
			if (!page) next?.buttonEl.focus({ preventScroll: true });
		});
		next?.onClick(() => {
			page++;
			render();
			returnToPageStart();
			if (page === pageCount - 1) previous?.buttonEl.focus({ preventScroll: true });
		});
		render();
	}

	private async previewImport(): Promise<void> {
		if (this.stopped || this.importOpening || this.importModal) return;
		this.importOpening = true;
		let source: string;
		let data: unknown;
		try {
			if (!await this.hasIconizeData()) { new Notice(t("iconsImportMissing")); return; }
			source = await this.app.vault.adapter.read(this.iconizeDataPath);
			data = JSON.parse(source);
		} catch { new Notice(t("iconsImportFailed")); return; }
		finally { this.importOpening = false; }
		if (this.stopped) return;
		const getFile = (path: string) => this.app.vault.getAbstractFileByPath(path);
		const readPlan = (input: unknown) => importIconizeData(input, name => this.catalog.resolve(name), path => !!getFile(path), path => !!this.assignment(path));
		const preview = readPlan(data);
		if (!preview) { new Notice(t("iconsImportFailed")); return; }
		const targets = preview.assignments.map(([path]) => getFile(path));
		const changedPaths = new Set(preview.assignments.map(([path]) => path));
		const modal = new Modal(this.app);
		this.importModal = modal;
		modal.onClose = () => { if (this.importModal === modal) this.importModal = undefined; };
		modal.setTitle(t("iconsImport"));
		modal.modalEl.addClass("vault-code-icon-import-modal");
		const body = modal.contentEl.createDiv({ cls: "vault-code-icon-import-body" });
		body.createEl("h3", { cls: "vault-code-icon-import-heading", text: t("iconsImportReady", String(preview.assignments.length)) });
		if (preview.assignments.length) this.importRows(body, preview.assignments);
		if (preview.skipped.length) {
			const skipped = body.createEl("details", { cls: "vault-code-icon-import-skipped" });
			const summary = skipped.createEl("summary");
			setIcon(summary.createSpan({ cls: "vault-code-icon-import-chevron", attr: { "aria-hidden": "true" } }), "chevron-right");
			summary.appendText(t("iconsImportSkipped", String(preview.skipped.length)));
			skipped.addEventListener("toggle", () => {
				if (!skipped.open || skipped.querySelector("ul")) return;
				const reasons = { existing: t("iconsImportExisting"), missing: t("iconsImportMissingPath"), unsupported: t("iconsImportUnsupported") };
				this.importRows(skipped, preview.skipped.map(([path, reason]) => [path, undefined, reasons[reason]]));
			});
		}
		const delimiter = preview.delimiter && !this.settings.legacyDelimiters.includes(preview.delimiter) ? preview.delimiter : undefined;
		let useDelimiter = false;
		let delimiterControl: import("obsidian").ToggleComponent | undefined;
		if (delimiter) {
			new Setting(body).setClass("vault-code-icon-import-delimiter").setName(t("iconsImportDelimiter", delimiter))
				.addToggle(toggle => {
					delimiterControl = toggle;
					toggle.onChange(value => {
						useDelimiter = value;
						importButton?.setDisabled(importing || (!preview.assignments.length && !useDelimiter));
					});
				});
		}
		const buttons = modal.contentEl.createDiv({ cls: "modal-button-container" });
		const cancel = new ButtonComponent(buttons).setButtonText(t("modalButtonCancel")).onClick(() => modal.close());
		const importButton = preview.assignments.length || delimiter
			? new ButtonComponent(buttons).setButtonText(t("iconsImportAction")).setCta().setDisabled(!preview.assignments.length)
			: undefined;
		let importing = false;
		importButton?.onClick(async () => {
			if (importing) return;
			importing = true;
			importButton.setDisabled(true);
			cancel.setDisabled(true);
			delimiterControl?.setDisabled(true);
			const selectedDelimiter = useDelimiter ? delimiter : undefined;
			try {
				const saved = await this.queueSave(async () => {
					if (!await this.hasIconizeData()) return false;
					const currentSource = await this.app.vault.adapter.read(this.iconizeDataPath);
					if (currentSource !== source) {
						let current: ReturnType<typeof readPlan>;
						try { current = readPlan(JSON.parse(currentSource)); }
						catch { return false; }
						if (!current || !sameIconAssignments(preview.assignments, current.assignments) ||
							(selectedDelimiter && current.delimiter !== selectedDelimiter)) return false;
					}
					if (
						this.stopped ||
						preview.assignments.some(([path], index) => !targets[index] || getFile(path) !== targets[index] || this.assignment(path))) return false;
					return this.saveIconizeImport(preview.assignments, selectedDelimiter);
				});
				const stillOpen = this.importModal === modal;
				modal.close();
				if (!saved) {
					new Notice(t("iconsImportChanged"));
					if (stillOpen && !this.stopped && await this.hasIconizeData()) await this.previewImport();
					return;
				}
				this.refreshContent(selectedDelimiter && saved.delimiterSaved ? undefined : changedPaths);
				this.scheduleChromeRefresh();
				new Notice(t("iconsImportComplete") + (this.active() ? "" : " " + t("iconsDisableIconize")));
				if (!saved.delimiterSaved) new Notice(t("iconsSaveFailed"));
			} catch {
				new Notice(t(preview.assignments.length ? "iconsStoreSaveFailed" : "iconsSaveFailed"));
			} finally {
				importing = false;
				importButton.setDisabled(!preview.assignments.length && !useDelimiter);
				cancel.setDisabled(false);
				delimiterControl?.setDisabled(false);
			}
		});
		modal.open();
	}

	private async saveIconizeImport(assignments: Array<[string, VaultIcon]>, delimiter?: string): Promise<false | { delimiterSaved: boolean }> {
		if (assignments.length) {
			const next = { ...this.settings.assignments, ...Object.fromEntries(assignments) };
			if (!await this.saveAssignments(next)) return false;
		}
		const previousDelimiters = this.settings.legacyDelimiters;
		if (!delimiter || previousDelimiters.includes(delimiter)) return { delimiterSaved: true };
		this.settings.legacyDelimiters = [...previousDelimiters, delimiter];
		try {
			await this.save();
			return { delimiterSaved: true };
		} catch (error) {
			this.settings.legacyDelimiters = previousDelimiters;
			if (!assignments.length) throw error;
			return { delimiterSaved: false };
		}
	}
}
