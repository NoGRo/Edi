import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { generateDefinitionsCatalog, main } from "./generate_definitions_catalog.mjs";

test("generates compact D and CM tokens from readable EDI definitions", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "definitions-catalog-"));
  try {
    fs.writeFileSync(path.join(root, "demo.funscript"), JSON.stringify({
      actions: [{ at: 0, pos: 0 }, { at: 1000, pos: 100 }],
    }));
    const definitions = path.join(root, "Definitions.csv");
    fs.writeFileSync(definitions, [
      "Name,FileName,StartTime,EndTime,Type,Loop",
      "Active,demo,00:00:00.000,00:00:01.000,gallery,false",
      "Tail,demo,00:00:00.000,00:00:02.000,gallery,false",
      "",
    ].join("\n"));
    const catalog = path.join(root, "Catalog.csv");
    fs.writeFileSync(catalog, "Alias,Group\nActive,Test\nTail,Test\n");

    const output = generateDefinitionsCatalog({
      definitionsPath: definitions,
      catalogPath: catalog,
      categoryNameColumn: "Alias",
      categoryColumn: "Group",
      tailLabel: "cola",
    });
    assert.match(output, /\*\*Active\*\* — 00:00:01\.000 · V100\/100 · P5-95 · D100% · CM2 · simple\./u);
    assert.match(output, /\*\*Tail\*\*.*cola 00:00:01\.000/u);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("CLI reports missing Definitions path", () => {
  const messages = [];
  assert.equal(main([], { log: (value) => messages.push(value), error: (value) => messages.push(value) }), 1);
  assert.match(messages.join("\n"), /provide exactly one Definitions\.csv path/u);
});
