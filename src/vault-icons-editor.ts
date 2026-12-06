import { syntaxTree } from "@codemirror/language";
import { StateEffect, type Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type ViewUpdate } from "@codemirror/view";
import { editorInfoField, editorLivePreviewField } from "obsidian";
import { noteIconShortcodes, type VaultIcon } from "./vault-icons-data";

export const refreshVaultIcons = StateEffect.define<null>();
const TABLE_CELL = ".cm-table-widget .table-cell-wrapper";

export function iconSyntaxBlocked(tree: ReturnType<typeof syntaxTree>, from: number, to: number): boolean {
	for (const endpoint of [tree.resolveInner(from, 1), tree.resolveInner(to, -1)]) {
		for (let node: typeof endpoint | null = endpoint; node; node = node.parent) {
			if (/code|frontmatter|yaml|math|comment|url|link/i.test(node.name)) return true;
		}
	}
	return false;
}

interface EditorIcons {
	active(): boolean;
	legacyDelimiters(): readonly string[];
	resolve(name: string): string | undefined;
	links(path: string): readonly { link: string; original: string; position: { start: { offset: number }; end: { offset: number } } }[];
	linkIcon(link: string, source: string): VaultIcon | undefined;
	draw(parent: HTMLElement, icon: VaultIcon): void;
	renderTableCell(cell: HTMLElement, path: string): void;
	clearTableCell(cell: HTMLElement): void;
	opened(view: EditorView): void;
	closed(view: EditorView): void;
}

class IconWidget extends WidgetType {
	constructor(private icons: EditorIcons, private icon: VaultIcon, private source?: string) { super(); }

	eq(other: IconWidget): boolean {
		return this.icon.name === other.icon.name && this.icon.color === other.icon.color && this.source === other.source;
	}

	toDOM(): HTMLElement {
		const span = createSpan();
		span.className = this.source ? "vault-code-note-icon" : "vault-code-note-icon vault-code-link-icon";
		if (this.source) {
			span.setAttribute("role", "img");
			span.setAttribute("aria-label", this.source);
		}
		else span.setAttribute("aria-hidden", "true");
		this.icons.draw(span, this.icon);
		return span;
	}
}

export function vaultIconsEditor(icons: EditorIcons) {
	return ViewPlugin.fromClass(class {
		decorations = Decoration.none;
		private composing = false;
		private compositionTimer?: number;
		private tableObserver?: MutationObserver;

		constructor(private view: EditorView) {
			icons.opened(view);
			this.render(view);
		}

		destroy(): void {
			this.view.dom.win.clearTimeout(this.compositionTimer);
			this.stopObservingTables();
			icons.closed(this.view);
		}

		update(update: ViewUpdate): void {
			if (update.docChanged || update.selectionSet || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state) ||
				update.startState.field(editorLivePreviewField, false) !== update.state.field(editorLivePreviewField, false) ||
				update.transactions.some(transaction => transaction.effects.some(effect => effect.is(refreshVaultIcons)))) {
				this.render(update.view);
			}
		}

		composition(view: EditorView, active: boolean): void {
			this.composing = active;
			view.dom.win.clearTimeout(this.compositionTimer);
			if (active) view.dispatch({ effects: refreshVaultIcons.of(null) });
			else this.compositionTimer = view.dom.win.setTimeout(() => view.dispatch({ effects: refreshVaultIcons.of(null) }), 0);
		}

		private isPreviewCell(cell: HTMLElement): boolean {
			return cell.closest(".cm-editor") === this.view.dom && !cell.querySelector(".cm-editor");
		}

		private observeTables(): void {
			const { view } = this;
			if (this.tableObserver || view.dom.closest(".cm-table-widget")) return;
			const renderCells = (cells: Iterable<HTMLElement>) => {
				const path = view.state.field(editorInfoField, false)?.file?.path;
				if (!path || !icons.active()) return;
				for (const cell of cells) {
					if (this.isPreviewCell(cell)) icons.renderTableCell(cell, path);
				}
			};
			const win = view.dom.win as Window & { MutationObserver: typeof MutationObserver };
			const observer = new win.MutationObserver(records => {
				const cells = new Set<HTMLElement>();
				for (const { target, addedNodes } of records) {
					const element = target.instanceOf(Element) ? target : target.parentElement;
					if (element?.closest(".cm-editor") !== view.dom) continue;
					const cell = element.closest<HTMLElement>(TABLE_CELL);
					if (cell) cells.add(cell);
					else if (element.matches(".cm-table-widget :is(th, td)")) {
						for (const preview of element.querySelectorAll<HTMLElement>(TABLE_CELL)) cells.add(preview);
					} else {
						for (const node of addedNodes) {
							if (!node.instanceOf(HTMLElement)) continue;
							if (node.matches(TABLE_CELL)) cells.add(node);
							if (node.childElementCount) {
								for (const child of node.querySelectorAll<HTMLElement>(TABLE_CELL)) cells.add(child);
							}
						}
					}
				}
				renderCells(cells);
				observer.takeRecords(); // Ignore the updates made by our own icon renderer.
			});
			this.tableObserver = observer;
			renderCells(view.contentDOM.querySelectorAll<HTMLElement>(TABLE_CELL));
			observer.observe(view.contentDOM, { childList: true, characterData: true, subtree: true });
		}

		private stopObservingTables(): void {
			if (!this.tableObserver) return;
			this.tableObserver.disconnect();
			this.tableObserver = undefined;
			for (const cell of this.view.contentDOM.querySelectorAll<HTMLElement>(TABLE_CELL)) {
				if (this.isPreviewCell(cell)) icons.clearTableCell(cell);
			}
		}

		private render(view: EditorView): void {
			this.decorations = Decoration.none;
			const { state } = view;
			if (!icons.active() || !state.field(editorLivePreviewField, false)) {
				this.stopObservingTables();
				return;
			}
			this.observeTables();
			if (this.composing || view.compositionStarted) return;
			const tree = syntaxTree(state);
			const ranges: Range<Decoration>[] = [];
			const visited = new Set<number>();
			const legacyDelimiters = icons.legacyDelimiters();
			const selected = (from: number, to: number) => state.selection.ranges.some(range => range.from <= to && range.to >= from);
			for (const visible of view.visibleRanges) {
				for (let line = state.doc.lineAt(visible.from); ; line = state.doc.line(line.number + 1)) {
					if (!visited.has(line.number) && line.from < tree.length) {
						for (const match of noteIconShortcodes(line.text, legacyDelimiters)) {
							const from = line.from + match.index;
							const to = from + match.length;
							if (selected(from, to) || iconSyntaxBlocked(tree, from, to)) continue;
							const name = icons.resolve(match.name);
							if (name) {
								ranges.push(Decoration.replace({ widget: new IconWidget(icons, { name }, line.text.slice(match.index, match.index + match.length)) }).range(from, to));
							}
						}
					}
					visited.add(line.number);
					if (line.to >= visible.to || line.number === state.doc.lines) break;
				}
			}
			const path = state.field(editorInfoField, false)?.file?.path;
			if (path) {
				const links = icons.links(path);
				for (const visible of view.visibleRanges) {
					let left = 0;
					let right = links.length;
					while (left < right) {
						const middle = (left + right) >>> 1;
						if (links[middle]!.position.start.offset < visible.from) left = middle + 1;
						else right = middle;
					}
					for (let index = left; index < links.length; index++) {
						const link = links[index]!;
						const from = link.position.start.offset;
						const to = link.position.end.offset;
						if (from >= visible.to) break;
						if (to > state.doc.length || selected(from, to) || state.sliceDoc(from, to) !== link.original) continue;
						const icon = icons.linkIcon(link.link, path);
						if (icon) ranges.push(Decoration.widget({ widget: new IconWidget(icons, icon), side: -1 }).range(from));
					}
				}
			}
			this.decorations = Decoration.set(ranges, true);
		}
	}, {
		decorations: plugin => plugin.decorations,
		eventHandlers: {
			compositionstart(_event, view) { this.composition(view, true); },
			compositionend(_event, view) { this.composition(view, false); },
		},
	});
}
