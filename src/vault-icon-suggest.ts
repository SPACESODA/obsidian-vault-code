import { syntaxTree } from "@codemirror/language";
import type { EditorView } from "@codemirror/view";
import { EditorSuggest, type App, type Editor, type EditorPosition, type EditorSuggestContext, type EditorSuggestTriggerInfo, type TFile } from "obsidian";
import { ICON_SHORTCODE_DELIMITER, iconSuggestionQuery, nativeEmojiSuggestions, rankIconSuggestions, type IconSuggestion } from "./vault-icons-data";
import { iconSyntaxBlocked } from "./vault-icons-editor";
import { appendIconTags, iconName } from "./icon-packs";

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
		return rankIconSuggestions(this.choices, context.query, this.limit);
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
		const text = choice.shortcode ? ICON_SHORTCODE_DELIMITER + choice.shortcode + ICON_SHORTCODE_DELIMITER : choice.icon;
		editor.transaction({
			changes: [{ from: current.start, to: current.end, text }],
			selection: { from: { line: current.start.line, ch: current.start.ch + text.length } },
		}, "input.complete");
		this.remember(choice.icon);
	}
}
