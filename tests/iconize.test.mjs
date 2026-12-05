import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const { outputFiles } = await build({
  entryPoints: ['src/iconize.ts'], bundle: true, write: false, platform: 'node', format: 'cjs', external: ['obsidian'],
});
const module = { exports: {} };
new Function('module', 'exports', 'require', outputFiles[0].text)(module, module.exports, () => ({}));
const { iconShortcodes } = module.exports;

test('finds Iconize shortcodes with their positions', () => {
  assert.deepEqual(iconShortcodes(':LiCopy: :LiFiles:'), [
    { index: 0, length: 8, name: 'LiCopy' },
    { index: 9, length: 9, name: 'LiFiles' },
  ]);
});

test('ignores text that is not a shortcode', () => {
  assert.deepEqual(iconShortcodes('at 10:30 or : spaced : or ::'), []);
});

test('honours a custom identifier', () => {
  assert.deepEqual(iconShortcodes('a $$LiBlend$$ b', '$$'), [{ index: 2, length: 11, name: 'LiBlend' }]);
  assert.deepEqual(iconShortcodes(':LiBlend:', '$$'), []);
});

test('custom rules match like Iconize: regex or plain text, on the name or the full path', () => {
  const { iconRuleMatches } = module.exports;
  assert.equal(iconRuleMatches({ rule: '^Test' }, 'Board/Testing.md'), true);
  assert.equal(iconRuleMatches({ rule: '^Board' }, 'Board/Testing.md'), false);
  assert.equal(iconRuleMatches({ rule: '^Board', useFilePath: true }, 'Board/Testing.md'), true);
  assert.equal(iconRuleMatches({ rule: '[draft' }, 'notes/[draft] plan.md'), true);
});

test('explorer icon additions, edits, and removals report the affected paths and release the observer', () => {
  const { observeIconizeExplorer } = module.exports;
  let observer;
  let onLayout;
  const layoutRef = {};
  class Observer {
    constructor(callback) { this.callback = callback; observer = this; }
    observe(container) { this.container = container; }
    disconnect() { this.disconnected = true; }
  }
  const containerEl = { win: { MutationObserver: Observer } };
  let leaves = [{ view: { containerEl } }];
  const app = {
    plugins: { getPlugin: () => ({ api: {} }) },
    workspace: {
      getLeavesOfType: () => leaves,
      on(event, callback) { assert.equal(event, 'layout-change'); onLayout = callback; return layoutRef; },
      offref(ref) { assert.equal(ref, layoutRef); onLayout = undefined; },
    },
  };
  const changed = [];
  const stop = observeIconizeExplorer(app, paths => changed.push([...paths]));
  assert.equal(observer.container, containerEl);
  const row = path => ({ nodeType: 1, getAttribute: () => path, closest: selector => selector === '.iconize-icon' ? null : row(path) });
  const icon = path => ({ nodeType: 1, matches: selector => selector === '.iconize-icon', closest: selector => selector === '.iconize-icon' ? true : row(path) });
  observer.callback([
    { target: row('Ideas/Folder'), addedNodes: [icon('Ideas/Folder')], removedNodes: [] },
    { target: icon('Ideas/Folder'), addedNodes: [], removedNodes: [] },
    { target: row('Ideas/Note.md'), addedNodes: [], removedNodes: [icon('Ideas/Note.md')] },
    { target: row('Ideas/Unrelated.md'), addedNodes: [], removedNodes: [] },
  ]);
  assert.deepEqual(changed, [['Ideas/Folder', 'Ideas/Note.md']]);
  leaves = [];
  onLayout();
  assert.ok(observer.disconnected);
  stop();
  assert.equal(onLayout, undefined);
});
