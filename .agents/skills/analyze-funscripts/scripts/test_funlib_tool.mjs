import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { observe, manipulate, main } from './funlib_tool.mjs';

function fixture() {
  return { version: '1.0', custom: { keep: true }, metadata: { duration: 4,
    chapters: [{ name: 'A < B & C', startTime: '00:00:00.000', endTime: '00:00:04.000' }] },
  actions: [0, 50, 100, 50, 0, 50, 100, 50, 0].map((pos, i) => ({ at: i * 500, pos, note: 'keep' })) };
}

test('observation uses funlib SVG without mutating input; exact position range and isolated IDs', () => {
  const raw = fixture(); const original = structuredClone(raw);
  raw.channels = { roll: { actions: raw.actions.map(a => ({ at: a.at, pos: 20 + a.pos / 2 })) } };
  const snapshot = structuredClone(raw);
  const result = observe(raw, { before: raw, title: '<script>bad</script>', startMs: 250, endMs: 3750 });
  assert.deepEqual(raw, snapshot);
  assert.match(result.svg, /funsvg-lines/);
  assert.match(result.svg, /funsvg-chapters/);
  assert.match(result.svg, /stroke="#[0-9a-f]+"/i);
  assert.doesNotMatch(result.html, /<title><script>/);
  assert.match(result.html, /&lt;script&gt;/);
  assert.equal(result.report.sources.length, 2);
  assert.equal(result.report.sources[0].channels.length, 2);
  assert.equal(result.report.sources[0].channels[1].metrics.position.min, 20);
  assert.equal(result.report.sources[0].channels[1].metrics.position.max, 70);
  const ids = [...result.svg.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
  assert.equal(ids.length, new Set(ids).size);
  assert.equal(result.report.sources[0].channels[0].metrics.start_ms, 250);
  assert.equal(result.report.sources[0].channels[0].metrics.end_ms, 3750);
  assert.deepEqual(original, fixture());
});

test('silent lead/tail, one-point and constant scripts render finite SVG and metrics', () => {
  for (const actions of [[{ at: 2000, pos: 50 }], [{ at: 0, pos: 50 }, { at: 4000, pos: 50 }]]) {
    const raw = { actions, metadata: { duration: 10 } };
    const { svg, report } = observe(raw);
    assert.doesNotMatch(svg, /NaN|Infinity/);
    assert.equal(report.interval.end_ms, 10000);
    assert.equal(report.sources[0].channels[0].metrics.speed_mm_s.average, 0);
  }
});

test('v1.1 axes render and edits preserve other axes and unknown fields', () => {
  const raw = fixture();
  raw.version = '1.1';
  raw.axes = [{ id: 'R1', actions: structuredClone(raw.actions) }];
  assert.equal(observe(raw).report.sources[0].channels[1].channel, 'roll');
  const { result } = manipulate(raw, { operations: [{ op: 'simplify', channel: 'roll', start_ms: 0, end_ms: 4000 }] });
  assert.deepEqual(result.actions, raw.actions);
  assert.deepEqual(result.metadata, raw.metadata);
  assert.deepEqual(result.custom, raw.custom);
  assert.ok(result.axes[0].actions.length < raw.axes[0].actions.length);
  assert.ok(result.axes[0].actions.every(a => a.note === 'keep'));
});

test('all exposed manipulations produce valid data without changing source/metadata', () => {
  for (const [op, params] of [['smooth', { radius_ms: 1200, iterations: 2 }],
    ['simplify', { threshold: 0 }], ['limit-speed', { max_speed: 60 }], ['handy-smooth', {}], ['zigzag', {}]]) {
    const raw = fixture(); const snapshot = structuredClone(raw);
    const { result, report } = manipulate(raw, { operations: [{ op, params }] });
    assert.deepEqual(raw, snapshot);
    assert.deepEqual(result.metadata, raw.metadata);
    assert.deepEqual(result.custom, raw.custom);
    assert.ok(result.actions.every(a => Number.isInteger(a.at) && Number.isInteger(a.pos)));
    assert.equal(report.operations[0].op, op);
    if (op === 'limit-speed') {
      for (let i = 1; i < result.actions.length; i++) {
        const a = result.actions[i - 1], b = result.actions[i];
        assert.ok(Math.abs(b.pos - a.pos) * 1000 / (b.at - a.at) <= 60);
      }
    }
  }
});

test('local selections preserve exact outside actions and intro; seams are audited', () => {
  const raw = fixture();
  const plan = { preserve_before_ms: 1000, operations: [{ op: 'smooth', start_ms: 1000,
    end_ms: 3000, params: { radius_ms: 1200 } }] };
  const { result } = manipulate(raw, plan);
  assert.deepEqual(result.actions.filter(a => a.at < 1000 || a.at > 3000), raw.actions.filter(a => a.at < 1000 || a.at > 3000));
  plan.operations[0].start_ms = 500;
  assert.throws(() => manipulate(raw, plan), /protected/);
  assert.throws(() => manipulate(raw, { max_velocity: 1, operations: [{ op: 'smooth', start_ms: 1000, end_ms: 3000 }] }), /Velocity/);
  assert.throws(() => manipulate(raw, { operations: [{ op: 'smooth', start_ms: 250, end_ms: 3000 }] }), /raw-action/);
});

test('invalid inputs and invalid transformation parameters fail instead of normalizing', () => {
  for (const actions of [[{ at: 0, pos: 0 }, { at: 0, pos: 100 }], [{ at: 0, pos: 101 }], [{ at: .5, pos: 10 }]]) {
    assert.throws(() => observe({ actions, metadata: { duration: 1 } }));
  }
  assert.throws(() => observe(fixture(), { startMs: 1000, endMs: 1000 }), /interval/);
  for (const params of [{ radius_ms: 0 }, { radius_ms: NaN }, { iterations: 0 }]) {
    assert.throws(() => manipulate(fixture(), { operations: [{ op: 'smooth', params }] }));
  }
});

test('CLI writes PNG/HTML and explicit edits, protects original and existing outputs', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lily-funlib-test-'));
  try {
    const input = path.join(dir, 'base.funscript');
    const output = path.join(dir, 'review.html');
    fs.writeFileSync(input, JSON.stringify(fixture()));
    const source = fs.readFileSync(input);
    await main(['observe', '--input', input, '--output', output, '--report', path.join(dir, 'view.json')]);
    assert.match(fs.readFileSync(output, 'utf8'), /<svg/);
    await assert.rejects(main(['observe', '--input', input, '--output', output]), /new and distinct/);
    const png = path.join(dir, 'review.png');
    await main(['observe', '--input', input, '--output', png]);
    assert.deepEqual([...fs.readFileSync(png).subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    const plan = path.join(dir, 'plan.json');
    fs.writeFileSync(plan, JSON.stringify({ operations: [{ op: 'simplify' }] }));
    await main(['manipulate', '--input', input, '--output', path.join(dir, 'edit.funscript'), '--plan', plan, '--report', path.join(dir, 'edit.json')]);
    assert.deepEqual(fs.readFileSync(input), source);
    assert.ok(JSON.parse(fs.readFileSync(path.join(dir, 'edit.funscript'))).actions.length < fixture().actions.length);
    await assert.rejects(main(['manipulate', '--input', input, '--output', input, '--plan', plan, '--report', path.join(dir, 'oops.json')]), /distinct/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
