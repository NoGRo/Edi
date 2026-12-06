#!/usr/bin/env node
/** Generate a compact per-entry Markdown catalog from EDI Definitions.csv. */

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

import {
  AnalysisError,
  analyzeRange,
  loadFunscript,
  parseCsv,
  readDefinitions,
  resolveScriptPath,
} from "./analyze_funscript.mjs";

function fmtMs(value) {
  const milliseconds = Math.max(0, Math.round(value));
  const hours = Math.floor(milliseconds / 3_600_000);
  const minutes = Math.floor((milliseconds % 3_600_000) / 60_000);
  const seconds = Math.floor((milliseconds % 60_000) / 1000);
  const remainder = milliseconds % 1000;
  return [
    String(hours).padStart(2, "0"),
    String(minutes).padStart(2, "0"),
    `${String(seconds).padStart(2, "0")}.${String(remainder).padStart(3, "0")}`,
  ].join(":");
}

function rounded(value) {
  return Math.round(Number(value));
}

export function generateDefinitionsCatalog({
  definitionsPath,
  catalogPath = null,
  categoryNameColumn = "Name",
  categoryColumn = "Category",
  categoryOrder = [],
  title = "Resumen compacto de Definitions",
  tailLabel = "tail without actions",
}) {
  const resolvedDefinitions = path.resolve(definitionsPath);
  const definitions = readDefinitions(resolvedDefinitions);
  let categoryByName = new Map();
  if (catalogPath) {
    const catalog = parseCsv(fs.readFileSync(path.resolve(catalogPath), "utf8"));
    categoryByName = new Map(catalog.map((entry) => [entry[categoryNameColumn], entry[categoryColumn]]));
  }

  const sources = new Map();
  const entries = definitions.map((definition) => {
    const file = resolveScriptPath(path.dirname(resolvedDefinitions), definition.filename);
    if (!sources.has(file)) sources.set(file, loadFunscript(file));
    const { actions } = sources.get(file);
    const sourceEndMs = actions.at(-1).at;
    const requestedEndMs = definition.end_ms ?? sourceEndMs;
    const analyzedEndMs = Math.min(requestedEndMs, sourceEndMs);
    if (analyzedEndMs <= definition.start_ms) {
      throw new AnalysisError(`${definition.name} begins after the final action in ${path.basename(file)}`);
    }
    return {
      ...definition,
      category: categoryByName.get(definition.name) || "Definitions",
      duration_ms: requestedEndMs - definition.start_ms,
      tail_ms: Math.max(0, requestedEndMs - analyzedEndMs),
      source_label: path.basename(file, ".funscript"),
      summary: analyzeRange(actions, definition.start_ms, analyzedEndMs, 100, 5),
    };
  });

  const discoveredCategories = [...new Set(entries.map((entry) => entry.category))];
  const categories = [
    ...categoryOrder.filter((category) => discoveredCategories.includes(category)),
    ...discoveredCategories.filter((category) => !categoryOrder.includes(category)),
  ];
  const lines = [
    `## ${title}`,
    "",
    "`Vx/y` = Vavg/V95 mm/s · `Pa-b` = P05-P95 · `Dn%` = duty · `CMn` = carga mecánica.",
    "",
    "`CM0` reposo/casi inmóvil · `CM1` muy baja · `CM2` moderada · `CM3` media · `CM4` alta · `CM5` muy alta. `CM` resume el comando, no una respuesta corporal.",
    "",
  ];

  for (const category of categories) {
    const categoryEntries = entries.filter((entry) => entry.category === category);
    lines.push(`### ${category} (${categoryEntries.length})`, "");
    for (const source of [...new Set(categoryEntries.map((entry) => entry.source_label))]) {
      lines.push(`#### ${source}`, "");
      for (const entry of categoryEntries.filter((candidate) => candidate.source_label === source)) {
        const metric = entry.summary;
        const tail = entry.tail_ms > 0 ? ` · ${tailLabel} ${fmtMs(entry.tail_ms)}` : "";
        lines.push(
          `- **${entry.name}** — ${fmtMs(entry.duration_ms)} · `
          + `V${rounded(metric.speed_mm_s.average)}/${rounded(metric.speed_mm_s.p95)} · `
          + `P${rounded(metric.position.p05)}-${rounded(metric.position.p95)} · `
          + `D${rounded(metric.movement_duty * 100)}% · ${metric.mechanical_load.code} · `
          + `${metric.pattern}${tail}.`,
        );
      }
      lines.push("");
    }
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

function usage() {
  return "Usage: node generate_definitions_catalog.mjs Definitions.csv [options]\n"
    + "  --catalog FILE                  Optional metadata/category CSV\n"
    + "  --category-name-column NAME    Alias column in catalog (default: Name)\n"
    + "  --category-column NAME         Category column in catalog (default: Category)\n"
    + "  --category-order A,B,C         Preferred category order\n"
    + "  --title TEXT                    Markdown section title\n"
    + "  --tail-label TEXT               Label for definition time after final action\n"
    + "  --output FILE                   Write Markdown instead of stdout";
}

export function run(argv = process.argv.slice(2)) {
  const parsed = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      catalog: { type: "string" },
      "category-name-column": { type: "string", default: "Name" },
      "category-column": { type: "string", default: "Category" },
      "category-order": { type: "string", default: "" },
      title: { type: "string", default: "Resumen compacto de Definitions" },
      "tail-label": { type: "string", default: "tail without actions" },
      output: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (parsed.values.help) return { code: 0, output: usage() };
  if (parsed.positionals.length !== 1) throw new AnalysisError("provide exactly one Definitions.csv path");
  const output = generateDefinitionsCatalog({
    definitionsPath: parsed.positionals[0],
    catalogPath: parsed.values.catalog,
    categoryNameColumn: parsed.values["category-name-column"],
    categoryColumn: parsed.values["category-column"],
    categoryOrder: parsed.values["category-order"].split(",").map((value) => value.trim()).filter(Boolean),
    title: parsed.values.title,
    tailLabel: parsed.values["tail-label"],
  });
  if (parsed.values.output) {
    const outputPath = path.resolve(parsed.values.output);
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, output, "utf8");
    return { code: 0, output: "" };
  }
  return { code: 0, output: output.trimEnd() };
}

export function main(argv = process.argv.slice(2), io = console) {
  try {
    const result = run(argv);
    if (result.output) io.log(result.output);
    return result.code;
  } catch (error) {
    io.error(`${usage()}\n\nerror: ${error?.message || error}`);
    return 1;
  }
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) process.exitCode = main();
