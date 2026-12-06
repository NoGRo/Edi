import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { parseTranscriptTsv, processSources, sectionActions } from "./section_funscript_media.mjs";

function sampleActions() {
  return Array.from({ length: 81 }, (_, index) => ({ at: index * 500, pos: index < 20 ? index % 2 * 20 : index % 2 * 100 }));
}

test("compact TSV parser preserves millisecond timing", () => {
  const cues = parseTranscriptTsv("start_ms\tend_ms\ttext\n1000\t2300\tSpeed it up now.\n5000\t6200\tStop.\n");
  assert.deepEqual(cues.map((cue) => [cue.start_ms, cue.end_ms, cue.category]), [[1000, 2300, "accelerate"], [5000, 6200, "stop"]]);
});

test("generic section boundaries use exact action timestamps", () => {
  const actions = sampleActions();
  const sections = sectionActions(actions, [], { windowS: 5, minimumSectionS: 5 });
  const timestamps = new Set(actions.map((action) => action.at));
  assert.equal(sections[0].start_ms, 0);
  assert.equal(sections.at(-1).end_ms, actions.at(-1).at);
  sections.slice(0, -1).forEach((section) => assert.equal(timestamps.has(section.end_ms), true));
});

test("chapterless sources are updated without backups or process folders", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "generic-sections-"));
  try {
    const file = path.join(root, "demo.funscript");
    fs.writeFileSync(file, JSON.stringify({ actions: sampleActions() }));
    processSources(root, { windowS: 5, minimumSectionS: 5, transcripts: "none", definitionsMode: "replace" });
    const updated = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.ok(updated.metadata.chapters.length > 0);
    assert.equal(fs.existsSync(path.join(root, "demo.bak.funscript")), false);
    assert.equal(fs.existsSync(path.join(root, "raw")), false);
    assert.equal(fs.existsSync(path.join(root, "augmented")), false);
    const definitionsFile = path.join(root, "Definitions.csv");
    assert.equal(fs.existsSync(definitionsFile), true);
    const definitionRows = fs.readFileSync(definitionsFile, "utf8").trim().split(/\r?\n/u);
    assert.equal(definitionRows[0].split(",")[1], "FileName");
    assert.ok(definitionRows.slice(1).every((row) => row.split(",")[1] === "demo"));
    assert.ok(definitionRows.slice(1).every((row) => !row.split(",")[1].endsWith(".funscript")));
    assert.match(fs.readFileSync(definitionsFile, "utf8"), /; D\d+(?:\.\d+)?%; CM[0-5];/u);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("sources with chapters receive one bak.funscript copy", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "generic-backup-"));
  try {
    const file = path.join(root, "demo.funscript");
    const original = JSON.stringify({ metadata: { chapters: [{ name: "old", startTime: "00:00:00.000", endTime: "00:00:10.000" }] }, actions: sampleActions() });
    fs.writeFileSync(file, original);
    processSources(root, { windowS: 5, minimumSectionS: 5, transcripts: "none", definitionsMode: "replace" });
    assert.equal(fs.readFileSync(path.join(root, "demo.bak.funscript"), "utf8"), original);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
