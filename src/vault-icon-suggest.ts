import { syntaxTree } from "@codemirror/language";
import type { EditorView } from "@codemirror/view";
import { EditorSuggest, type App, type Editor, type EditorPosition, type EditorSuggestContext, type EditorSuggestTriggerInfo, type Scope, type TFile } from "obsidian";
import { ICON_SHORTCODE_DELIMITER, descriptionIconQuery, iconSuggestionQuery, nativeEmojiSuggestions, rankIconSuggestions, type IconSuggestion } from "./vault-icons-data";
import { iconSyntaxBlocked } from "./vault-icons-editor";
import { appendIconTags, iconName } from "./icon-packs";
import { t } from "./i18n";
import { nameWithoutTooltip } from "./dom-label";

function insertion(choice: IconSuggestion): string {
	return choice.shortcode ? ICON_SHORTCODE_DELIMITER + choice.shortcode + ICON_SHORTCODE_DELIMITER : choice.icon;
}

export class VaultIconSuggest extends EditorSuggest<IconSuggestion> {
	private currentIds?: readonly string[];
	private choices: IconSuggestion[] = [];

	constructor(app: App, private ids: () => readonly string[], private shortcode: (id: string) => string | undefined,
		private draw: (element: HTMLElement, icon: string) => void,
		private active: () => boolean, private remember: (icon: string) => void) {
		super(app);
		this.limit = 12;
	}

	onTrigger(cursor: EditorPosition, editor: Editor, file: TFile | null): EditorSuggestTriggerInfo | null {
		if (!this.active() || file?.extension.toLowerCase() !== "md") return null;
		const trigger = iconSuggestionQuery(editor.getLine(cursor.line), cursor.ch);
		if (!trigger || editor.somethingSelected() || editor.listSelections().length !== 1) return null;
		const start = { line: cursor.line, ch: trigger.start };
		const end = { line: cursor.line, ch: trigger.end };
		const view = (editor as Editor & { cm?: EditorView }).cm;
		if (view?.compositionStarted || (view && iconSyntaxBlocked(syntaxTree(view.state), editor.posToOffset(start), editor.posToOffset(cursor)))) return null;
		return { start, end, query: trigger.query };
	}

	getSuggestions(context: EditorSuggestContext): IconSuggestion[] {
		return this.search(context.query);
	}

	private search(query: string): IconSuggestion[] {
		const ids = this.ids();
		if (ids !== this.currentIds) {
			const icons: IconSuggestion[] = [];
			for (const icon of ids) {
				const shortcode = this.shortcode(icon);
				if (!shortcode) continue;
				const searchCode = shortcode.toLowerCase();
				const label = iconName(icon) ?? shortcode;
				icons.push({ icon, label, shortcode, searchCode, searchName: label.replace(/ /g, "") });
			}
			this.currentIds = ids;
			this.choices = [...icons, ...nativeEmojiSuggestions()];
		}
		return rankIconSuggestions(this.choices, query, this.limit);
	}

	renderSuggestion(choice: IconSuggestion, element: HTMLElement): void {
		element.addClass("vault-code-icon-suggestion");
		const glyph = element.createSpan({ cls: "vault-code-note-icon", attr: { "aria-hidden": "true" } });
		if (choice.shortcode) this.draw(glyph, choice.icon);
		else glyph.setText(choice.icon);
		element.createSpan({ text: choice.label });
		if (choice.shortcode) appendIconTags(element, choice.icon);
	}

	selectSuggestion(choice: IconSuggestion): void {
		const context = this.context;
		if (!context) return;
		const { editor, file } = context;
		const cursor = editor.getCursor();
		const current = this.onTrigger(cursor, editor, file);
		this.close();
		if (!current || current.start.line !== context.start.line || current.start.ch !== context.start.ch ||
			current.end.ch !== context.end.ch || current.query !== context.query) return;
		const text = insertion(choice);
		editor.transaction({
			changes: [{ from: current.start, to: current.end, text }],
			selection: { from: { line: current.start.line, ch: current.start.ch + text.length } },
		}, "input.complete");
		this.remember(choice.icon);
	}

	attachDescription(input: HTMLTextAreaElement, scope: Scope): { dismiss: () => boolean; dispose: () => void } {
		const doc = input.doc;
		const win = input.win;
		const viewport = win.visualViewport;
		const events = new AbortController();
		const list = createDiv({
			cls: "suggestion-container vault-code-description-icon-suggestions",
			attr: { id: "vault-code-icon-options-" + crypto.randomUUID(), role: "listbox" },
		});
		const label = nameWithoutTooltip(list, list, t("iconsSearch"));

		let current: ReturnType<typeof descriptionIconQuery>;
		let choices: IconSuggestion[] = [];
		let selected = 0;
		const query = () => this.active() && !input.readOnly && input.selectionStart === input.selectionEnd
			? descriptionIconQuery(input.value, input.selectionStart) : undefined;
		const close = () => {
			const open = list.isConnected;
			list.remove();
			input.removeAttribute("aria-activedescendant");
			input.removeAttribute("aria-controls");
			current = undefined;
			return open;
		};
		const position = () => {
			if (!list.isConnected) return;
			const rect = input.getBoundingClientRect();
			const left = viewport?.offsetLeft ?? 0;
			const top = viewport?.offsetTop ?? 0;
			const width = viewport?.width ?? win.innerWidth;
			const bottom = top + (viewport?.height ?? win.innerHeight);
			if (rect.bottom <= top || rect.top >= bottom || rect.right <= left || rect.left >= left + width) {
				close();
				return;
			}
			const below = Math.max(0, bottom - rect.bottom - 8);
			const above = Math.max(0, rect.top - top - 8);
			const openAbove = below < Math.min(list.scrollHeight, 224) && above > below;
			const menuWidth = Math.min(width - 8, Math.max(180, rect.width));
			list.style.width = menuWidth + "px";
			list.style.left = Math.max(left + 4, Math.min(rect.left, left + width - menuWidth - 4)) + "px";
			list.style.maxHeight = Math.min(openAbove ? above : below, 224) + "px";
			list.style.top = (openAbove ? rect.top - list.offsetHeight - 4 : rect.bottom + 4) + "px";
		};
		const highlight = (index: number) => {
			list.children[selected]?.classList.remove("is-selected");
			list.children[selected]?.setAttribute("aria-selected", "false");
			selected = index;
			const item = list.children[index] as HTMLElement | undefined;
			if (!item) return;
			item.classList.add("is-selected");
			item.setAttribute("aria-selected", "true");
			input.setAttribute("aria-activedescendant", item.id);
			const start = item.offsetTop;
			const end = start + item.offsetHeight;
			if (start < list.scrollTop) list.scrollTop = start;
			else if (end > list.scrollTop + list.clientHeight) list.scrollTop = end - list.clientHeight;
		};
		const choose = (choice: IconSuggestion) => {
			const match = query();
			const shown = current;
			close();
			if (!match || !shown || match.start !== shown.start || match.end !== shown.end || match.query !== shown.query) return;
			input.setRangeText(insertion(choice), match.start, match.end, "end");
			input.dispatchEvent(new Event("input", { bubbles: true }));
			this.remember(choice.icon);
		};
		const update = (event: Event) => {
			const match = !("isComposing" in event && event.isComposing) && doc.activeElement === input && query();
			if (!match) { close(); return; }
			if (current?.start === match.start && current.end === match.end && current.query === match.query) return;
			choices = this.search(match.query);
			if (!choices.length) { close(); return; }
			current = match;
			list.replaceChildren();
			for (const [index, choice] of choices.entries()) {
				const option = list.createDiv({ cls: "suggestion-item", attr: { id: list.id + "-" + index, role: "option", "aria-selected": "false" } });
				this.renderSuggestion(choice, option);
				option.onclick = () => choose(choice);
			}
			list.appendChild(label);
			if (!list.isConnected) doc.body.appendChild(list);
			input.setAttribute("aria-controls", list.id);
			position();
			if (list.isConnected) highlight(0);
		};
		list.onmousedown = event => event.preventDefault();
		const options = { signal: events.signal };
		input.setAttribute("aria-autocomplete", "list");
		input.addEventListener("input", update, options);
		input.addEventListener("click", update, options);
		input.addEventListener("keyup", event => {
			if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) update(event);
		}, options);
		input.addEventListener("blur", close, options);
		doc.addEventListener("scroll", position, { ...options, capture: true, passive: true });
		win.addEventListener("resize", position, options);
		viewport?.addEventListener("resize", position, options);
		viewport?.addEventListener("scroll", position, options);
		for (const key of ["ArrowUp", "ArrowDown", "Enter"] as const) {
			scope.register([], key, event => {
				if (event.target !== input || event.isComposing || !list.isConnected) return;
				if (key === "Enter") {
					const choice = choices[selected];
					if (choice) choose(choice);
				} else highlight((selected + (key === "ArrowDown" ? 1 : choices.length - 1)) % choices.length);
				return false;
			});
		}
		return { dismiss: close, dispose: () => { close(); events.abort(); } };
	}
}
