#!/usr/bin/env node
/** Token-friendly .funscript and EDI Definitions.csv motion analyzer. */

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

export const SCHEMA = "funscript-analysis/1";

export class AnalysisError extends Error {}

function numeric(value, label) {
  const result = Number(value);
  if ((value === null || value === "" || typeof value === "boolean") || !Number.isFinite(result)) {
    throw new AnalysisError(`${label} is not numeric: ${JSON.stringify(value)}`);
  }
  return result;
}

export function parseTimeSeconds(value) {
  const text = String(value).trim();
  if (!text) throw new AnalysisError("time cannot be empty");
  let result;
  if (!text.includes(":")) {
    result = numeric(text, "time");
  } else {
    const parts = text.split(":");
    if (parts.length > 3) throw new AnalysisError(`invalid timecode: ${text}`);
    result = parts.reduce((total, part) => total * 60 + numeric(part, "timecode component"), 0);
  }
  if (result < 0) throw new AnalysisError("time cannot be negative");
  return result;
}

function parseMetadataTimeMs(value) {
  return typeof value === "number" ? numeric(value, "metadata time") : parseTimeSeconds(value) * 1000;
}

export function fmtTime(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return [hours, minutes, seconds].map((part) => String(part).padStart(2, "0")).join(":");
}

function fmtNum(value, digits = 1) {
  const places = Math.abs(value) >= 1000 ? 0 : digits;
  return bankersRound(value, places).toFixed(places).replace(/\.0+$|(?<=\.[0-9]*?)0+$/u, "").replace(/\.$/u, "");
}

function rounded(value, digits = 0) {
  return bankersRound(value, digits);
}

function bankersRound(value, digits = 0) {
  if (!Number.isFinite(value) || digits < 0 || !Number.isInteger(digits)) return value;
  const negative = value < 0;
  const absolute = Math.abs(value);
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, absolute, false);
  const bits = view.getBigUint64(0, false);
  const exponentBits = Number((bits >> 52n) & 0x7ffn);
  const fractionBits = bits & ((1n << 52n) - 1n);
  const mantissa = exponentBits === 0 ? fractionBits : (1n << 52n) + fractionBits;
  const exponent = exponentBits === 0 ? -1074 : exponentBits - 1023 - 52;
  const decimalFactor = 10n ** BigInt(digits);
  let numerator = mantissa * decimalFactor;
  let denominator = 1n;
  if (exponent >= 0) numerator <<= BigInt(exponent);
  else denominator <<= BigInt(-exponent);
  let integer = numerator / denominator;
  const remainder = numerator % denominator;
  const comparison = remainder * 2n - denominator;
  if (comparison > 0n || (comparison === 0n && integer % 2n !== 0n)) integer += 1n;
  const result = Number(integer) / Number(decimalFactor);
  return negative ? -result : result;
}

function percentile(values, q) {
  if (!values.length) return 0;
  const ordered = [...values].sort((a, b) => a - b);
  const index = (ordered.length - 1) * q;
  const low = Math.floor(index);
  const high = Math.ceil(index);
  if (low === high) return ordered[low];
  const fraction = index - low;
  return ordered[low] * (1 - fraction) + ordered[high] * fraction;
}

function weightedPercentile(items, q) {
  const positive = items.filter(([, weight]) => weight > 0).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (!positive.length) return 0;
  const target = compensatedSum(positive.map(([, weight]) => weight)) * q;
  let seen = 0;
  for (const [value, weight] of positive) {
    seen += weight;
    if (seen >= target) return value;
  }
  return positive.at(-1)[0];
}

function compensatedSum(values) {
  let sum = 0;
  let compensation = 0;
  for (const value of values) {
    const next = sum + value;
    compensation += Math.abs(sum) >= Math.abs(value) ? (sum - next) + value : (value - next) + sum;
    sum = next;
  }
  return sum + compensation;
}

function coefficientOfVariation(values) {
  if (values.length < 2) return 0;
  const mean = values.reduce((total, value) => total + value, 0) / values.length;
  if (mean <= 1e-9) return 0;
  const variance = values.reduce((total, value) => total + (value - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance) / mean;
}

export function normalizeActions(rawActions) {
  if (!Array.isArray(rawActions) || !rawActions.length) throw new AnalysisError("funscript has no actions");
  const parsed = [];
  const warnings = [];
  let invalid = 0;
  let outOfOrder = false;
  let previousAt = -Infinity;
  rawActions.forEach((raw, index) => {
    try {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new AnalysisError("action is not an object");
      const at = numeric(raw.at, `actions[${index}].at`);
      let pos = numeric(raw.pos, `actions[${index}].pos`);
      if (at < 0) throw new AnalysisError("negative timestamp");
      if (pos < 0 || pos > 100) {
        warnings.push(`action ${index} position ${fmtNum(pos)} is outside 0..100; clamped`);
        pos = Math.min(100, Math.max(0, pos));
      }
      if (at < previousAt) outOfOrder = true;
      previousAt = at;
      parsed.push([at, index, pos]);
    } catch (error) {
      if (!(error instanceof AnalysisError)) throw error;
      invalid += 1;
    }
  });
  if (!parsed.length) throw new AnalysisError("funscript has no valid actions");
  if (invalid) warnings.push(`skipped ${invalid} invalid actions`);
  if (outOfOrder) warnings.push("actions were not chronological; sorted by timestamp");
  parsed.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const byTime = new Map();
  let duplicates = 0;
  for (const [at, , pos] of parsed) {
    if (byTime.has(at)) duplicates += 1;
    byTime.set(at, pos);
  }
  if (duplicates) warnings.push(`collapsed ${duplicates} duplicate timestamps using the last action`);
  const actions = [...byTime.entries()].sort((a, b) => a[0] - b[0]).map(([at, pos]) => ({ at, pos }));
  if (actions[0].at > 0) actions.unshift({ at: 0, pos: actions[0].pos });
  return { actions, warnings, actionCount: parsed.length - duplicates };
}

export function loadFunscript(file) {
  const resolved = path.resolve(file);
  let raw;
  try {
    const text = fs.readFileSync(resolved, "utf8").replace(/^\uFEFF/u, "");
    raw = JSON.parse(text);
  } catch (error) {
    throw new AnalysisError(`cannot read ${resolved}: ${error.message}`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new AnalysisError(`${resolved} is not a JSON object`);
  }
  const normalized = normalizeActions(raw.actions);
  const { actions, warnings, actionCount } = normalized;
  const metadata = raw.metadata && typeof raw.metadata === "object" && !Array.isArray(raw.metadata) ? raw.metadata : {};
  if (metadata.duration !== undefined && metadata.duration !== null) {
    try {
      const declaredMs = numeric(metadata.duration, "metadata.duration") * 1000;
      const delta = Math.abs(declaredMs - actions.at(-1).at);
      if (delta > Math.max(1000, actions.at(-1).at * 0.01)) {
        warnings.push(`metadata duration differs from action timeline by ${fmtNum(delta / 1000)}s`);
      }
    } catch (error) {
      if (!(error instanceof AnalysisError)) throw error;
      warnings.push(error.message);
    }
  }
  const chapters = chapterRows(raw);
  if (chapters.length) {
    const coverageEnd = Math.max(...chapters.map((chapter) => chapter.end_ms));
    if (actions.at(-1).at - coverageEnd > Math.max(1000, actions.at(-1).at * 0.01)) {
      warnings.push(`chapters cover only ${fmtNum(coverageEnd / actions.at(-1).at * 100)}% of the action timeline`);
    }
  }
  return { raw, actions, warnings, actionCount };
}

function upperBound(values, target) {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (values[middle] <= target) low = middle + 1;
    else high = middle;
  }
  return low;
}

function interpolate(actions, atMs, times = actions.map((action) => action.at)) {
  const index = upperBound(times, atMs);
  if (index <= 0) return actions[0].pos;
  if (index >= actions.length) return actions.at(-1).pos;
  const left = actions[index - 1];
  const right = actions[index];
  if (right.at <= left.at) return right.pos;
  const fraction = (atMs - left.at) / (right.at - left.at);
  return left.pos + (right.pos - left.pos) * fraction;
}

function speedAt(actions, atMs, strokeMm, times = actions.map((action) => action.at)) {
  const index = upperBound(times, atMs);
  if (index <= 0 || index >= actions.length) return 0;
  const left = actions[index - 1];
  const right = actions[index];
  const duration = (right.at - left.at) / 1000;
  return duration > 0 ? Math.abs(right.pos - left.pos) / 100 * strokeMm / duration : 0;
}

function clippedActions(actions, startMs, endMs, times = actions.map((action) => action.at)) {
  const points = [{ at: startMs, pos: interpolate(actions, startMs, times) }];
  points.push(...actions.filter((action) => startMs < action.at && action.at < endMs));
  if (endMs > startMs) points.push({ at: endMs, pos: interpolate(actions, endMs, times) });
  return points;
}

function motionTurns(points) {
  if (points.length < 2) return { amplitudes: [], intervals: [], reversals: 0 };
  const turns = [points[0]];
  let lastSign = 0;
  let reversals = 0;
  for (let index = 1; index < points.length; index += 1) {
    const delta = points[index].pos - points[index - 1].pos;
    const sign = delta > 1e-9 ? 1 : delta < -1e-9 ? -1 : 0;
    if (sign && lastSign && sign !== lastSign) {
      turns.push(points[index - 1]);
      reversals += 1;
    }
    if (sign) lastSign = sign;
  }
  turns.push(points.at(-1));
  const amplitudes = [];
  const intervals = [];
  for (let index = 1; index < turns.length; index += 1) {
    const left = turns[index - 1];
    const right = turns[index];
    const amplitude = Math.abs(right.pos - left.pos);
    if (amplitude > 1e-9) amplitudes.push(amplitude);
    if (right.at > left.at) intervals.push((right.at - left.at) / 1000);
  }
  return { amplitudes, intervals, reversals };
}

function positionZone(p05, p95) {
  if (p95 - p05 >= 65) return "broad";
  const center = (p05 + p95) / 2;
  if (center < 20) return "lower";
  if (center < 40) return "lower-mid";
  if (center < 60) return "middle";
  if (center < 80) return "upper-mid";
  return "upper";
}

function median(values) {
  if (!values.length) return 0;
  const ordered = [...values].sort((a, b) => a - b);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
}

function patternMetrics(amplitudes, intervals, reversals, durationS, averageSpeed, p95Speed, duty) {
  const amplitudeCv = coefficientOfVariation(amplitudes);
  const intervalCv = coefficientOfVariation(intervals);
  const reversalRate = durationS > 0 ? reversals / durationS : 0;
  const shortShare = amplitudes.length ? amplitudes.filter((value) => value <= 15).length / amplitudes.length : 0;
  const largeShare = amplitudes.length ? amplitudes.filter((value) => value >= 60).length / amplitudes.length : 0;
  const mixedScale = shortShare >= 0.2 && largeShare >= 0.1 ? 1 : 0;
  let complexity = Math.round(100 * (
    0.28 * Math.min(1, amplitudeCv)
    + 0.28 * Math.min(1, intervalCv)
    + 0.24 * mixedScale
    + 0.20 * Math.min(1, reversalRate / 3)
  ));
  const medianAmplitude = median(amplitudes);
  let pattern;
  if (duty < 0.01 || averageSpeed < 0.5) {
    pattern = "still";
    complexity = 0;
  } else if (medianAmplitude <= 10 && shortShare >= 0.75 && largeShare < 0.10 && reversalRate >= 3 && p95Speed >= 100) {
    pattern = "vibration";
  } else if (amplitudes.length < 3) {
    pattern = "simple";
  } else if (amplitudeCv <= 0.20 && intervalCv <= 0.20) {
    pattern = "regular";
  } else if (complexity >= 55 || mixedScale) {
    pattern = "textured";
  } else {
    pattern = "mixed";
  }
  return {
    complexity,
    pattern,
    detail: {
      reversals_per_s: rounded(reversalRate, 3),
      median_stroke_pos: rounded(medianAmplitude, 2),
      stroke_amplitude_cv: rounded(amplitudeCv, 3),
      stroke_interval_cv: rounded(intervalCv, 3),
      short_stroke_share: rounded(shortShare, 3),
      large_stroke_share: rounded(largeShare, 3),
    },
  };
}

export function analyzeRange(actions, startMs, endMs, strokeMm, moveThreshold) {
  const times = actions.map((action) => action.at);
  const points = clippedActions(actions, startMs, endMs, times);
  const durationS = Math.max(0, (endMs - startMs) / 1000);
  const speeds = [];
  let distance = 0;
  let movingTime = 0;
  for (let index = 1; index < points.length; index += 1) {
    const left = points[index - 1];
    const right = points[index];
    const elapsed = (right.at - left.at) / 1000;
    if (elapsed <= 0) continue;
    const speed = Math.abs(right.pos - left.pos) / 100 * strokeMm / elapsed;
    speeds.push([speed, elapsed]);
    distance += speed * elapsed;
    if (speed >= moveThreshold) movingTime += elapsed;
  }
  const averageSpeed = durationS > 0 ? distance / durationS : 0;
  const movingAverage = movingTime > 0 ? distance / movingTime : 0;
  const duty = durationS > 0 ? movingTime / durationS : 0;
  const sampleCount = durationS ? Math.max(2, Math.min(401, Math.floor(durationS * 4) + 1)) : 1;
  const samples = Array.from({ length: sampleCount }, (_, index) => (
    interpolate(actions, startMs + (endMs - startMs) * index / Math.max(1, sampleCount - 1), times)
  ));
  const p05 = percentile(samples, 0.05);
  const p95 = percentile(samples, 0.95);
  const turns = motionTurns(points);
  const p95Speed = weightedPercentile(speeds, 0.95);
  const pattern = patternMetrics(
    turns.amplitudes, turns.intervals, turns.reversals, durationS, averageSpeed, p95Speed, duty,
  );
  const mechanicalLoad = mechanicalLoadLevel(averageSpeed, duty);
  return {
    start_ms: Math.round(startMs),
    end_ms: Math.round(endMs),
    duration_s: rounded(durationS, 3),
    position: {
      p05: rounded(p05, 2),
      p95: rounded(p95, 2),
      min: rounded(points.length ? Math.min(...points.map((point) => point.pos)) : 0, 2),
      max: rounded(points.length ? Math.max(...points.map((point) => point.pos)) : 0, 2),
      mean: samples.length ? rounded(samples.reduce((total, value) => total + value, 0) / samples.length, 2) : 0,
      zone: positionZone(p05, p95),
    },
    speed_mm_s: {
      average: rounded(averageSpeed, 2),
      moving_average: rounded(movingAverage, 2),
      p50: rounded(weightedPercentile(speeds, 0.50), 2),
      p95: rounded(p95Speed, 2),
      max: rounded(speeds.length ? Math.max(...speeds.map(([speed]) => speed)) : 0, 2),
    },
    distance_mm: rounded(distance, 2),
    movement_duty: rounded(duty, 4),
    mechanical_load: mechanicalLoad,
    complexity: pattern.complexity,
    pattern: pattern.pattern,
    pattern_detail: pattern.detail,
  };
}

export function mechanicalLoadLevel(averageSpeed, movementDuty) {
  const speed = numeric(averageSpeed, "average speed");
  const duty = numeric(movementDuty, "movement duty");
  if (duty < 0.05 && speed < 5) return { code: "CM0", level: 0, label: "rest or near-still" };
  if (speed < 75) return { code: "CM1", level: 1, label: "very low mechanical load" };
  if (speed < 150) return { code: "CM2", level: 2, label: "moderate mechanical load" };
  if (speed < 250) return { code: "CM3", level: 3, label: "medium mechanical load" };
  if (speed < 350) return { code: "CM4", level: 4, label: "high mechanical load" };
  return { code: "CM5", level: 5, label: "very high mechanical load" };
}

function chapterRows(raw) {
  const metadata = raw.metadata && typeof raw.metadata === "object" && !Array.isArray(raw.metadata) ? raw.metadata : {};
  const rows = Array.isArray(metadata.chapters) ? metadata.chapters : [];
  const result = [];
  rows.forEach((row, index) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) return;
    try {
      const start = parseMetadataTimeMs(row.startTime);
      const end = parseMetadataTimeMs(row.endTime);
      if (end > start) result.push({ name: String(row.name || `chapter-${index + 1}`), start_ms: start, end_ms: end });
    } catch (error) {
      if (!(error instanceof AnalysisError)) throw error;
    }
  });
  return result;
}

export function resolveScriptPath(base, filename) {
  const candidate = path.resolve(base, filename.trim());
  const attempts = path.extname(candidate) ? [candidate] : [`${candidate}.funscript`, candidate];
  return path.resolve(attempts.find((attempt) => fs.existsSync(attempt) && fs.statSync(attempt).isFile()) || attempts[0]);
}

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  const source = text.replace(/^\uFEFF/u, "");
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (quoted) {
      if (character === '"' && source[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') quoted = false;
      else field += character;
    } else if (character === '"') quoted = true;
    else if (character === ",") {
      row.push(field);
      field = "";
    } else if (character === "\n") {
      row.push(field.replace(/\r$/u, ""));
      rows.push(row);
      row = [];
      field = "";
    } else field += character;
  }
  if (field || row.length) {
    row.push(field.replace(/\r$/u, ""));
    rows.push(row);
  }
  const nonEmpty = rows.filter((values) => values.some((value) => value !== ""));
  if (!nonEmpty.length) return [];
  const headers = nonEmpty[0];
  return nonEmpty.slice(1).map((values) => Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""])));
}

function definitionTimeMs(value, label) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  return text.includes(":") ? parseTimeSeconds(text) * 1000 : numeric(text, label);
}

export function readDefinitions(file) {
  let rows;
  try {
    rows = parseCsv(fs.readFileSync(file, "utf8"));
  } catch (error) {
    throw new AnalysisError(`cannot read definitions ${file}: ${error.message}`);
  }
  if (!rows.length) throw new AnalysisError(`definitions file is empty: ${file}`);
  return rows.map((row, offset) => {
    const lower = Object.fromEntries(Object.entries(row).map(([key, value]) => [key.trim().toLowerCase(), value]));
    try {
      const name = String(lower.name || "").trim();
      const filename = String(lower.filename || "").trim();
      if (!name || !filename) throw new AnalysisError("Name and FileName are required");
      const start = definitionTimeMs(lower.starttime ?? 0, `Definitions row ${offset + 2} StartTime`);
      const endRaw = lower.endtime;
      const end = definitionTimeMs(endRaw, `Definitions row ${offset + 2} EndTime`);
      if (start < 0 || (end !== null && end <= start)) throw new AnalysisError("invalid StartTime/EndTime");
      return {
        name,
        filename,
        start_ms: start,
        end_ms: end,
        type: String(lower.type || ""),
        loop: ["true", "1", "yes"].includes(String(lower.loop || "").toLowerCase()),
      };
    } catch (error) {
      if (!(error instanceof AnalysisError)) throw error;
      throw new AnalysisError(`invalid ${path.basename(file)} row ${offset + 2}: ${error.message}`);
    }
  });
}

export function resolveEntry(definitions, entry) {
  const resolvedDefinitions = path.resolve(definitions);
  const rows = readDefinitions(resolvedDefinitions);
  const wanted = entry.toLocaleLowerCase();
  const direct = rows.filter((row) => row.name.toLocaleLowerCase() === wanted);
  if (direct.length > 1) throw new AnalysisError(`definition name is ambiguous: ${entry}`);
  if (direct.length) {
    const row = direct[0];
    const file = resolveScriptPath(path.dirname(resolvedDefinitions), row.filename);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      throw new AnalysisError(`definition ${entry} points to missing file: ${file}`);
    }
    const { actions } = loadFunscript(file);
    const end = Math.min(row.end_ms ?? actions.at(-1).at, actions.at(-1).at);
    return { file, start_ms: row.start_ms, end_ms: end, name: row.name, source: "definition", definition_file: resolvedDefinitions };
  }
  const chapterMatches = [];
  const seenFiles = new Set();
  for (const row of rows) {
    const file = resolveScriptPath(path.dirname(resolvedDefinitions), row.filename);
    if (seenFiles.has(file) || !fs.existsSync(file) || !fs.statSync(file).isFile()) continue;
    seenFiles.add(file);
    const { raw, actions } = loadFunscript(file);
    chapterRows(raw).filter((chapter) => chapter.name.toLocaleLowerCase() === wanted).forEach((chapter) => {
      chapterMatches.push({
        file,
        start_ms: Math.max(0, chapter.start_ms),
        end_ms: Math.min(actions.at(-1).at, chapter.end_ms),
        name: chapter.name,
        source: "chapter",
        definition_file: resolvedDefinitions,
      });
    });
  }
  if (!chapterMatches.length) {
    throw new AnalysisError(`entry ${JSON.stringify(entry)} not found; definitions include: ${rows.slice(0, 12).map((row) => row.name).join(", ")}`);
  }
  if (chapterMatches.length > 1) {
    throw new AnalysisError(`chapter ${JSON.stringify(entry)} is ambiguous across: ${chapterMatches.map((match) => path.basename(match.file)).join(", ")}`);
  }
  return chapterMatches[0];
}

function resolveChapterInFile(file, entry) {
  const resolved = path.resolve(file);
  const { raw, actions } = loadFunscript(resolved);
  const matches = chapterRows(raw).filter((chapter) => chapter.name.toLocaleLowerCase() === entry.toLocaleLowerCase());
  if (matches.length !== 1) throw new AnalysisError(`chapter ${JSON.stringify(entry)} was not found uniquely in ${path.basename(resolved)}`);
  const chapter = matches[0];
  return {
    file: resolved,
    start_ms: chapter.start_ms,
    end_ms: Math.min(chapter.end_ms, actions.at(-1).at),
    name: chapter.name,
    source: "chapter",
    definition_file: null,
  };
}

function walkFunscripts(directory) {
  const found = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) found.push(...walkFunscripts(file));
    else if (entry.isFile() && path.extname(entry.name).toLowerCase() === ".funscript") found.push(file);
  }
  return found.sort();
}

function discoverInputs(items) {
  const found = [];
  for (const item of items) {
    const hasGlob = /[*?\[]/u.test(item);
    const expanded = hasGlob ? fs.globSync(item) : (fs.existsSync(item) ? [item] : []);
    const candidates = expanded.length ? expanded : [item];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) found.push(...walkFunscripts(candidate));
      else if (fs.existsSync(candidate) && fs.statSync(candidate).isFile() && path.extname(candidate).toLowerCase() === ".funscript") found.push(candidate);
      else if (!fs.existsSync(candidate)) throw new AnalysisError(`input does not exist: ${candidate}`);
    }
  }
  return [...new Set(found.map((file) => path.resolve(file)))];
}

function applyRelativeScope(selection, options) {
  const baseStart = selection.start_ms;
  const baseEnd = selection.end_ms;
  let point = null;
  let start;
  let end;
  if (options.at !== undefined || options.seekMs !== undefined) {
    const relative = options.at !== undefined ? parseTimeSeconds(options.at) * 1000 : options.seekMs;
    point = baseStart + relative;
    if (point < baseStart || point > baseEnd) {
      throw new AnalysisError(`requested point falls outside ${selection.name} (${fmtTime(baseEnd - baseStart)})`);
    }
    const span = parseTimeSeconds(options.span) * 1000;
    if (span <= 0) throw new AnalysisError("--span must be positive");
    start = Math.max(baseStart, point - span / 2);
    end = Math.min(baseEnd, point + span / 2);
  } else {
    start = baseStart + (options.fromTime !== undefined ? parseTimeSeconds(options.fromTime) * 1000 : 0);
    end = baseStart + (options.toTime !== undefined ? parseTimeSeconds(options.toTime) * 1000 : baseEnd - baseStart);
  }
  if (end <= start || start < baseStart || end > baseEnd + 1e-6) {
    throw new AnalysisError(`selected range ${fmtTime(start - baseStart)}-${fmtTime(end - baseStart)} falls outside ${selection.name} (${fmtTime(baseEnd - baseStart)})`);
  }
  let name = selection.name;
  if (start !== baseStart || end !== baseEnd) name += `+${fmtTime(start - baseStart)}-${fmtTime(end - baseStart)}`;
  return [{ ...selection, start_ms: start, end_ms: end, name }, point];
}

export function analyzeWindows(actions, startMs, endMs, windowS, strokeMm = 100, moveThreshold = 5) {
  if (!(windowS > 0)) throw new AnalysisError("window must be positive");
  const windows = [];
  for (let cursor = startMs; cursor < endMs - 1e-6;) {
    const stop = Math.min(endMs, cursor + windowS * 1000);
    windows.push(analyzeRange(actions, cursor, stop, strokeMm, moveThreshold));
    cursor = stop;
  }
  return windows;
}

export function analyzeRawSegments(actions, startMs = 0, endMs = actions.at(-1)?.at ?? 0, strokeMm = 100, moveThreshold = 5) {
  const times = actions.map((action) => action.at);
  const points = clippedActions(actions, startMs, endMs, times);
  const segments = [];
  for (let index = 1; index < points.length; index += 1) {
    const left = points[index - 1];
    const right = points[index];
    const durationMs = right.at - left.at;
    if (durationMs <= 0) continue;
    const delta = right.pos - left.pos;
    const speed = Math.abs(delta) / 100 * strokeMm / (durationMs / 1000);
    segments.push({
      start_ms: Math.round(left.at),
      end_ms: Math.round(right.at),
      duration_ms: Math.round(durationMs),
      from_pos: rounded(left.pos, 3),
      to_pos: rounded(right.pos, 3),
      delta_pos: rounded(delta, 3),
      speed_mm_s: rounded(speed, 3),
      direction: delta > 0 ? 1 : delta < 0 ? -1 : 0,
      moving: speed >= moveThreshold,
    });
  }
  return segments;
}

function timelineSections(actions, startMs, endMs, windowS, maxWindows, strokeMm, moveThreshold) {
  const durationS = (endMs - startMs) / 1000;
  let effective = windowS;
  let note = null;
  if (maxWindows > 0 && Math.ceil(durationS / effective) > maxWindows) {
    effective = durationS / maxWindows;
    note = `timeline window raised from ${fmtNum(windowS)}s to ${fmtNum(effective)}s to cap output`;
  }
  const windows = analyzeWindows(actions, startMs, endMs, effective, strokeMm, moveThreshold).map((metric) => {
    const position = metric.position;
    const speedEdges = [1, 25, 75, 150, 300, 500];
    let speedBand = speedEdges.findIndex((edge) => metric.speed_mm_s.average < edge);
    if (speedBand < 0) speedBand = 6;
    const dutyEdges = [0.05, 0.25, 0.65, 0.9];
    let dutyBand = dutyEdges.findIndex((edge) => metric.movement_duty < edge);
    if (dutyBand < 0) dutyBand = 4;
    const signature = JSON.stringify([Math.round(position.p05 / 10), Math.round(position.p95 / 10), speedBand, dutyBand, metric.pattern]);
    return { start: metric.start_ms, end: metric.end_ms, signature };
  });
  const groups = [];
  for (const window of windows) {
    if (groups.length && groups.at(-1).signature === window.signature) groups.at(-1).end = window.end;
    else groups.push({ ...window });
  }
  return {
    sections: groups.map((group) => analyzeRange(actions, group.start, group.end, strokeMm, moveThreshold)),
    effective,
    note,
  };
}

function analyzeSelection(selection, point, options, includeChapters) {
  const { raw, actions, warnings, actionCount } = loadFunscript(selection.file);
  const start = Math.max(0, selection.start_ms);
  const end = Math.min(actions.at(-1).at, selection.end_ms);
  if (start !== selection.start_ms || end !== selection.end_ms) warnings.push("selection was clipped to the action timeline");
  const summary = analyzeRange(actions, start, end, options.strokeMm, options.moveThreshold);
  if (summary.speed_mm_s.max > 2000) {
    warnings.push("theoretical segment speed exceeds 2000 mm/s; treat Vmax as an authoring jump or device-capped spike");
  }
  if (point !== null) {
    const times = actions.map((action) => action.at);
    summary.point = {
      at_ms: Math.round(point),
      position: rounded(interpolate(actions, point, times), 2),
      speed_mm_s: rounded(speedAt(actions, point, options.strokeMm, times), 2),
    };
  }
  const chapters = [];
  if (includeChapters) {
    for (const chapter of chapterRows(raw)) {
      const chapterStart = Math.max(start, chapter.start_ms);
      const chapterEnd = Math.min(end, chapter.end_ms);
      if (chapterEnd > chapterStart) chapters.push({ ...analyzeRange(actions, chapterStart, chapterEnd, options.strokeMm, options.moveThreshold), name: chapter.name });
    }
  }
  let timeline = [];
  let effectiveWindow = null;
  if (options.timeline) {
    const sections = timelineSections(actions, start, end, options.window, options.maxWindows, options.strokeMm, options.moveThreshold);
    timeline = sections.sections;
    effectiveWindow = sections.effective;
    if (sections.note) warnings.push(sections.note);
  }
  return {
    schema: SCHEMA,
    file: path.resolve(selection.file),
    selection: {
      name: selection.name,
      source: selection.source,
      start_ms: Math.round(start),
      end_ms: Math.round(end),
      definition_file: selection.definition_file ? path.resolve(selection.definition_file) : null,
    },
    assumptions: {
      stroke_mm: options.strokeMm,
      move_threshold_mm_s: options.moveThreshold,
      timeline_window_s: effectiveWindow ? rounded(effectiveWindow, 3) : null,
    },
    action_count: actionCount,
    summary,
    chapters,
    timeline,
    raw_segments: options.raw ? analyzeRawSegments(actions, start, end, options.strokeMm, options.moveThreshold) : [],
    warnings,
  };
}

function metricFields(metric) {
  const position = metric.position;
  const speed = metric.speed_mm_s;
  return `P05-95=${fmtNum(position.p05)}-${fmtNum(position.p95)}`
    + `|Pmin-max=${fmtNum(position.min)}-${fmtNum(position.max)}`
    + `|zone=${position.zone}`
    + `|Vavg/mov/p95/max=${fmtNum(speed.average)}/${fmtNum(speed.moving_average)}/${fmtNum(speed.p95)}/${fmtNum(speed.max)}`
    + `|D${fmtNum(metric.movement_duty * 100)}%`
    + `|${metric.mechanical_load.code}`
    + `|cx=${metric.complexity}|pattern=${metric.pattern}`;
}

function compactOutput(results) {
  const lines = [];
  for (const result of results) {
    const selection = result.selection;
    const summary = result.summary;
    if (["definition", "chapter"].includes(selection.source)) {
      lines.push(`D|entry=${selection.name.split("+", 1)[0]}|file=${path.basename(result.file)}|abs=${fmtTime(selection.start_ms)}-${fmtTime(selection.end_ms)}|source=${selection.source}`);
    }
    const pointText = summary.point
      ? `|at=${fmtTime(summary.point.at_ms)}|P@=${fmtNum(summary.point.position)}|V@=${fmtNum(summary.point.speed_mm_s)}`
      : "";
    lines.push(`FS2|file=${path.basename(result.file)}|scope=${selection.name}|dur=${fmtTime(summary.duration_s * 1000)}`
      + `|n=${result.action_count}|stroke=${fmtNum(result.assumptions.stroke_mm)}mm|${metricFields(summary)}${pointText}|warn=${result.warnings.length}`);
    for (const chapter of result.chapters) {
      lines.push(`C|${fmtTime(chapter.start_ms)}-${fmtTime(chapter.end_ms)}|${chapter.name}|${metricFields(chapter)}`);
    }
    for (const section of result.timeline) {
      lines.push(`T|${fmtTime(section.start_ms)}-${fmtTime(section.end_ms)}|${metricFields(section)}`);
    }
    lines.push(...result.warnings.map((warning) => `W|${warning}`));
  }
  return lines.join("\n");
}

function usage() {
  return "Usage: node analyze_funscript.mjs [files/directories/globs] [options]\n"
    + "  --definitions FILE --entry NAME   Resolve an EDI definition or chapter\n"
    + "  --at TIME | --seek-ms MS          Sample a centered point (--span defaults to 10s)\n"
    + "  --from TIME --to TIME             Select a relative range\n"
    + "  --stroke-mm N                     Effective physical travel (default: 100)\n"
    + "  --move-threshold N                Moving threshold in mm/s (default: 5)\n"
    + "  --format compact|json             Output format (default: compact)\n"
    + "  --chapters auto|yes|no            Include embedded chapters (default: auto)\n"
    + "  --timeline --window N             Include sampled/merged timeline\n"
    + "  --raw                             Include every exact action-to-action segment (JSON file only)\n"
    + "  --max-windows N                   Cap raw timeline windows (default: 240; 0 disables)\n"
    + "  --output FILE                     Write output to a file";
}

function parseCli(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        definitions: { type: "string" },
        entry: { type: "string" },
        at: { type: "string" },
        "seek-ms": { type: "string" },
        span: { type: "string", default: "10" },
        from: { type: "string" },
        to: { type: "string" },
        "stroke-mm": { type: "string", default: "100" },
        "move-threshold": { type: "string", default: "5" },
        format: { type: "string", default: "compact" },
        chapters: { type: "string", default: "auto" },
        timeline: { type: "boolean", default: false },
        raw: { type: "boolean", default: false },
        window: { type: "string", default: "10" },
        "max-windows": { type: "string", default: "240" },
        output: { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (error) {
    throw new AnalysisError(error.message);
  }
  const values = parsed.values;
  return {
    inputs: parsed.positionals,
    definitions: values.definitions,
    entry: values.entry,
    at: values.at,
    seekMs: values["seek-ms"] === undefined ? undefined : numeric(values["seek-ms"], "--seek-ms"),
    span: values.span,
    fromTime: values.from,
    toTime: values.to,
    strokeMm: numeric(values["stroke-mm"], "--stroke-mm"),
    moveThreshold: numeric(values["move-threshold"], "--move-threshold"),
    format: values.format,
    chapters: values.chapters,
    timeline: values.timeline,
    raw: values.raw,
    window: numeric(values.window, "--window"),
    maxWindows: numeric(values["max-windows"], "--max-windows"),
    output: values.output,
    help: values.help,
  };
}

export function run(argv = process.argv.slice(2)) {
  const options = parseCli(argv);
  if (options.help) return { code: 0, output: usage() };
  if (options.strokeMm <= 0 || options.moveThreshold < 0 || options.window <= 0 || options.maxWindows < 0 || !Number.isInteger(options.maxWindows)) {
    throw new AnalysisError("stroke, movement threshold, window, and max-windows must be valid positive values");
  }
  if (!['compact', 'json'].includes(options.format)) throw new AnalysisError("--format must be compact or json");
  if (options.raw && (options.format !== "json" || !options.output)) throw new AnalysisError("--raw requires --format json and --output FILE");
  if (!['auto', 'yes', 'no'].includes(options.chapters)) throw new AnalysisError("--chapters must be auto, yes, or no");
  const pointModes = Number(options.at !== undefined) + Number(options.seekMs !== undefined);
  if (pointModes > 1 || (pointModes && (options.fromTime !== undefined || options.toTime !== undefined))) {
    throw new AnalysisError("use only one of --at, --seek-ms, or --from/--to");
  }
  if (options.seekMs !== undefined && options.seekMs < 0) throw new AnalysisError("--seek-ms cannot be negative");
  let selections;
  if (options.entry && options.definitions) {
    selections = [resolveEntry(options.definitions, options.entry)];
  } else {
    const paths = discoverInputs(options.inputs);
    if (options.entry) {
      if (paths.length !== 1) throw new AnalysisError("--entry without --definitions requires exactly one .funscript");
      selections = [resolveChapterInFile(paths[0], options.entry)];
    } else {
      if (!paths.length) throw new AnalysisError("provide a .funscript path/directory, or --definitions with --entry");
      selections = paths.map((file) => {
        const { actions } = loadFunscript(file);
        return { file, start_ms: 0, end_ms: actions.at(-1).at, name: "full", source: "file", definition_file: null };
      });
    }
  }
  if (options.definitions && !options.entry) throw new AnalysisError("--definitions requires --entry");
  const scoped = selections.map((selection) => applyRelativeScope(selection, options));
  const includeChapters = options.chapters === "yes" || (options.chapters === "auto" && scoped.length === 1 && !options.entry);
  const results = scoped.map(([selection, point]) => analyzeSelection(selection, point, options, includeChapters));
  const output = options.format === "json" ? JSON.stringify(results) : compactOutput(results);
  if (options.output) {
    fs.mkdirSync(path.dirname(path.resolve(options.output)), { recursive: true });
    fs.writeFileSync(options.output, `${output}\n`, "utf8");
    return { code: 0, output: "" };
  }
  return { code: 0, output };
}

export function main(argv = process.argv.slice(2), io = console) {
  try {
    const result = run(argv);
    if (result.output) io.log(result.output);
    return result.code;
  } catch (error) {
    const message = error instanceof AnalysisError ? error.message : String(error?.message || error);
    io.error(`${usage()}\n\nerror: ${message}`);
    return 2;
  }
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirect) process.exitCode = main();
