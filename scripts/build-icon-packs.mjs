// Generate the icon index and static artwork from the unpacked npm releases.
// Usage: node scripts/build-icon-packs.mjs <phosphor dir> <hugeicons dir> <kubai-icons-static dir> <kubai-icons dir> <octicons dir>
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { load } from "cheerio";

const [phosphorDir, hugeiconsDir, kubaiDir, kubaiCoreDir, octiconsDir] = process.argv.slice(2).map(path => resolve(path));
assert.ok(phosphorDir && hugeiconsDir && kubaiDir && kubaiCoreDir && octiconsDir, "All five unpacked package directories are required");

const require = createRequire(import.meta.url);
const packVersions = [phosphorDir, hugeiconsDir, kubaiDir, kubaiCoreDir, octiconsDir].map(path => JSON.parse(readFileSync(resolve(path, "package.json"), "utf8")).version);
const chunkSize = 24;
const read = (dir, path) => readFileSync(resolve(dir, path), "utf8");
const toKebab = value => value.replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2").replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
const safePath = /^[\d,eE.\sMZLHVCSQTAmzlhvcsqta+-]+$/;
const safeValue = /^[A-Za-z0-9 .,+()-]+$/;
const hugeElements = new Set(["path", "circle", "rect", "ellipse"]);
const hugeAttributes = new Set([
	"d", "stroke", "strokeLinecap", "strokeLinejoin", "strokeWidth", "fill", "cx", "cy", "r", "x", "y",
	"width", "height", "rx", "ry", "opacity", "fillRule", "clipRule", "transform",
]);

function phosphor(style) {
	const directory = resolve(phosphorDir, "assets", style);
	const suffix = style === "fill" ? "-fill.svg" : ".svg";
	return readdirSync(directory).filter(file => file.endsWith(suffix)).map(file => {
		const $ = load(read(directory, file), { xml: true });
		const svg = $("svg");
		assert.equal(svg.attr("viewBox"), "0 0 256 256", file);
		const children = svg.children().toArray();
		assert.ok(children.length, file);
		const paths = children.map(element => {
			const path = element.attribs.d;
			assert.ok(element.name === "path" && Object.keys(element.attribs).length === 1 && safePath.test(path), file);
			return '<path d="' + path + '"/>';
		});
		return [file.slice(0, -suffix.length), paths.join("")];
	});
}

function hugeicons() {
	const directory = resolve(hugeiconsDir, "dist/cjs");
	return readdirSync(directory).filter(file => file.endsWith("Icon.js")).map(file => {
		const elements = require(resolve(directory, file));
		assert.ok(Array.isArray(elements) && elements.length, file);
		const content = elements.map(([tag, attributes]) => {
			assert.ok(hugeElements.has(tag), file);
			const pairs = Object.entries(attributes).filter(([name]) => name !== "key").map(([name, value]) => {
				assert.ok(hugeAttributes.has(name) && (name === "d" ? safePath : safeValue).test(value), file + ": " + name);
				if (name === "fill" || name === "stroke") assert.ok(value === "currentColor" || value === "none", file + ": " + name);
				return ' ' + toKebab(name) + '="' + value + '"';
			});
			return "<" + tag + pairs.join("") + "/>";
		});
		return [toKebab(file.slice(0, -"Icon.js".length)), content.join("")];
	});
}

function octicons() {
	const catalog = JSON.parse(read(octiconsDir, "build/data.json"));
	// The GitHub and Gist logos follow separate brand guidelines.
	const logos = new Set(["lockup-github", "logo-github", "mark-github", "logo-gist"]);
	return Object.entries(catalog).filter(([name, icon]) => !icon.aliasOf && !logos.has(name)).map(([name, icon]) => {
		const height = [16, 24, 12].find(size => Object.hasOwn(icon.heights, size));
		assert.ok(height, name + ": unsupported size");
		const { width, path } = icon.heights[height];
		assert.ok(Number.isInteger(width) && width > 0, name + ": invalid width");
		const $ = load(path, { xml: true });
		const children = $.root().children().toArray();
		assert.ok(children.length, name + ": missing paths");
		const shapes = children.map(element => {
			const { d } = element.attribs;
			assert.ok(element.name === "path" && !element.children.length && typeof d === "string" && safePath.test(d), name + ": invalid path");
			const rules = Object.entries(element.attribs).filter(([attribute]) => attribute !== "d").map(([attribute, value]) => {
				if (attribute === "fill" && value === "currentColor") return "";
				assert.ok((attribute === "fill-rule" || attribute === "clip-rule") && value === "evenodd", name + ": " + attribute);
				return ' ' + attribute + '="' + value + '"';
			}).join("");
			return '<path d="' + d + '"' + rules + '/>';
		}).join("");
		if (width === 16 && height === 16) return [name, shapes];

		// Center and scale the few nonstandard drawings without stretching them.
		const scale = 16 / Math.max(width, height);
		const x = (16 - width * scale) / 2;
		const y = (16 - height * scale) / 2;
		return [name, `<g transform="translate(${x.toFixed(6)} ${y.toFixed(6)}) scale(${scale.toFixed(6)})">${shapes}</g>`];
	});
}

const svgNumber = /^-?\d+(?:\.\d+)?$/;
const kubaiMaskId = /^l-(?:[mt]\d+|c\d+-\d+)$/;
const kubaiMaskRef = /^url\(#(l-(?:[mt]\d+|c\d+-\d+))\)$/;
// lineStill writes literal colors. Generate with a known accent and map its
// derived tones back to theme-aware colors without changing mask paints.
const kubaiAccent = "#123456";
const kubaiColors = {
	[kubaiAccent]: "currentColor",
	"#9BAAB8": "var(--vault-code-kubai-light,currentColor)",
	"#D0D6DD": "var(--vault-code-kubai-tint,currentColor)",
};
const kubaiAttributes = {
	path: {
		d: safePath, fill: /^(?:none|currentColor|#000|#fff)$/, stroke: /^(?:currentColor|#000|#fff)$/,
		"fill-rule": /^evenodd$/,
		"stroke-width": svgNumber, "stroke-linecap": /^(?:round|butt)$/, "stroke-linejoin": /^round$/,
		transform: /^(?:(?:translate|scale|rotate|matrix)\([-\d. ,]+\) ?)+$/,
	},
	mask: { id: kubaiMaskId, maskUnits: /^userSpaceOnUse$/, x: svgNumber, y: svgNumber, width: svgNumber, height: svgNumber },
	rect: { x: svgNumber, y: svgNumber, width: svgNumber, height: svgNumber, fill: /^#fff$/ },
	g: { mask: kubaiMaskRef },
	defs: {},
};

function kubaiShapes(markup, file) {
	const $ = load(markup, { xml: true });
	const svg = $("svg");
	assert.equal(svg.length, 1, file);
	assert.equal(svg.attr("viewBox"), "0 0 24 24", file);
	const masks = new Set();
	const references = new Set();
	function serialize(element) {
		assert.ok(Object.hasOwn(kubaiAttributes, element.name), file + ": " + element.name);
		const allowed = kubaiAttributes[element.name];
		const attributes = Object.entries(element.attribs).map(([name, value]) => {
			const paint = (name === "fill" || name === "stroke") && Object.hasOwn(kubaiColors, value);
			assert.ok(Object.hasOwn(allowed, name) && (paint || allowed[name].test(value)), file + ": " + name);
			if (name === "id") {
				assert.ok(!masks.has(value), file + ": duplicate mask ID " + value);
				masks.add(value);
			}
			if (name === "mask") references.add(kubaiMaskRef.exec(value)[1]);
			return ' ' + name + '="' + (paint ? kubaiColors[value] : value) + '"';
		}).join("");
		const children = $(element).children().toArray().map(serialize).join("");
		return children ? "<" + element.name + attributes + ">" + children + "</" + element.name + ">" : "<" + element.name + attributes + "/>";
	}
	const shapes = svg.children().toArray().map(serialize).join("");
	assert.ok(shapes && [...references].every(id => masks.has(id)), file);
	return shapes;
}

async function kubaiPacks() {
	assert.equal(packVersions[2], packVersions[3], "Kubai's SVG and core packages must use matching versions");
	const directory = resolve(kubaiDir, "svg-line");
	const { lineStill } = await import(pathToFileURL(resolve(kubaiCoreDir, "dist/line.js")).href);
	const variants = ["line-duo", "fill", "solid-tint"];
	const outlines = [];
	const variantEntries = [];
	for (const file of readdirSync(directory).filter(file => file.endsWith(".svg"))) {
		const name = file.slice(0, -4);
		assert.ok(!/^(?:duo|solid|tint)-/.test(name), "Reserved Kubai variant prefix: " + name);
		outlines.push([name, kubaiShapes(read(directory, file), file)]);
		const moduleUrl = pathToFileURL(resolve(kubaiCoreDir, "dist/line/icons", name + ".js"));
		const { default: icon } = await import(moduleUrl.href);
		// Keep each icon's variants in the same chunk so gzip can share geometry.
		const shapes = variants.map(variant => {
			const markup = lineStill(icon.line, { variant, color: kubaiAccent, id: "l" });
			return kubaiShapes(markup, file + " (" + variant + ")");
		});
		variantEntries.push([name, shapes]);
	}
	return [["KUBAI_DATA", outlines], ["KUBAI_VARIANT_DATA", variantEntries]];
}

function encode(entries) {
	entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
	const names = entries.map(([name]) => name);
	assert.ok(names.every(name => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)));
	assert.equal(new Set(names).size, names.length, "Duplicate icon names");
	const chunks = [];
	for (let i = 0; i < entries.length; i += chunkSize) {
		const data = JSON.stringify(entries.slice(i, i + chunkSize).flatMap(([, svg]) => svg));
		chunks.push(gzipSync(data, { level: 9 }));
	}
	return [names.join(" "), chunks];
}

const license = (dir, file) => read(dir, file).replace(/\r/g, "").trim().split("\n").map(line => line ? " * " + line : " *").join("\n");
const packs = [
	["PHOSPHOR_REGULAR_DATA", phosphor("regular")],
	["PHOSPHOR_FILL_DATA", phosphor("fill")],
	["HUGEICONS_DATA", hugeicons()],
	...await kubaiPacks(),
	["OCTICONS_DATA", octicons()],
];
const notices = [
	"/*!",
	" * Generated by scripts/build-icon-packs.mjs.",
	" * @phosphor-icons/core@" + packVersions[0],
	license(phosphorDir, "LICENSE"),
	" *",
	" * @hugeicons/core-free-icons@" + packVersions[1],
	license(hugeiconsDir, "LICENSE.md"),
	" *",
	" * kubai-icons-static and kubai-icons@" + packVersions[2],
	license(kubaiDir, "LICENSE"),
	" *",
	" * @primer/octicons@" + packVersions[4],
	license(octiconsDir, "LICENSE"),
	" *",
	" * fflate",
	license(resolve("node_modules/fflate"), "LICENSE"),
	" */",
].join("\n");
const artwork = [Buffer.from(notices + "\n")];
let offset = artwork[0].length;
const generated = [
	notices,
	"export const ICON_PACK_CHUNK_SIZE = " + chunkSize + ";",
	...packs.map(([name, entries]) => {
		const [names, chunks] = encode(entries);
		console.log(name, entries.length);
		const offsets = [offset];
		for (const chunk of chunks) {
			artwork.push(chunk);
			offset += chunk.length;
			offsets.push(offset);
		}
		return "export const " + name + ": readonly [string, readonly number[]] = [\n\t" + JSON.stringify(names)
			+ ",\n\t" + JSON.stringify(offsets) + ",\n];";
	}),
];
const asset = Buffer.concat(artwork);
generated.push(
	'export const ICON_ARTWORK_FILENAME = "vault-code-icon-artwork.bin";',
	"export const ICON_ARTWORK_SIZE = " + asset.length + ";",
	"export const ICON_ARTWORK_SHA256 = " + JSON.stringify(createHash("sha256").update(asset).digest("hex")) + ";",
);
writeFileSync(new URL("../assets/vault-code-icon-artwork.bin", import.meta.url), asset);
writeFileSync(new URL("../src/icon-pack-data.ts", import.meta.url), generated.join("\n") + "\n");
