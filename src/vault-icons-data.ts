import { iconShortcodes } from "./iconize";
import { NATIVE_EMOJI } from "./native-emoji";
import { packShortcode, resolvePackIcon } from "./icon-packs";

export interface VaultIcon { name: string; color?: string }
export type TitleIconPosition = "off" | "above" | "beside";
export interface VaultIconSettings {
	assignments: Record<string, VaultIcon>;
	recent: string[];
	legacyDelimiters: string[];
	titlePosition: TitleIconPosition;
}

export const ICON_SHORTCODE_DELIMITER = ":";

export const DEFAULT_ICON_PREFERENCES: Pick<VaultIconSettings, "titlePosition"> = {
	titlePosition: "above",
};

const RECENT_LIMIT = 12;
const canonical = (value: string) => value.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]/g, "");
const emoji = /^(?:\p{Regional_Indicator}{2}|[#*0-9]\uFE0F?\u20E3|\u{1f3f4}[\u{e0020}-\u{e007e}]+\u{e007f}|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})*(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})*)*)$/u;
const color = /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i;

function isLegacyDelimiter(value: unknown): value is string {
	return typeof value === "string" && value !== ICON_SHORTCODE_DELIMITER && /^[\p{P}\p{S}]{1,8}$/u.test(value);
}

export function rememberIcon(recent: string[], name: string): string[] {
	return [name, ...recent.filter(icon => icon !== name)].slice(0, RECENT_LIMIT);
}

export function iconCatalog(ids: string[]) {
	const icons = new Set(ids);
	const legacy = new Map(ids.filter(id => id.startsWith("lucide-")).map(id => [canonical(id.slice(7)), id]));
	return {
		resolve(name: string): string | undefined {
			if (icons.has(name) || (name.length <= 64 && emoji.test(name))) return name;
			if (name.startsWith("Li")) return legacy.get(canonical(name.slice(2)));
			return resolvePackIcon(name);
		},
		shortcode(name: string): string | undefined {
			if (!name.startsWith("lucide-")) return packShortcode(name);
			return "Li" + name.slice(7).split("-").map(part => part.charAt(0).toUpperCase() + part.slice(1)).join("");
		},
	};
}

export function iconSuggestionQuery(line: string, cursor: number): { start: number; end: number; query: string } | undefined {
	const delimiter = ICON_SHORTCODE_DELIMITER;
	const windowStart = Math.max(0, cursor - delimiter.length - 64);
	const before = line.slice(windowStart, cursor);
	const match = before.lastIndexOf(delimiter);
	if (match < 0) return;
	const start = windowStart + match;
	const query = before.slice(match + delimiter.length);
	if (!/^[a-z][a-z0-9_-]*$/i.test(query)) return;
	if (start > 0 && /[\p{L}\p{N}_:/]/u.test(line.charAt(start - 1))) return;
	let escapes = 0;
	for (let offset = start - 1; offset >= 0 && line[offset] === "\\"; offset--) escapes++;
	if (escapes % 2) return;
	if (line.startsWith(delimiter, cursor)) return { start, end: cursor + delimiter.length, query };
	const suffix = /^[a-z0-9_-]{1,64}/i.exec(line.slice(cursor, cursor + 64))?.[0] ?? "";
	const end = cursor + suffix.length;
	return { start, end: suffix && line.startsWith(delimiter, end) ? end + delimiter.length : cursor, query };
}

export function descriptionIconQuery(value: string, cursor: number): ReturnType<typeof iconSuggestionQuery> {
	const from = cursor === 0 ? 0 : value.lastIndexOf("\n", cursor - 1) + 1;
	const nextLine = value.indexOf("\n", cursor);
	const match = iconSuggestionQuery(value.slice(from, nextLine === -1 ? undefined : nextLine), cursor - from);
	return match && { start: from + match.start, end: from + match.end, query: match.query };
}

export interface IconSuggestion {
	icon: string;
	label: string;
	shortcode?: string;
	searchName: string;
	searchCode?: string;
	skinTone?: boolean;
}

let emojiSuggestions: IconSuggestion[] | undefined;
let emojiLabels: Map<string, string> | undefined;

export function nativeEmojiLabel(glyph: string): string | undefined {
	emojiLabels ??= new Map(NATIVE_EMOJI);
	return emojiLabels.get(glyph);
}

export function nativeEmojiSuggestions(): readonly IconSuggestion[] {
	emojiSuggestions ??= NATIVE_EMOJI.map(([icon, label]) => ({
		icon, label, searchName: canonical(label), skinTone: /\p{Emoji_Modifier}/u.test(icon),
	}));
	return emojiSuggestions;
}

export function rankIconSuggestions(choices: readonly IconSuggestion[], query: string, limit: number): IconSuggestion[] {
	const key = canonical(query);
	if (!key || limit < 1) return [];
	const exact: IconSuggestion[] = [];
	const prefix: IconSuggestion[] = [];
	const partial: IconSuggestion[] = [];
	const variants: IconSuggestion[] = [];
	for (const choice of choices) {
		if (choice.searchName === key || choice.searchCode === key) exact.push(choice);
		else if (choice.skinTone) {
			if (variants.length < limit && choice.searchName.includes(key)) variants.push(choice);
		} else if (choice.searchName.startsWith(key) || choice.searchCode?.startsWith(key)) {
			if (prefix.length < limit) prefix.push(choice);
		} else if (partial.length < limit && choice.searchName.includes(key)) {
			partial.push(choice);
		}
	}
	return [...exact, ...prefix, ...partial, ...variants].slice(0, limit);
}

function asRecord(input: unknown): Record<string, unknown> {
	return input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
}

export function iconChoice(input: unknown, resolve: (name: string) => string | undefined): VaultIcon | undefined {
	const item = asRecord(input);
	const rawName = typeof input === "string" ? input : item.name ?? item.iconName;
	if (typeof rawName !== "string") return;
	const name = resolve(rawName);
	if (!name) return;
	const rawColor = item.color ?? item.iconColor;
	return typeof rawColor === "string" && color.test(rawColor) ? { name, color: rawColor } : { name };
}

export function normalizeVaultIcons(input: unknown): VaultIconSettings {
	const raw = asRecord(input);
	const assignments: Array<[string, VaultIcon]> = [];
	for (const [path, value] of Object.entries(asRecord(raw.assignments))) {
		const icon = iconChoice(value, name => name);
		if (icon?.name) assignments.push([path, icon]);
	}
	const recent = (Array.isArray(raw.recent) ? raw.recent : []).filter((value): value is string => typeof value === "string");
	const legacyDelimiters = Array.isArray(raw.legacyDelimiters) ? raw.legacyDelimiters.filter(isLegacyDelimiter) : [];
	if (isLegacyDelimiter(raw.delimiter)) legacyDelimiters.push(raw.delimiter);
	return {
		assignments: Object.fromEntries(assignments),
		recent: [...new Set(recent)].slice(0, RECENT_LIMIT),
		legacyDelimiters: [...new Set(legacyDelimiters)],
		titlePosition: raw.titlePosition === "off" || raw.titlePosition === "beside" ? raw.titlePosition : DEFAULT_ICON_PREFERENCES.titlePosition,
	};
}

type IconizeSkipReason = "existing" | "missing" | "unsupported";

export function importIconizeData(input: unknown, resolve: (name: string) => string | undefined,
	exists: (path: string) => boolean, assigned: (path: string) => boolean) {
	if (!input || typeof input !== "object" || Array.isArray(input)) return null;
	const data = asRecord(input);
	const settings = asRecord(data.settings);
	const assignments: Array<[string, VaultIcon]> = [];
	const skipped: Array<[string, IconizeSkipReason]> = [];
	const seen = new Set<string>();
	for (const [savedPath, value] of Object.entries(data)) {
		const path = savedPath.normalize("NFC");
		if (path === "settings" || seen.has(path) || path.includes("\\") ||
			path.split("/").some(part => !part || part === "." || part === "..")) continue;
		const item = asRecord(value);
		const name = typeof value === "string" ? value : item.iconName;
		if (typeof name !== "string" || !name) continue;
		const icon = iconChoice({ name, color: item.iconColor }, resolve);
		// A bare string can also be unrelated plugin metadata. Iconize pack IDs have a prefix before the icon name.
		if (typeof value === "string" && !icon && !/^[A-Za-z]{1,8}[A-Z0-9]\w*$/u.test(name)) continue;
		seen.add(path);
		if (!exists(path)) skipped.push([path, "missing"]);
		else if (assigned(path)) skipped.push([path, "existing"]);
		else if (!icon) skipped.push([path, "unsupported"]);
		else assignments.push([path, icon]);
	}
	return { assignments, skipped, delimiter: isLegacyDelimiter(settings.iconIdentifier) ? settings.iconIdentifier : undefined };
}

export function sameIconAssignments(first: readonly [string, VaultIcon][], second: readonly [string, VaultIcon][]): boolean {
	if (first.length !== second.length) return false;
	const icons = new Map(second);
	return first.every(([path, icon]) => {
		const next = icons.get(path);
		return next?.name === icon.name && next.color?.toLowerCase() === icon.color?.toLowerCase();
	});
}

export function moveIconPaths(assignments: Record<string, VaultIcon>, oldPath: string, newPath?: string, includeDescendants = true): Record<string, VaultIcon> {
	const changed: Array<[string, VaultIcon]> = [];
	if (!includeDescendants) {
		const icon = hasIconAssignment(assignments, oldPath) ? assignments[oldPath] : undefined;
		delete assignments[oldPath];
		return icon && newPath ? { [newPath]: icon } : {};
	}
	for (const [path, icon] of Object.entries(assignments)) {
		if (path !== oldPath && !path.startsWith(oldPath + "/")) continue;
		delete assignments[path];
		if (newPath) changed.push([newPath + path.slice(oldPath.length), icon]);
	}
	return Object.fromEntries(changed);
}

export function hasIconAssignment(assignments: Record<string, VaultIcon>, path: string): boolean {
	return Object.prototype.hasOwnProperty.call(assignments, path);
}

export function noteIconShortcodes(text: string, legacyDelimiters: readonly string[] = []) {
	const matches = text.includes(ICON_SHORTCODE_DELIMITER) ? iconShortcodes(text, ICON_SHORTCODE_DELIMITER) : [];
	for (const delimiter of legacyDelimiters) {
		if (!text.includes(delimiter)) continue;
		for (const match of iconShortcodes(text, delimiter)) matches.push(match);
	}
	if (legacyDelimiters.length) matches.sort((a, b) => a.index - b.index || b.length - a.length);
	let end = 0;
	return matches.filter(match => {
		// A legacy token can contain a colon token, even if the outer token is escaped.
		if (match.index < end) return false;
		end = match.index + match.length;
		let escapes = 0;
		for (let offset = match.index - 1; offset >= 0 && text[offset] === "\\"; offset--) escapes++;
		return escapes % 2 === 0;
	});
}
