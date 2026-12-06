export const WEBLOC_MAX_BYTES = 64 * 1024;

/** A binary .webloc needs only the root dictionary and its string keys and values. */
function binaryUrl(bytes: Uint8Array): string | undefined {
	const trailer = bytes.length - 32;
	const uint = (offset: number, width: number) => {
		if (width < 1 || width > 8 || offset < 0 || offset + width > bytes.length) throw new Error("Invalid plist integer");
		let value = 0;
		for (let index = offset; index < offset + width; index++) value = value * 256 + bytes[index]!;
		if (!Number.isSafeInteger(value)) throw new Error("Plist integer out of range");
		return value;
	};
	const offsetWidth = uint(trailer + 6, 1);
	const refWidth = uint(trailer + 7, 1);
	const objectCount = uint(trailer + 8, 8);
	const root = uint(trailer + 16, 8);
	const table = uint(trailer + 24, 8);
	if (!offsetWidth || !refWidth || table < 8 || root >= objectCount || objectCount > (trailer - table) / offsetWidth) return;

	const objectOffset = (reference: number) => {
		if (reference >= objectCount) throw new Error("Invalid plist reference");
		const offset = uint(table + reference * offsetWidth, offsetWidth);
		if (offset < 8 || offset >= table) throw new Error("Invalid plist offset");
		return offset;
	};
	const object = (reference: number) => {
		const offset = objectOffset(reference);
		const marker = uint(offset, 1);
		const type = marker & 0xf0;
		const length = marker & 0xf;
		if (length < 15) return { type, length, data: offset + 1 };
		const size = uint(offset + 1, 1);
		if (size < 0x10 || size > 0x13) throw new Error("Invalid plist length");
		const width = 2 ** (size & 0xf);
		return { type, length: uint(offset + 2, width), data: offset + 2 + width };
	};
	const string = (reference: number) => {
		const entry = object(reference);
		if (entry.type !== 0x50 && entry.type !== 0x60 && entry.type !== 0x70) return;
		const end = entry.data + entry.length * (entry.type === 0x60 ? 2 : 1);
		if (end > table) return;
		return new TextDecoder(entry.type === 0x60 ? "utf-16be" : "utf-8", { fatal: true }).decode(bytes.subarray(entry.data, end));
	};
	const dict = object(root);
	if (dict.type !== 0xd0 || dict.length > (table - dict.data) / (2 * refWidth)) return;
	for (let index = 0; index < dict.length; index++) {
		const key = uint(dict.data + index * refWidth, refWidth);
		if (string(key) === "URL") return string(uint(dict.data + (dict.length + index) * refWidth, refWidth));
	}
	return undefined;
}

function xmlUrl(bytes: Uint8Array): string | undefined {
	const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le"
		: bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
	const xml = new DOMParser().parseFromString(new TextDecoder(encoding, { fatal: true }).decode(bytes), "application/xml");
	if (xml.documentElement.localName !== "plist" || xml.querySelector("parsererror")) return;
	const dict = xml.documentElement.firstElementChild;
	if (dict?.localName !== "dict") return;
	for (let key = dict.firstElementChild; key; key = key.nextElementSibling?.nextElementSibling ?? null) {
		const value = key.nextElementSibling;
		if (key.localName === "key" && key.textContent === "URL" && value?.localName === "string") return value.textContent ?? undefined;
	}
	return undefined;
}

export function weblocUrl(data: ArrayBuffer): string | undefined {
	if (data.byteLength > WEBLOC_MAX_BYTES || !data.byteLength) return;
	try {
		const bytes = new Uint8Array(data);
		const binary = new TextDecoder().decode(bytes.subarray(0, 8)) === "bplist00";
		const target = binary ? binaryUrl(bytes) : xmlUrl(bytes);
		if (!target || !/^https?:\/\//i.test(target.trim())) return;
		const url = new URL(target.trim());
		if (url.protocol === "https:" || url.protocol === "http:") return url.href;
	} catch {
		// Invalid plist or URL.
	}
	return undefined;
}
