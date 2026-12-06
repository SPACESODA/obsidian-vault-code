import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { load } from 'cheerio';
import { build } from 'esbuild';

const { outputFiles } = await build({
  stdin: {
    contents: 'export * from "./src/vault-icons-data"; export * from "./src/icon-packs"; export { IconArtworkCache } from "./src/icon-artwork-cache"; export { VaultIconStore } from "./src/vault-icon-store"; export { VaultIconSuggest } from "./src/vault-icon-suggest";',
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true, write: false, platform: 'node', format: 'cjs', external: ['obsidian', '@codemirror/*'],
});
const module = { exports: {} };
const require = createRequire(import.meta.url);
const obsidian = { EditorSuggest: class { close() { this.context = null; } } };
new Function('module', 'exports', 'require', outputFiles[0].text)(module, module.exports, id => id === 'obsidian' ? obsidian : require(id));
const { VaultIconStore, VaultIconSuggest, iconCatalog, iconSuggestionQuery, nativeEmojiSuggestions, rankIconSuggestions, importIconizeData, normalizeVaultIcons, moveIconPaths, noteIconShortcodes, rememberIcon, hasIconAssignment, sameIconAssignments } = module.exports;
const catalog = iconCatalog(['lucide-sofa', 'lucide-arrow-up-right', 'lucide-braces']);
const bytes = await readFile(new URL('../assets/vault-code-icon-artwork.bin', import.meta.url));
const asset = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
const artwork = await module.exports.IconPackArtwork.verify(asset);
assert.ok(artwork, 'The release artwork must match the digest embedded in the plugin');
const packIconSvg = id => artwork.svg(id);

test('artwork verification rejects truncated and modified downloads', async () => {
  const { IconPackArtwork } = module.exports;
  assert.equal(await IconPackArtwork.verify(asset.slice(0, -1)), undefined);
  const corrupted = asset.slice(0);
  new Uint8Array(corrupted)[100] ^= 1;
  assert.equal(await IconPackArtwork.verify(corrupted), undefined);
});

test('automatic artwork retries, repairs a corrupt cache and uses it offline afterward', async t => {
  const { IconArtworkCache } = module.exports;
  const path = 'vault-code-icon-artwork.bin';
  const corrupted = asset.slice(0);
  new Uint8Array(corrupted)[100] ^= 1;
  const files = new Map([[path, corrupted]]);
  let retry;
  globalThis.window = {
    setTimeout(action, delay) { retry = { action, delay }; return 1; },
    clearTimeout() { retry = undefined; },
  };
  const caches = [];
  t.after(() => {
    for (const cache of caches) cache.stop();
    delete globalThis.window;
  });
  const adapter = {
    async stat(file) { return files.has(file) ? { type: 'file', size: files.get(file).byteLength } : null; },
    async readBinary(file) { return files.get(file); },
    async writeBinary(file, value) { files.set(file, value); },
    async rename(source, destination) {
      if (files.has(destination)) throw new Error('Already exists');
      files.set(destination, files.get(source));
      files.delete(source);
    },
    async remove(file) { files.delete(file); },
  };
  let requests = 0;
  const renders = [];
  const download = async () => ++requests === 1 ? undefined : asset;
  const cache = new IconArtworkCache(adapter, path, [download], verified => renders.push(verified.svg('octicons-git-pull-request')));
  caches.push(cache);
  const until = async predicate => {
    for (let i = 0; !predicate() && i < 200; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.ok(predicate());
  };
  cache.start();
  cache.start();
  await until(() => retry);
  assert.equal(retry.delay, 30_000);
  assert.equal(requests, 1);
  assert.deepEqual(renders, []);
  retry.action();
  await until(() => files.get(path) === asset && files.size === 1);
  assert.equal(requests, 2);
  assert.equal(renders.length, 1);
  assert.match(renders[0], /^<svg /);
  let offlineArtwork;
  const offline = new IconArtworkCache(adapter, path, [async () => { requests++; }], verified => { offlineArtwork = verified; });
  caches.push(offline);
  offline.start();
  await until(() => offlineArtwork);
  assert.equal(requests, 2);
});

test('a failed or corrupt first source falls back to the next source in the same attempt', async t => {
  const { IconArtworkCache } = module.exports;
  const path = 'vault-code-icon-artwork.bin';
  const files = new Map();
  let retries = 0;
  globalThis.window = { setTimeout() { retries++; return 1; }, clearTimeout() {} };
  const adapter = {
    async stat(file) { return files.has(file) ? { type: 'file', size: files.get(file).byteLength } : null; },
    async readBinary(file) { return files.get(file); },
    async writeBinary(file, value) { files.set(file, value); },
    async rename(source, destination) { files.set(destination, files.get(source)); files.delete(source); },
    async remove(file) { files.delete(file); },
  };
  const corrupted = asset.slice(0);
  new Uint8Array(corrupted)[100] ^= 1;
  const calls = [];
  const sources = [
    async () => { calls.push('github'); throw new Error('blocked'); },
    async () => { calls.push('mirror'); return corrupted; },
    async () => { calls.push('cdn'); return asset; },
    async () => { calls.push('unused'); return asset; },
  ];
  let loaded = false;
  const cache = new IconArtworkCache(adapter, path, sources, () => { loaded = true; });
  t.after(() => {
    cache.stop();
    delete globalThis.window;
  });
  cache.start();
  for (let i = 0; files.get(path) !== asset && i < 200; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(loaded);
  assert.equal(files.get(path), asset);
  assert.deepEqual(calls, ['github', 'mirror', 'cdn']);
  assert.equal(retries, 0);
});

test('leftover temporary files from an interrupted save are removed on start', async t => {
  const { IconArtworkCache } = module.exports;
  const folder = '.obsidian/plugins/vault-code';
  const path = folder + '/vault-code-icon-artwork.bin';
  const files = new Map([[path, asset], [path + '.1234.tmp', asset.slice(0, 10)], [folder + '/main.js', asset.slice(0, 1)]]);
  globalThis.window = { setTimeout() { return 1; }, clearTimeout() {} };
  const adapter = {
    async list(dir) { return { files: [...files.keys()].filter(file => file.startsWith(dir + '/')), folders: [] }; },
    async stat(file) { return files.has(file) ? { type: 'file', size: files.get(file).byteLength } : null; },
    async readBinary(file) { return files.get(file); },
    async writeBinary(file, value) { files.set(file, value); },
    async rename() { throw new Error('unused'); },
    async remove(file) { files.delete(file); },
  };
  let loaded = false;
  const cache = new IconArtworkCache(adapter, path, [async () => assert.fail('cached artwork should be used')], () => { loaded = true; });
  t.after(() => {
    cache.stop();
    delete globalThis.window;
  });
  cache.start();
  for (let i = 0; !loaded && i < 200; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(loaded);
  assert.deepEqual([...files.keys()].sort(), [folder + '/main.js', path]);
});

test('legacy Lucide codes and native emoji resolve without an external icon pack', () => {
  assert.equal(catalog.resolve('LiArrowUpRight'), 'lucide-arrow-up-right');
  assert.equal(catalog.shortcode('lucide-arrow-up-right'), 'LiArrowUpRight');
  for (const emoji of ['📌', '👩🏽‍💻', '🇵🇹', '1️⃣']) assert.equal(catalog.resolve(emoji), emoji);
  assert.equal(catalog.resolve('FaCustomIcon'), undefined);
  assert.equal(catalog.resolve('📌 text'), undefined);
});

test('inline suggestions recognize unfinished colon shortcodes and can replace an existing one', () => {
  assert.deepEqual(iconSuggestionQuery('Use :app', 8), { start: 4, end: 8, query: 'app' });
  assert.deepEqual(iconSuggestionQuery('Use :app: as a marker', 8), { start: 4, end: 9, query: 'app' });
  assert.deepEqual(iconSuggestionQuery('Use :appWindow: here', 8), { start: 4, end: 15, query: 'app' });
  for (const text of ['Use :app:', 'Time 12:app', 'https://example.test/:app', 'Use \\:app', 'Use $$App-Win', ':123', ':']) {
    assert.equal(iconSuggestionQuery(text, text.length), undefined, text);
  }
});

test('Kanban descriptions complete only the shortcode on the current line', () => {
  const { descriptionIconQuery } = module.exports;
  const value = 'First :LiStar:\nUse :pin: here\nLast';
  const start = value.indexOf(':pin:');
  assert.deepEqual(descriptionIconQuery(value, start + 3), { start, end: start + 5, query: 'pi' });
  assert.equal(descriptionIconQuery(value, value.indexOf('Last')), undefined);
  assert.equal(descriptionIconQuery(value, value.indexOf('\n') + 1), undefined);
});

test('inline suggestions rank exact and prefix icon names ahead of substring matches', () => {
  const names = [
    ['lucide-map-pin', 'LiMapPin', 'mappin'],
    ['lucide-app-window', 'LiAppWindow', 'appwindow'],
    ['lucide-apple', 'LiApple', 'apple'],
  ];
  const choices = names.map(([icon, shortcode, searchName]) => ({ icon, label: shortcode, shortcode, searchName, searchCode: shortcode.toLowerCase() }));
  assert.deepEqual(rankIconSuggestions(choices, 'app', 2).map(x => x.shortcode), ['LiAppWindow', 'LiApple']);
  assert.deepEqual(rankIconSuggestions(choices, 'LiApp-Window', 3).map(x => x.shortcode), ['LiAppWindow']);
});

test('inline suggestions mix Lucide icons with Unicode emoji and keep exact skin tones searchable', () => {
  const apple = { icon: 'lucide-apple', label: 'LiApple', shortcode: 'LiApple', searchName: 'apple', searchCode: 'liapple' };
  const choices = [apple, ...nativeEmojiSuggestions()];
  assert.deepEqual(rankIconSuggestions(choices, 'apple', 12).slice(0, 4).map(choice => choice.icon), [
    'lucide-apple', '🍍', '🍎', '🍏',
  ]);
  const wave = rankIconSuggestions(choices, 'waving_hand', 12);
  assert.equal(wave[0].icon, '👋');
  const skinTone = rankIconSuggestions(choices, 'waving_hand_medium_skin_tone', 12)[0];
  assert.equal(skinTone.icon, '👋🏽');
  assert.equal(skinTone.shortcode, undefined);
});

test('selecting native emoji replaces the trigger with the glyph in one editor transaction', () => {
  const cursor = { line: 0, ch: 6 };
  const file = { extension: 'md' };
  const remembered = [];
  const edits = [];
  const editor = {
    getLine: () => ':apple:',
    getCursor: () => cursor,
    somethingSelected: () => false,
    listSelections: () => [{ anchor: cursor }],
    transaction: (...args) => edits.push(args),
  };
  const suggest = new VaultIconSuggest({}, () => ['lucide-apple'], () => 'LiApple', () => {}, () => true, icon => remembered.push(icon));
  suggest.context = { ...suggest.onTrigger(cursor, editor, file), editor, file };
  const result = suggest.getSuggestions(suggest.context).find(choice => choice.label === 'red apple');
  assert.ok(result);
  suggest.selectSuggestion(result);
  assert.deepEqual(edits, [[{
    changes: [{ from: { line: 0, ch: 0 }, to: { line: 0, ch: 7 }, text: '🍎' }],
    selection: { from: { line: 0, ch: 2 } },
  }, 'input.complete']]);
  assert.deepEqual(remembered, ['🍎']);
});

test('verified artwork renders and shortcodes preserve icon families and variants', () => {
  const { availablePackIcons } = module.exports;
  const allIcons = availablePackIcons();
  assert.ok(allIcons.includes('phosphor-regular-star'));
  assert.ok(allIcons.includes('phosphor-fill-star'));
  assert.ok(allIcons.includes('hugeicons-apple'));
  assert.ok(allIcons.includes('kubai-folder'));
  for (const icon of allIcons) {
    const shortcode = catalog.shortcode(icon);
    assert.ok(/^\w{1,64}$/.test(shortcode), icon);
    assert.equal(catalog.resolve(shortcode), icon);
  }
  assert.equal(catalog.resolve('PhStar'), 'phosphor-regular-star');
  assert.equal(catalog.resolve('PhFillStar'), 'phosphor-fill-star');
  assert.equal(catalog.resolve('HuApple'), 'hugeicons-apple');
  assert.equal(catalog.resolve('KuFolder'), 'kubai-folder');
  assert.equal(module.exports.iconFamily('kubai-folder'), 'kubai');
  assert.match(packIconSvg('kubai-folder'), /stroke="currentColor"/);
  assert.notEqual(packIconSvg('phosphor-regular-star'), packIconSvg('phosphor-fill-star'));
  assert.match(packIconSvg('hugeicons-apple'), /stroke="currentColor"/);
  assert.equal(packIconSvg('hugeicons-does-not-exist'), undefined);
});

test('Kubai variants are listed together and use distinct, theme-aware artwork', () => {
  const { availablePackIcons, iconFamily, iconName } = module.exports;
  const ids = availablePackIcons().filter(id => iconFamily(id) === 'kubai' && iconName(id) === 'folder');
  assert.deepEqual(ids, ['kubai-folder', 'kubai-duo-folder', 'kubai-solid-folder', 'kubai-tint-folder']);
  assert.deepEqual(ids.map(catalog.shortcode), ['KuFolder', 'KuDuoFolder', 'KuSolidFolder', 'KuTintFolder']);
  const [outline, duo, solid, tint] = ids.map(packIconSvg);
  assert.equal(new Set([outline, duo, solid, tint]).size, ids.length);
  assert.match(duo, /stroke="var\(--vault-code-kubai-light,currentColor\)"/);
  assert.match(solid, /fill="currentColor"/);
  assert.match(tint, /fill="var\(--vault-code-kubai-tint,currentColor\)"/);
});

test('Octicons use theme color and preserve the proportions of non-square artwork', () => {
  const { availablePackIcons, iconFamily } = module.exports;
  assert.equal(catalog.resolve('OcGitPullRequest'), 'octicons-git-pull-request');
  assert.equal(iconFamily('octicons-git-pull-request'), 'octicons');
  const standard = load(packIconSvg('octicons-git-pull-request'), { xml: true });
  assert.equal(standard('svg').attr('fill'), 'currentColor');
  assert.equal(standard('svg').attr('viewBox'), '0 0 16 16');
  const wide = load(packIconSvg('octicons-feed-issue-reopen'), { xml: true });
  assert.equal(wide('g').attr('transform'), 'translate(0.000000 0.470588) scale(0.941176)');
  assert.ok(wide('g > path').length);
  const ids = new Set(availablePackIcons());
  for (const omitted of ['lockup-github', 'logo-github', 'mark-github', 'logo-gist', 'bookmark-filled']) {
    assert.ok(!ids.has('octicons-' + omitted), omitted);
  }
});

test('each rendered copy of a Kubai icon resolves masks within its own SVG', () => {
  const { scopeKubaiMasks } = module.exports;
  function render(id) {
    const $ = load(packIconSvg(id), { xml: true });
    scopeKubaiMasks({
      querySelectorAll(selector) {
        return $(selector).toArray().map(element => ({
          get id() { return $(element).attr('id'); },
          set id(id) { $(element).attr('id', id); },
          getAttribute: name => $(element).attr(name),
          setAttribute: (name, value) => { $(element).attr(name, value); },
        }));
      },
    });
    const ids = $('mask').toArray().map(element => $(element).attr('id'));
    const references = $('g[mask]').toArray().map(element => $(element).attr('mask'));
    assert.ok(ids.length && references.length);
    for (const reference of references) assert.ok(ids.some(id => reference === `url(#${id})`));
    return ids;
  }
  for (const prefix of ['kubai-', 'kubai-duo-', 'kubai-solid-', 'kubai-tint-']) {
    const id = prefix + 'alarm-clock-off';
    const first = new Set(render(id));
    assert.ok(render(id).every(id => !first.has(id)));
  }
});

test('Iconize migration previews compatible paths and colors without overwriting assigned icons', () => {
  const preview = importIconizeData({
    settings: { iconIdentifier: '$$', rules: [{ rule: '.*', icon: 'LiSofa' }], iconColor: '#ffffff' },
    packMetadata: { prefix: 'Fa', name: 'Custom' },
    mode: 'native',
    '/outside.md': 'LiSofa',
    'Folder/../outside.md': 'LiSofa',
    'Folder/Test.md': { iconName: 'LiSofa', iconColor: '#aabbcc' },
    'Folder': '📌',
    'Existing.md': 'LiSofa',
    'Missing.md': 'LiSofa',
    'Custom.md': 'FaCustomIcon',
    'Folder/Invalid color.md': { iconName: 'LiSofa', iconColor: 'invalid' },
    'Folder/Empty.md': { iconName: null },
  }, catalog.resolve, path => path !== 'Missing.md', path => path === 'Existing.md');
  assert.deepEqual(preview, {
    assignments: [
      ['Folder/Test.md', { name: 'lucide-sofa', color: '#aabbcc' }],
      ['Folder', { name: '📌' }],
      ['Folder/Invalid color.md', { name: 'lucide-sofa' }],
    ],
    skipped: [['Existing.md', 'existing'], ['Missing.md', 'missing'], ['Custom.md', 'unsupported']],
    delimiter: '$$',
  });
});

test('migration rejects invalid roots and deduplicates Unicode paths without normalizing away traversal', () => {
  assert.equal(importIconizeData([], catalog.resolve, () => true, () => false), null);
  assert.equal(importIconizeData(null, catalog.resolve, () => true, () => false), null);
  const preview = importIconizeData({
    'Cafe\u0301.md': 'LiSofa',
    'Café.md': 'LiBraces',
    'Folder//A.md': 'LiSofa',
    settings: { iconIdentifier: 'letters' },
  }, catalog.resolve, () => true, () => false);
  assert.deepEqual(preview.assignments, [['Café.md', { name: 'lucide-sofa' }]]);
  assert.equal(preview.delimiter, undefined);
  assert.deepEqual(preview.skipped, []);
});

test('migration can continue after unrelated Iconize updates but detects changes to the previewed assignments', () => {
  const plan = input => importIconizeData(input, catalog.resolve, () => true, () => false).assignments;
  const original = plan({ 'A.md': { iconName: 'LiSofa', iconColor: '#aabbcc' }, 'B.md': '📌' });
  const same = plan({ 'B.md': '📌', 'A.md': { iconName: 'LiSofa', iconColor: '#AABBCC' }, settings: { recentlyUsedIcons: ['LiBraces'] } });
  assert.equal(sameIconAssignments(original, same), true);
  assert.equal(sameIconAssignments(original, plan({ 'B.md': '📌' })), false);
  assert.equal(sameIconAssignments(original, plan({ 'A.md': 'LiBraces', 'B.md': '📌' })), false);
  assert.equal(sameIconAssignments(original, plan({ 'C.md': 'LiSofa', 'B.md': '📌' })), false);
});

test('folder moves and deletions update only exact paths and descendants', () => {
  const settings = normalizeVaultIcons({ assignments: { Folder: '📁', 'Folder/A.md': '📌', 'Folder two/A.md': '📝' } });
  const moved = moveIconPaths(settings.assignments, 'Folder', 'New folder');
  assert.deepEqual(moved, { 'New folder': { name: '📁' }, 'New folder/A.md': { name: '📌' } });
  assert.deepEqual(settings.assignments, { 'Folder two/A.md': { name: '📝' } });
  const assignments = { ...settings.assignments, ...moved };
  moveIconPaths(assignments, 'New folder');
  assert.deepEqual(assignments, settings.assignments);
  assert.equal(hasIconAssignment(assignments, 'constructor'), false);
});

test('removing a folder icon leaves icons on files and subfolders inside it', () => {
  const assignments = { Folder: { name: '📁' }, 'Folder/Subfolder': { name: '📌' }, 'Folder/Note.md': { name: '📝' } };
  moveIconPaths(assignments, 'Folder', undefined, false);
  assert.deepEqual(assignments, { 'Folder/Subfolder': { name: '📌' }, 'Folder/Note.md': { name: '📝' } });
});

test('recents stay unique and limited to twelve when picked or restored', () => {
  const recent = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l'];
  assert.deepEqual(rememberIcon(recent, 'd'), ['d', ...recent.filter(icon => icon !== 'd')]);
  assert.deepEqual(rememberIcon(recent, 'm'), ['m', ...recent.slice(0, 11)]);
  assert.deepEqual(normalizeVaultIcons({ recent: ['a', ...recent, 'm'] }).recent, recent);
});

test('escaped shortcodes stay literal', () => {
  assert.deepEqual(noteIconShortcodes(String.raw`\:LiSofa: \\:LiSofa:`), [{ index: 12, length: 8, name: 'LiSofa' }]);
});

test('a previous custom delimiter renders alongside colon shortcodes without rewriting notes', () => {
  const { legacyDelimiters } = normalizeVaultIcons({ delimiter: '$$', legacyDelimiters: ['::', '$$', ':', 'letters', null] });
  assert.deepEqual(legacyDelimiters, ['::', '$$']);
  assert.deepEqual(normalizeVaultIcons({ delimiter: '$$' }).legacyDelimiters, ['$$']);
  const text = String.raw`:LiSofa: $$LiBraces$$ ::PhStar:: \::HuCat::`;
  assert.deepEqual(noteIconShortcodes(text, legacyDelimiters).map(({ index, length }) => text.slice(index, index + length)), [
    ':LiSofa:', '$$LiBraces$$', '::PhStar::',
  ]);
});

function iconAdapter(files) {
  return {
    async exists(path) { return files.has(path); },
    async read(path) { return files.get(path); },
    async write(path, source) { files.set(path, source); },
    async remove(path) { files.delete(path); },
    async copy(from, to) {
      if (files.has(to)) throw Error('Destination already exists');
      files.set(to, files.get(from));
    },
    async process(path, update) {
      const source = update(files.get(path));
      files.set(path, source);
      return source;
    },
  };
}

test('legacy icons migrate once, and an empty existing assignment file stays authoritative', async () => {
  const path = '.obsidian/plugins/vault-code/icons.json';
  const legacy = { Folder: { name: 'lucide-pin', color: '#123456' }, 'Folder/Note.md': { name: '📌' } };
  const files = new Map();
  const store = new VaultIconStore(iconAdapter(files), path);
  assert.deepEqual(await store.load(legacy), legacy);
  assert.deepEqual(JSON.parse(files.get(path)), { version: 1, assignments: legacy });
  assert.deepEqual([...files.keys()], [path]);
  await store.save({});
  assert.deepEqual(await new VaultIconStore(iconAdapter(files), path).load(legacy), {});
});

test('an external restore or an invalid assignment file is protected from a stale save', async () => {
  const path = '.obsidian/plugins/vault-code/icons.json';
  const files = new Map();
  const store = new VaultIconStore(iconAdapter(files), path);
  await store.load({});
  assert.equal(files.has(path), false);
  const restored = JSON.stringify({ version: 1, assignments: { Folder: { name: '📌' } } });
  files.set(path, restored);
  await assert.rejects(store.save({ Folder: { name: '📁' } }), /Destination already exists/);
  assert.equal(files.get(path), restored);

  const reloaded = new VaultIconStore(iconAdapter(files), path);
  await reloaded.load({});
  files.set(path, '{"version":2,"assignments":{}}');
  await assert.rejects(reloaded.save({ Folder: { name: '📁' } }), /changed on disk/);
  const invalid = new VaultIconStore(iconAdapter(files), path);
  await assert.rejects(invalid.load({}), /Invalid icon assignments file/);
  await assert.rejects(invalid.save({ Folder: { name: '📁' } }), /could not be loaded/);
  assert.equal(files.get(path), '{"version":2,"assignments":{}}');
});

test('valid external assignments can be reloaded before retrying without restarting the plugin', async () => {
  const path = 'icons.json';
  const original = { Folder: { name: 'lucide-pin' } };
  const external = { ...original, 'Remote.md': { name: 'lucide-star' } };
  const files = new Map([[path, JSON.stringify({ version: 1, assignments: original })]]);
  const store = new VaultIconStore(iconAdapter(files), path);
  await store.load({});
  files.set(path, JSON.stringify({ version: 1, assignments: external }));
  await assert.rejects(store.save({ ...original, 'Local.md': { name: 'lucide-sofa' } }), /changed on disk/);
  assert.deepEqual(await store.reloadIfChanged(), external);
  assert.equal(await store.reloadIfChanged(), undefined);
  const retried = { ...external, 'Local.md': { name: 'lucide-sofa' } };
  await store.save(retried);
  assert.deepEqual(JSON.parse(files.get(path)).assignments, retried);
});
