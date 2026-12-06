import { gunzipSync, strFromU8 } from "fflate";
import { HUGEICONS_DATA, ICON_ARTWORK_SHA256, ICON_ARTWORK_SIZE, ICON_PACK_CHUNK_SIZE, KUBAI_DATA, KUBAI_VARIANT_DATA, OCTICONS_DATA, PHOSPHOR_FILL_DATA, PHOSPHOR_REGULAR_DATA } from "./icon-pack-data";

export type IconFamily = "lucide" | "phosphor" | "hugeicons" | "kubai" | "octicons" | "emoji";

type PackData = readonly [string, readonly number[]];

interface Pack {
	family: Exclude<IconFamily, "lucide" | "emoji">;
	prefix: string;
	code: string;
	label: string;
	variant?: string;
	variantIndex?: number;
	data: PackData;
	viewBox: number;
	shapeAttributes: string;
}

const otherPacks: readonly Pack[] = [
	{ family: "phosphor", prefix: "phosphor-regular-", code: "Ph", label: "Phosphor Regular", data: PHOSPHOR_REGULAR_DATA, viewBox: 256, shapeAttributes: 'fill="currentColor"' },
	{ family: "phosphor", prefix: "phosphor-fill-", code: "PhFill", label: "Phosphor Fill", variant: "Fill", data: PHOSPHOR_FILL_DATA, viewBox: 256, shapeAttributes: 'fill="currentColor"' },
	{ family: "hugeicons", prefix: "hugeicons-", code: "Hu", label: "Hugeicons", data: HUGEICONS_DATA, viewBox: 24, shapeAttributes: 'fill="none"' },
	{ family: "octicons", prefix: "octicons-", code: "Oc", label: "Octicons", data: OCTICONS_DATA, viewBox: 16, shapeAttributes: 'fill="currentColor"' },
];
const kubaiOutline: Pack = { family: "kubai", prefix: "kubai-", code: "Ku", label: "Kubai Outline", data: KUBAI_DATA, viewBox: 24, shapeAttributes: 'fill="none"' };
const kubaiVariants: readonly Pack[] = [
	{ ...kubaiOutline, prefix: "kubai-duo-", code: "KuDuo", label: "Kubai Line Two-tone", variant: "Duo", variantIndex: 0, data: KUBAI_VARIANT_DATA },
	{ ...kubaiOutline, prefix: "kubai-solid-", code: "KuSolid", label: "Kubai Solid", variant: "Solid", variantIndex: 1, data: KUBAI_VARIANT_DATA },
	{ ...kubaiOutline, prefix: "kubai-tint-", code: "KuTint", label: "Kubai Solid Tint", variant: "Tint", variantIndex: 2, data: KUBAI_VARIANT_DATA },
];
const packs = [...otherPacks, ...kubaiVariants, kubaiOutline];
const kubaiBrowseOrder = [kubaiOutline, ...kubaiVariants];

const MAX_CACHED_CHUNKS = 10;
const indexes = new Map<PackData, Map<string, number>>();
const shortcodes = new Map<Pack, Map<string, string>>();

function packFor(id: string): Pack | undefined {
	return packs.find(pack => id.startsWith(pack.prefix));
}

function indexFor(pack: Pack): Map<string, number> {
	let index = indexes.get(pack.data);
	if (!index) {
		index = new Map(pack.data[0].split(" ").map((name, i) => [name, i]));
		indexes.set(pack.data, index);
	}
	return index;
}

function codeName(name: string): string {
	return name.replace(/(^|-)([a-z0-9])/g, (_, _boundary: string, letter: string) => letter.toUpperCase());
}

export function availablePackIcons(): string[] {
	return [
		...otherPacks.flatMap(pack => Array.from(indexFor(pack).keys(), name => pack.prefix + name)),
		...Array.from(indexFor(kubaiOutline).keys()).flatMap(name => kubaiBrowseOrder.map(pack => pack.prefix + name)),
	];
}

export function iconFamily(id: string): IconFamily {
	return id.startsWith("lucide-") ? "lucide" : packFor(id)?.family ?? "emoji";
}

export function iconFamilyLabel(id: string): string {
	return id.startsWith("lucide-") ? "Lucide" : packFor(id)?.label ?? "Emoji";
}

const iconFamilyTags = { lucide: "Li", phosphor: "Ph", hugeicons: "Hu", kubai: "Ku", octicons: "Oc" };

export function appendIconTags(element: HTMLElement, id: string, emojiLabel = "Emoji", tooltip?: string): void {
	const family = iconFamily(id);
	const tags = element.createSpan({
		cls: "vault-code-icon-tags",
		attr: { role: "img", "aria-label": tooltip ?? (family === "emoji" ? emojiLabel : iconFamilyLabel(id)) },
	});
	tags.createSpan({ cls: "vault-code-icon-tag", text: family === "emoji" ? emojiLabel : iconFamilyTags[family] });
	const variant = packFor(id)?.variant;
	if (variant) tags.createSpan({ cls: "vault-code-icon-tag", text: variant });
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

export class IconPackArtwork {
	private readonly chunks = new Map<number, string[]>();

	private constructor(private readonly bytes: Uint8Array) {}

	static async verify(bytes: ArrayBuffer): Promise<IconPackArtwork | undefined> {
		if (bytes.byteLength !== ICON_ARTWORK_SIZE) return;
		const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
		const hex = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
		return hex === ICON_ARTWORK_SHA256 ? new IconPackArtwork(new Uint8Array(bytes)) : undefined;
	}

	svg(id: string): string | undefined {
		const pack = packFor(id);
		if (!pack) return;
		const index = indexFor(pack).get(id.slice(pack.prefix.length));
		if (index === undefined) return;
		const block = Math.floor(index / ICON_PACK_CHUNK_SIZE);
		const start = pack.data[1][block];
		const end = pack.data[1][block + 1];
		if (start === undefined || end === undefined) return;
		let chunk = this.chunks.get(start);
		if (chunk) this.chunks.delete(start);
		else {
			chunk = JSON.parse(strFromU8(gunzipSync(this.bytes.subarray(start, end)))) as string[];
			if (this.chunks.size >= MAX_CACHED_CHUNKS) {
				const [oldest] = this.chunks.keys();
				if (oldest !== undefined) this.chunks.delete(oldest);
			}
		}
		this.chunks.set(start, chunk);
		const slot = index % ICON_PACK_CHUNK_SIZE;
		const shapes = chunk[pack.variantIndex === undefined ? slot : slot * kubaiVariants.length + pack.variantIndex];
		return shapes && '<svg xmlns="http://www.w3.org/2000/svg" class="svg-icon" viewBox="0 0 ' + pack.viewBox + ' ' + pack.viewBox
			+ '" aria-hidden="true" data-vault-code-icon-family="' + pack.family + '" ' + pack.shapeAttributes + '>' + shapes + '</svg>';
	}
}

export function scopeKubaiMasks(svg: Element): void {
	const masks = svg.querySelectorAll("mask[id]");
	if (!masks.length) return;
	// SVG mask URLs resolve document-wide, including across separate inline SVGs.
	const prefix = "vault-code-" + crypto.randomUUID() + "-";
	for (const mask of masks) mask.id = prefix + mask.id;
	for (const group of svg.querySelectorAll("g[mask]")) {
		const reference = group.getAttribute("mask") ?? "";
		group.setAttribute("mask", reference.replace(/^url\(#/, "url(#" + prefix));
	}
}
