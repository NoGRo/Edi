import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  analyzeRange,
  analyzeRawSegments,
  analyzeWindows,
  main,
  mechanicalLoadLevel,
  readDefinitions,
  resolveEntry,
} from "./analyze_funscript.mjs";

test("regular full strokes", () => {
  const actions = Array.from({ length: 11 }, (_, index) => ({ at: index * 1000, pos: index % 2 === 0 ? 0 : 100 }));
  const result = analyzeRange(actions, 0, 10000, 100, 5);
  assert.equal(result.pattern, "regular");
  assert.equal(result.speed_mm_s.average, 100);
  assert.equal(result.position.zone, "broad");
});

test("hold is still", () => {
  const result = analyzeRange([{ at: 0, pos: 40 }, { at: 10000, pos: 40 }], 0, 10000, 100, 5);
  assert.equal(result.pattern, "still");
  assert.equal(result.movement_duty, 0);
  assert.equal(result.position.min, 40);
  assert.equal(result.mechanical_load.code, "CM0");
});

test("mechanical load scale is distinct from duty and complexity", () => {
  assert.equal(mechanicalLoadLevel(4.9, 0.97).code, "CM1");
  assert.equal(mechanicalLoadLevel(74.9, 1).code, "CM1");
  assert.equal(mechanicalLoadLevel(75, 0.5).code, "CM2");
  assert.equal(mechanicalLoadLevel(150, 0.5).code, "CM3");
  assert.equal(mechanicalLoadLevel(250, 0.5).code, "CM4");
  assert.equal(mechanicalLoadLevel(350, 0.5).code, "CM5");
});

test("fixed analysis windows cover the selected range", () => {
  const actions = [{ at: 0, pos: 0 }, { at: 25000, pos: 100 }];
  const windows = analyzeWindows(actions, 0, 25000, 10, 100, 5);
  assert.deepEqual(windows.map((window) => [window.start_ms, window.end_ms]), [[0, 10000], [10000, 20000], [20000, 25000]]);
});

test("raw analysis retains exact action intervals", () => {
  const actions = [{ at: 0, pos: 0 }, { at: 125, pos: 25 }, { at: 625, pos: 75 }];
  const raw = analyzeRawSegments(actions, 0, 625, 100, 5);
  assert.deepEqual(raw.map((segment) => [segment.start_ms, segment.end_ms, segment.speed_mm_s]), [[0, 125, 200], [125, 625, 100]]);
});

test("definition and chapter resolution", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "analyze-funscript-"));
  try {
    const script = {
      actions: [{ at: 0, pos: 0 }, { at: 10000, pos: 100 }],
      metadata: { chapters: [{ name: "Build", startTime: "00:00:02.000", endTime: "00:00:08.000" }] },
    };
    fs.writeFileSync(path.join(root, "demo.funscript"), JSON.stringify(script));
    const definitions = path.join(root, "Definitions.csv");
    fs.writeFileSync(definitions, "Name,FileName,StartTime,EndTime,Type,Loop\ndemo,demo,0,10000,gallery,true\n");
    const direct = resolveEntry(definitions, "demo");
    const chapter = resolveEntry(definitions, "build");
    assert.equal(direct.end_ms, 10000);
    assert.equal(chapter.source, "chapter");
    assert.deepEqual([chapter.start_ms, chapter.end_ms], [2000, 8000]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Definitions accepts readable EDI timestamps and numeric milliseconds", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "analyze-funscript-"));
  try {
    const definitions = path.join(root, "Definitions.csv");
    fs.writeFileSync(definitions, [
      "Name,FileName,StartTime,EndTime,Type,Loop",
      "readable,demo,00:01:02.003,00:01:04.503,gallery,false",
      "numeric,demo,62003,64503,gallery,false",
      "",
    ].join("\n"));
    const rows = readDefinitions(definitions);
    assert.deepEqual(rows.map(({ start_ms, end_ms }) => [start_ms, end_ms]), [
      [62003, 64503],
      [62003, 64503],
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("CLI seek-ms", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "analyze-funscript-"));
  try {
    fs.writeFileSync(path.join(root, "demo.funscript"), JSON.stringify({ actions: [{ at: 0, pos: 0 }, { at: 10000, pos: 100 }] }));
    const definitions = path.join(root, "Definitions.csv");
    fs.writeFileSync(definitions, "Name,FileName,StartTime,EndTime,Type,Loop\ndemo,demo,0,10000,gallery,true\n");
    const output = [];
    const code = main(
      ["--definitions", definitions, "--entry", "demo", "--seek-ms", "5000", "--span", "2"],
      { log: (value) => output.push(value), error: (value) => output.push(value) },
    );
    assert.equal(code, 0);
    assert.match(output.join("\n"), /scope=demo\+00:00:04-00:00:06/u);
    assert.match(output.join("\n"), /FS2\|.*\|D100%\|CM1\|/u);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
