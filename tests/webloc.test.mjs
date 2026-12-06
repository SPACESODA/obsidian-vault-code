import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const { outputFiles } = await build({ entryPoints: ['src/webloc.ts'], bundle: true, write: false, format: 'esm' });
const { weblocUrl, WEBLOC_MAX_BYTES } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64'));
const bytes = value => Uint8Array.from(Buffer.from(value, 'base64')).buffer;
const unicode = 'YnBsaXN0MDDRAQJTVVJMbxAcAGgAdAB0AHAAcwA6AC8ALwBlAHgAYQBtAHAAbABlAC4AYwBvAG0ALwBwAGEAdABoAD8AcQA9AOkICw8AAAAAAAABAQAAAAAAAAADAAAAAAAAAAAAAAAAAAAASg==';
const ascii = 'YnBsaXN0MDDRAQJTVVJMXxAdaHR0cHM6Ly9leGFtcGxlLmNvbS9hP3g9MSZ5PTIICw8AAAAAAAABAQAAAAAAAAADAAAAAAAAAAAAAAAAAAAALw==';
const localFile = 'YnBsaXN0MDDRAQJTVVJMXxATZmlsZTovLy90bXAvcHJpdmFjeQgLDwAAAAAAAAEBAAAAAAAAAAMAAAAAAAAAAAAAAAAAAAAl';

test('binary web shortcuts open HTTP(S) URLs with query strings and Unicode', () => {
  assert.equal(weblocUrl(bytes(ascii)), 'https://example.com/a?x=1&y=2');
  assert.equal(weblocUrl(bytes(unicode)), 'https://example.com/path?q=%C3%A9');
});

test('web shortcuts reject local-file URLs, truncated plists, and oversized input', () => {
  assert.equal(weblocUrl(bytes(localFile)), undefined);
  const truncated = bytes(ascii);
  for (let length = 0; length < truncated.byteLength; length++) {
    assert.equal(weblocUrl(truncated.slice(0, length)), undefined, 'length ' + length);
  }
  assert.equal(weblocUrl(new ArrayBuffer(WEBLOC_MAX_BYTES + 1)), undefined);
});
