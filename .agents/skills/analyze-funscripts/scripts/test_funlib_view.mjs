import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { buildView, formatTime, parseTime, planRows, tickStep, main } from './funlib_view.mjs';

function fixture(seconds = 40) {
  const actions = [];
  for (let at = 0, i = 0; at <= seconds * 1000; at += 400, i += 1) actions.push({ at, pos: i % 2 ? 90 : 10 });
  return { version: '1.0', metadata: { duration: seconds, chapters: [
    { name: 'A', startTime: '00:00:00.000', endTime: `00:00:${String(seconds / 2).padStart(2, '0')}.000` },
    { name: 'B', startTime: `00:00:${String(seconds / 2).padStart(2, '0')}.000`, endTime: `00:00:${String(seconds).padStart(2, '0')}.000` }] }, actions };
}

test('time parsing and formatting', () => {
  assert.equal(parseTime('90'), 90000);
  assert.equal(parseTime('1:30.5'), 90500);
  assert.equal(parseTime('01:02:03.250'), 3723250);
  assert.equal(parseTime('1500ms'), 1500);
  assert.throws(() => parseTime('x'));
  assert.equal(formatTime(90500, 1), '1:30.5');
  assert.equal(formatTime(5000), '0:05');
});

test('auto detail respects the page budget and never adds pages', () => {
  const base = { width: 1300, rowsPerImage: 5, maxPages: 2 };
  assert.equal(planRows(0, 30000, base).detail, 'fine');
  const long = planRows(0, 3 * 3600 * 1000, base);
  assert.ok(long.rows.length <= 10);
  assert.ok(long.widened);
  assert.equal(long.rows.at(-1)[1], 3 * 3600 * 1000);
  assert.ok(tickStep(0.05) >= 3 && tickStep(0.0005) <= 0.1);
});

test('view draws ruler, grid, chapters, dots, labels and before overlay within the pixel budget', () => {
  const raw = fixture();
  const before = structuredClone(raw);
  const view = buildView(raw, { before, title: 'a<b>.funscript', startMs: 15000, endMs: 28000 });
  const [image] = view.images;
  assert.equal(view.images.length, 1);
  assert.ok(image.width <= 1500 && image.height <= 1500 && image.tokens < 3000);
  assert.match(image.svg, /funsvg-chapters/);
  assert.match(image.svg, /<circle/);
  assert.match(image.svg, /<polyline/);
  assert.match(image.svg, /stroke-dasharray="4 3"/);
  assert.match(image.svg, />0:20</);
  assert.doesNotMatch(image.svg, /NaN|Infinity|<b>/);
  const ids = [...image.svg.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
  assert.equal(ids.length, new Set(ids).size);
  assert.equal(view.stats[0].start_ms, 15000);
});

test('constant, single point and invalid inputs', () => {
  assert.doesNotMatch(buildView({ actions: [{ at: 0, pos: 50 }, { at: 8000, pos: 50 }] }).images[0].svg, /NaN|Infinity/);
  assert.doesNotMatch(buildView({ actions: [{ at: 2000, pos: 50 }], metadata: { duration: 10 } }).images[0].svg, /NaN|Infinity/);
  assert.throws(() => buildView(fixture(), { channel: 'roll' }), /Missing channel/);
  assert.throws(() => buildView(fixture(), { startMs: 9000, endMs: 9000 }), /interval/);
  assert.throws(() => buildView(fixture(), { width: 4000 }), /width/);
});

test('CLI writes new PNG pages and refuses to overwrite', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'view-'));
  const input = path.join(dir, 'x.funscript');
  fs.writeFileSync(input, JSON.stringify(fixture(120)));
  const out = path.join(dir, 'x.png');
  await main(['--input', input, '--output', out, '--detail', 'fine', '--max-pages', '3', '--rows-per-image', '3']);
  assert.ok(fs.existsSync(path.join(dir, 'x-p1.png')));
  await assert.rejects(main(['--input', input, '--output', out, '--detail', 'fine', '--max-pages', '3', '--rows-per-image', '3']), /exists/);
});
