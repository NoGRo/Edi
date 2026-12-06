/** Generic chapter and EDI Definitions.csv generator for funscript/media sets. */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { analyzeRange, analyzeRawSegments, analyzeWindows, loadFunscript } from "./analyze_funscript.mjs";

const ROLE_LABELS = {
  intro: "intro",
  still: "still",
  low_motion: "low motion",
  steady: "steady",
  build: "build",
  high_motion: "high motion",
  cooldown: "cooldown",
};

const ROLE_KEYS = {
  intro: "Intro",
  still: "Still",
  low_motion: "Low",
  steady: "Steady",
  build: "Build",
  high_motion: "High",
  cooldown: "Cooldown",
};

function clamp(value, min = 0, max = 1) {
  return Math.max(min, Math.min(max, value));
}

function average(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

function quantile(values, q) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (sorted.length - 1) * q;
  const left = Math.floor(at);
  return sorted[left] + ((sorted[left + 1] ?? sorted[left]) - sorted[left]) * (at - left);
}

function rounded(value, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function smooth(values, radius = 1) {
  return values.map((_, index) => average(values.slice(Math.max(0, index - radius), index + radius + 1)));
}

function compactKey(value, fallback) {
  const normalized = value.normalize("NFKD").replace(/[\u0300-\u036f]/gu, "").replace(/[^a-zA-Z0-9]+/gu, " ").trim();
  const words = normalized.split(/\s+/u).filter(Boolean).slice(0, 4);
  const key = words.map((word) => word[0].toUpperCase() + word.slice(1).toLowerCase()).join("").slice(0, 30);
  return key || fallback;
}

function metadataTime(ms) {
  const total = Math.max(0, Math.round(ms));
  const hours = Math.floor(total / 3600000);
  const minutes = Math.floor(total % 3600000 / 60000);
  const seconds = Math.floor(total % 60000 / 1000);
  const millis = total % 1000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(millis).padStart(3, "0")}`;
}

function csv(value) {
  const text = String(value ?? "");
  return /[",\r\n]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') { field += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") { row.push(field); field = ""; }
    else if (char === "\n") { row.push(field.replace(/\r$/u, "")); if (row.some((value) => value !== "")) rows.push(row); row = []; field = ""; }
    else field += char;
  }
  if (field || row.length) { row.push(field.replace(/\r$/u, "")); rows.push(row); }
  return rows;
}

function classifyTranscriptText(text) {
  const value = text.toLowerCase().replace(/[^a-z0-9]+/gu, " ");
  if (/\b(stop|pause|wait|hold on|rest|breathe|relax)\b/u.test(value) && !/\b(don t|dont|do not) stop\b/u.test(value)) return "stop";
  if (/\b(slow|slower|slow down|ease|calm)\b/u.test(value)) return "decelerate";
  if (/\b(faster|speed up|speed it up|full speed|harder|increase|more)\b/u.test(value) || /\b(don t|dont|do not) stop\b/u.test(value)) return "accelerate";
  if (/\b(start|begin|ready|here we go|and we go|next|change|switch|again)\b/u.test(value)) return "transition";
  return null;
}

export function parseTranscriptTsv(text) {
  const lines = String(text).replace(/^\uFEFF/u, "").split(/\r?\n/u).filter(Boolean);
  const result = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (index === 0 && /^start_ms\tend_ms\ttext$/iu.test(lines[index])) continue;
    const [start, end, ...parts] = lines[index].split("\t");
    const startMs = Number(start);
    const endMs = Number(end);
    const cueText = parts.join(" ").trim();
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs || !cueText) continue;
    result.push({ start_ms: Math.round(startMs), end_ms: Math.round(endMs), text: cueText, category: classifyTranscriptText(cueText) });
  }
  return result;
}

function parseSrtTime(value) {
  const match = String(value).trim().match(/^(\d+):(\d{2}):(\d{2})[,.](\d{3})$/u);
  return match ? ((Number(match[1]) * 60 + Number(match[2])) * 60 + Number(match[3])) * 1000 + Number(match[4]) : NaN;
}

export function parseSrt(text) {
  const result = [];
  for (const block of String(text).replace(/^\uFEFF/u, "").trim().split(/\r?\n\s*\r?\n/u)) {
    const lines = block.split(/\r?\n/u);
    const timeIndex = lines.findIndex((line) => line.includes("-->"));
    if (timeIndex < 0) continue;
    const [startText, endText] = lines[timeIndex].split("-->").map((value) => value.trim().split(/\s+/u)[0]);
    const cueText = lines.slice(timeIndex + 1).join(" ").replace(/<[^>]+>/gu, "").trim();
    const startMs = parseSrtTime(startText);
    const endMs = parseSrtTime(endText);
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs && cueText) result.push({ start_ms: startMs, end_ms: endMs, text: cueText, category: classifyTranscriptText(cueText) });
  }
  return result;
}

function discoverFunscripts(source) {
  const resolved = path.resolve(source);
  if (!fs.existsSync(resolved)) throw new Error(`No existe: ${resolved}`);
  if (fs.statSync(resolved).isFile()) return [resolved];
  return fs.readdirSync(resolved, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".funscript") && !entry.name.toLowerCase().endsWith(".bak.funscript"))
    .map((entry) => path.join(resolved, entry.name)).sort();
}

function loadTranscript(file, mode) {
  if (mode === "none") return { file: null, cues: [] };
  const base = path.basename(file, ".funscript");
  const directory = mode === "auto" ? path.dirname(file) : path.resolve(mode);
  const candidates = [path.join(directory, `${base}.transcript.tsv`), path.join(directory, `${base}.srt`)];
  const transcript = candidates.find((candidate) => fs.existsSync(candidate));
  if (!transcript) return { file: null, cues: [] };
  return { file: transcript, cues: transcript.toLowerCase().endsWith(".tsv") ? parseTranscriptTsv(fs.readFileSync(transcript, "utf8")) : parseSrt(fs.readFileSync(transcript, "utf8")) };
}

function classifyWindows(windows) {
  const speeds = smooth(windows.map((window) => window.speed_mm_s.average), 1);
  const q20 = quantile(speeds, 0.20);
  const q50 = quantile(speeds, 0.50);
  const q82 = quantile(speeds, 0.82);
  const scale = Math.max(10, q82 - q20);
  const total = Math.max(1, windows.at(-1).end_ms - windows[0].start_ms);
  return windows.map((window, index) => {
    const previous = average(speeds.slice(Math.max(0, index - 3), index));
    const rise = index ? (speeds[index] - previous) / scale : 0;
    const fall = index ? (previous - speeds[index]) / scale : 0;
    const progress = (window.start_ms + window.end_ms) / 2 / total;
    let role = "steady";
    if (window.movement_duty < 0.12 || speeds[index] < 1) role = "still";
    else if (progress < 0.10 && speeds[index] < q50) role = "intro";
    else if (fall > 0.28) role = "cooldown";
    else if (rise > 0.18) role = "build";
    else if (speeds[index] >= q82) role = "high_motion";
    else if (speeds[index] <= q20) role = "low_motion";
    return { ...window, role, smoothed_speed_mm_s: rounded(speeds[index], 2) };
  });
}

function groupRuns(windows) {
  const groups = [];
  for (const window of windows) {
    if (groups.length && groups.at(-1).role === window.role) groups.at(-1).windows.push(window);
    else groups.push({ role: window.role, windows: [window] });
  }
  return groups;
}

function stabilize(classified, minimumMs) {
  let groups = groupRuns(classified);
  for (let pass = 0; pass < 4; pass += 1) {
    const next = [];
    for (let index = 0; index < groups.length; index += 1) {
      const group = groups[index];
      const duration = group.windows.at(-1).end_ms - group.windows[0].start_ms;
      if (duration >= minimumMs || groups.length === 1) { next.push(group); continue; }
      const before = next.at(-1);
      const after = groups[index + 1];
      if (before && after && before.role === after.role) { before.windows.push(...group.windows, ...after.windows); index += 1; }
      else if (!before && after) after.windows.unshift(...group.windows);
      else if (before) before.windows.push(...group.windows);
      else next.push(group);
    }
    groups = groupRuns(next.flatMap((group) => group.windows.map((window) => ({ ...window, role: group.role }))));
  }
  return groups;
}

function rawStats(segments, startMs, endMs) {
  let duration = 0;
  let moving = 0;
  let distance = 0;
  for (const segment of segments) {
    const overlap = Math.max(0, Math.min(endMs, segment.end_ms) - Math.max(startMs, segment.start_ms));
    if (!overlap) continue;
    duration += overlap;
    distance += segment.speed_mm_s * overlap / 1000;
    if (segment.moving) moving += overlap;
  }
  return { speed: duration ? distance / (duration / 1000) : 0, duty: duration ? moving / duration : 0 };
}

function refineBoundaries(actions, sections, cues, options) {
  if (sections.length < 2) return sections;
  const raw = analyzeRawSegments(actions, 0, actions.at(-1).at, options.strokeMm, options.moveThreshold);
  const speedScale = Math.max(20, quantile(raw.map((segment) => segment.speed_mm_s), 0.85));
  const searchRadius = options.rawSearchS * 1000;
  const context = options.rawContextS * 1000;
  const minimum = options.minimumSectionS * 1000;
  const boundaries = [0];
  for (let index = 0; index < sections.length - 1; index += 1) {
    const target = sections[index].end_ms;
    const lower = Math.max(boundaries.at(-1) + minimum, target - searchRadius);
    const upper = Math.min(sections[index + 1].end_ms - minimum, target + searchRadius);
    const candidates = [...new Set(raw.map((segment) => segment.end_ms).filter((at) => at >= lower && at <= upper))];
    let best = { at: target, score: -Infinity };
    for (const at of candidates) {
      const before = rawStats(raw, Math.max(0, at - context), at);
      const after = rawStats(raw, at, Math.min(actions.at(-1).at, at + context));
      const change = Math.abs(after.speed - before.speed) / speedScale;
      const duty = Math.abs(after.duty - before.duty);
      const transcript = cues.reduce((score, cue) => {
        const distance = Math.min(Math.abs(at - cue.start_ms), Math.abs(at - cue.end_ms));
        const weight = cue.category ? 1 : 0.25;
        return Math.max(score, weight * Math.exp(-distance / 2500));
      }, 0);
      const proximity = Math.abs(at - target) / searchRadius;
      const score = change * 0.64 + duty * 0.14 + transcript * 0.18 - proximity * 0.12;
      if (score > best.score) best = { at, score };
    }
    boundaries.push(best.at);
  }
  boundaries.push(actions.at(-1).at);
  return sections.map((section, index) => ({ ...analyzeRange(actions, boundaries[index], boundaries[index + 1], options.strokeMm, options.moveThreshold), role: section.role, boundary_precision: "raw-action" }));
}

function applyTranscriptRoles(sections, cues) {
  const middle = quantile(sections.map((section) => section.speed_mm_s.average), 0.5);
  return sections.map((section) => {
    const matching = cues.filter((cue) => cue.end_ms >= section.start_ms - 1000 && cue.start_ms <= section.end_ms + 1000);
    const categories = new Set(matching.map((cue) => cue.category).filter(Boolean));
    let role = section.role;
    if (categories.has("stop") && section.movement_duty < 0.5) role = "still";
    else if (categories.has("decelerate") && section.speed_mm_s.average <= middle) role = "cooldown";
    else if (categories.has("accelerate") && !["high_motion", "still"].includes(role)) role = "build";
    return { ...section, role, transcript_signals: [...categories], transcript_excerpt: matching.slice(0, 3).map((cue) => cue.text) };
  });
}

export function sectionActions(actions, cues = [], userOptions = {}) {
  const options = { windowS: 5, strokeMm: 100, moveThreshold: 5, minimumSectionS: 12, rawSearchS: 12, rawContextS: 4, ...userOptions };
  const windows = analyzeWindows(actions, 0, actions.at(-1).at, options.windowS, options.strokeMm, options.moveThreshold);
  const groups = stabilize(classifyWindows(windows), Math.max(options.minimumSectionS * 1000, options.windowS * 2000));
  const coarse = groups.map((group) => ({ ...analyzeRange(actions, group.windows[0].start_ms, group.windows.at(-1).end_ms, options.strokeMm, options.moveThreshold), role: group.role }));
  return applyTranscriptRoles(refineBoundaries(actions, coarse, cues, options), cues);
}

function description(section) {
  const signals = section.transcript_signals.length ? `; speech ${section.transcript_signals.join("/")}` : "";
  return `${ROLE_LABELS[section.role]}; P05-95 ${section.position.p05}-${section.position.p95}; Vavg ${section.speed_mm_s.average}, V95 ${section.speed_mm_s.p95} mm/s; D${rounded(section.movement_duty * 100, 1)}%; ${section.mechanical_load.code}; ${section.pattern}${signals}.`;
}

function existingDefinitionRows(file, sourceNames, mode) {
  if (mode === "replace" || !fs.existsSync(file)) return [];
  const rows = parseCsv(fs.readFileSync(file, "utf8"));
  if (!rows.length) return [];
  const header = rows[0].map((value) => value.toLowerCase());
  const fileIndex = header.indexOf("filename");
  if (fileIndex < 0) return [];
  return rows.slice(1).filter((row) => !sourceNames.has(String(row[fileIndex] || "").toLowerCase().replace(/\.funscript$/u, "")));
}

export function processSources(source, options = {}) {
  const files = discoverFunscripts(source);
  if (!files.length) throw new Error("No se encontraron .funscript");
  const outputDirectory = fs.statSync(path.resolve(source)).isDirectory() ? path.resolve(source) : path.dirname(path.resolve(source));
  const definitionsFile = path.join(outputDirectory, options.definitionsName || "Definitions.csv");
  const sourceNames = new Set(files.map((file) => path.basename(file, ".funscript").toLowerCase()));
  const rows = existingDefinitionRows(definitionsFile, sourceNames, options.definitionsMode || "merge");
  const generated = [];
  for (let fileIndex = 0; fileIndex < files.length; fileIndex += 1) {
    const file = files[fileIndex];
    const { raw, actions } = loadFunscript(file);
    const transcript = loadTranscript(file, options.transcripts || "auto");
    const sections = sectionActions(actions, transcript.cues, options);
    const sourceKey = compactKey(path.basename(file, ".funscript"), `Script${fileIndex + 1}`);
    const chapters = sections.map((section, sectionIndex) => {
      const name = `${sourceKey}S${String(sectionIndex + 1).padStart(2, "0")}${ROLE_KEYS[section.role]}`;
      rows.push([name, path.basename(file, ".funscript"), section.start_ms, Math.max(section.start_ms, section.end_ms - 1), "gallery", "true", description(section)]);
      return { name, startTime: metadataTime(section.start_ms), endTime: metadataTime(section.end_ms) };
    });
    const metadata = raw.metadata && typeof raw.metadata === "object" && !Array.isArray(raw.metadata) ? raw.metadata : {};
    const hadChapters = Array.isArray(metadata.chapters) && metadata.chapters.length > 0;
    let backup = null;
    if (!options.dryRun) {
      if (hadChapters) {
        backup = path.join(path.dirname(file), `${path.basename(file, ".funscript")}.bak.funscript`);
        if (!fs.existsSync(backup)) fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
      }
      raw.metadata = { ...metadata, chapters };
      fs.writeFileSync(file, `${JSON.stringify(raw)}\n`, "utf8");
    }
    generated.push({ file, sections: sections.length, transcript: transcript.file, had_chapters: hadChapters, backup });
  }
  if (!options.dryRun) {
    const header = ["Name", "FileName", "StartTime", "EndTime", "Type", "Loop", "Description"];
    fs.writeFileSync(definitionsFile, `${[header, ...rows].map((row) => row.map(csv).join(",")).join("\n")}\n`, "utf8");
  }
  return { definitions: definitionsFile, generated, entries: rows.length, dry_run: Boolean(options.dryRun) };
}

function usage() {
  return "Usage: node section_funscript_media.mjs <file-or-directory> [--transcripts auto|none|DIR] [--window 5] [--minimum-section 12] [--stroke-mm 100] [--definitions-mode merge|replace] [--dry-run]";
}

export function main(argv = process.argv.slice(2), io = console) {
  try {
    const parsed = parseArgs({ args: argv, allowPositionals: true, strict: true, options: {
      transcripts: { type: "string", default: "auto" }, window: { type: "string", default: "5" }, "minimum-section": { type: "string", default: "12" }, "stroke-mm": { type: "string", default: "100" }, "move-threshold": { type: "string", default: "5" }, "definitions-mode": { type: "string", default: "merge" }, "definitions-name": { type: "string", default: "Definitions.csv" }, "dry-run": { type: "boolean", default: false }, help: { type: "boolean", short: "h", default: false },
    } });
    if (parsed.values.help) { io.log(usage()); return 0; }
    if (parsed.positionals.length !== 1) throw new Error("Indicá un archivo o directorio");
    const options = { transcripts: parsed.values.transcripts, windowS: Number(parsed.values.window), minimumSectionS: Number(parsed.values["minimum-section"]), strokeMm: Number(parsed.values["stroke-mm"]), moveThreshold: Number(parsed.values["move-threshold"]), definitionsMode: parsed.values["definitions-mode"], definitionsName: parsed.values["definitions-name"], dryRun: parsed.values["dry-run"] };
    if (!(options.windowS > 0) || !(options.minimumSectionS > 0) || !(options.strokeMm > 0) || !(options.moveThreshold >= 0)) throw new Error("Parámetros numéricos inválidos");
    if (!["merge", "replace"].includes(options.definitionsMode)) throw new Error("--definitions-mode debe ser merge o replace");
    const result = processSources(parsed.positionals[0], options);
    io.log(JSON.stringify(result));
    return 0;
  } catch (error) {
    io.error(`${usage()}\n\nerror: ${error.message}`);
    return 2;
  }
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirect) process.exitCode = main();
