import { gunzipSync, strFromU8 } from "fflate";
import { HUGEICONS_DATA, ICON_PACK_CHUNK_SIZE, PHOSPHOR_FILL_DATA, PHOSPHOR_REGULAR_DATA } from "./icon-pack-data";

export type IconFamily = "lucide" | "phosphor" | "hugeicons" | "emoji";

type PackData = readonly [string, readonly string[]];

interface Pack {
	family: "phosphor" | "hugeicons";
	prefix: string;
	code: string;
	label: string;
	fill?: boolean;
	data: PackData;
	viewBox: number;
	shapeAttributes: string;
}

const packs: readonly Pack[] = [
	{ family: "phosphor", prefix: "phosphor-regular-", code: "Ph", label: "Phosphor Regular", data: PHOSPHOR_REGULAR_DATA, viewBox: 256, shapeAttributes: 'fill="currentColor"' },
	{ family: "phosphor", prefix: "phosphor-fill-", code: "PhFill", label: "Phosphor Fill", fill: true, data: PHOSPHOR_FILL_DATA, viewBox: 256, shapeAttributes: 'fill="currentColor"' },
	{ family: "hugeicons", prefix: "hugeicons-", code: "Hu", label: "Hugeicons", data: HUGEICONS_DATA, viewBox: 24, shapeAttributes: 'fill="none"' },
];

const MAX_CACHED_CHUNKS = 10;
const indexes = new Map<Pack, Map<string, number>>();
const shortcodes = new Map<Pack, Map<string, string>>();
const chunks = new Map<string, string[]>();

function packFor(id: string): Pack | undefined {
	return packs.find(pack => id.startsWith(pack.prefix));
}

function indexFor(pack: Pack): Map<string, number> {
	let index = indexes.get(pack);
	if (!index) {
		index = new Map(pack.data[0].split(" ").map((name, i) => [name, i]));
		indexes.set(pack, index);
	}
	return index;
}

function codeName(name: string): string {
	return name.replace(/(^|-)([a-z0-9])/g, (_, _boundary: string, letter: string) => letter.toUpperCase());
}

export function availablePackIcons(): string[] {
	return packs.flatMap(pack => Array.from(indexFor(pack).keys(), name => pack.prefix + name));
}

export function iconFamily(id: string): IconFamily {
	return id.startsWith("lucide-") ? "lucide" : packFor(id)?.family ?? "emoji";
}

export function iconFamilyLabel(id: string): string {
	return id.startsWith("lucide-") ? "Lucide" : packFor(id)?.label ?? "Emoji";
}

const iconFamilyTags = { lucide: "Li", phosphor: "Ph", hugeicons: "Hu" };

export function appendIconTags(element: HTMLElement, id: string, emojiLabel = "Emoji"): void {
	const family = iconFamily(id);
	const tags = element.createSpan({
		cls: "vault-code-icon-tags",
		attr: { role: "img", "aria-label": family === "emoji" ? emojiLabel : iconFamilyLabel(id) },
	});
	tags.createSpan({ cls: "vault-code-icon-tag", text: family === "emoji" ? emojiLabel : iconFamilyTags[family] });
	if (packFor(id)?.fill) tags.createSpan({ cls: "vault-code-icon-tag", text: "Fill" });
}

export function iconName(id: string): string | undefined {
	const pack = packFor(id);
	const name = id.startsWith("lucide-") ? id.slice(7) : pack && id.slice(pack.prefix.length);
	return name?.replace(/-/g, " ");
}

export function packShortcode(id: string): string | undefined {
	const pack = packFor(id);
	return pack ? pack.code + codeName(id.slice(pack.prefix.length)) : undefined;
}

export function resolvePackIcon(value: string): string | undefined {
	const known = packFor(value);
	if (known && indexFor(known).has(value.slice(known.prefix.length))) return value;
	for (const pack of packs) {
		if (!value.startsWith(pack.code)) continue;
		let lookup = shortcodes.get(pack);
		if (!lookup) {
			lookup = new Map(Array.from(indexFor(pack).keys(), name => [pack.code + codeName(name), pack.prefix + name]));
			shortcodes.set(pack, lookup);
		}
		const match = lookup.get(value);
		if (match) return match;
	}
	return undefined;
}

export function packIconSvg(id: string): string | undefined {
	const pack = packFor(id);
	if (!pack) return;
	const index = indexFor(pack).get(id.slice(pack.prefix.length));
	if (index === undefined) return;
	const block = Math.floor(index / ICON_PACK_CHUNK_SIZE);
	const key = pack.prefix + block;
	let chunk = chunks.get(key);
	if (chunk) chunks.delete(key);
	else {
		const encoded = pack.data[1][block];
		if (!encoded) return;
		const bytes = Uint8Array.from(atob(encoded), byte => byte.charCodeAt(0));
		chunk = JSON.parse(strFromU8(gunzipSync(bytes))) as string[];
		if (chunks.size >= MAX_CACHED_CHUNKS) {
			const [oldest] = chunks.keys();
			if (oldest !== undefined) chunks.delete(oldest);
		}
	}
	chunks.set(key, chunk);
	const shapes = chunk[index % ICON_PACK_CHUNK_SIZE];
	return shapes && '<svg xmlns="http://www.w3.org/2000/svg" class="svg-icon" viewBox="0 0 ' + pack.viewBox + ' ' + pack.viewBox
		+ '" aria-hidden="true" data-vault-code-icon-family="' + pack.family + '" ' + pack.shapeAttributes + '>' + shapes + '</svg>';
}
