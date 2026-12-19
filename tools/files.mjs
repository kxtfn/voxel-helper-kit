// Small helpers shared by the scripts: reading text, hashing, writing only what changed, and turning plain data
// into a Luau table (for the animation clips).
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

// Git on Windows may check files out with CRLF; every script reads text through this so it never notices.
function normalizedLines(path) {
  return readFileSync(path, "utf8").replace(/\r\n/g, "\n");
}

// Windows editors may prefix source files with a UTF-8 byte order mark.
export function readText(path) {
  return normalizedLines(path).replace(/^\uFEFF/, "");
}

export function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

// Writes the files that differ from the disk. With check = true it writes nothing and just reports.
// Returns the paths that differ (an empty list means everything is up to date).
export function writeOrCheck(files, check) {
  const differ = [];
  for (const [path, text] of Object.entries(files)) {
    let current = null;
    try { current = normalizedLines(path); } catch { /* not there yet */ }
    if (current === text) continue;
    differ.push(path);
    if (!check) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }
  }
  return differ;
}

// ---- Luau output --------------------------------------------------------------------------------
// Keys are sorted and numbers are printed in their shortest exact form, so the same data always gives the same
// bytes and diffs stay readable.

const LUAU_KEYWORDS = new Set([
  "and", "break", "do", "else", "elseif", "end", "false", "for", "function", "if", "in",
  "local", "nil", "not", "or", "repeat", "return", "then", "true", "until", "while", "continue",
]);

function luauString(s) {
  return '"' + s
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t") + '"';
}

function luauNumber(n) {
  if (!Number.isFinite(n)) throw new Error(`not a finite number: ${n}`);
  return String(n); // the shortest text that reads back as the same double, and Luau parses it as is
}

function luauKey(k) {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && !LUAU_KEYWORDS.has(k) ? k : `[${luauString(k)}]`;
}

// Keys that start with "_" are treated as comments and left out.
export function toLuau(value, indent = "") {
  const inner = indent + "\t";
  if (value === null || value === undefined) return "nil";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return luauNumber(value);
  if (typeof value === "string") return luauString(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return "{}";
    if (value.some((v) => v === null)) throw new Error("a list with null in it cannot become a Luau array");
    if (value.every((v) => typeof v !== "object")) {
      const line = "{ " + value.map((v) => toLuau(v)).join(", ") + " }";
      if (line.length <= 100) return line;
    }
    return "{\n" + value.map((v) => inner + toLuau(v, inner) + ",").join("\n") + "\n" + indent + "}";
  }
  if (typeof value === "object") {
    const keys = Object.keys(value).filter((k) => !k.startsWith("_") && value[k] !== null && value[k] !== undefined).sort();
    if (keys.length === 0) return "{}";
    return "{\n" + keys.map((k) => `${inner}${luauKey(k)} = ${toLuau(value[k], inner)},`).join("\n") + "\n" + indent + "}";
  }
  throw new Error(`cannot write ${typeof value} as Luau`);
}

export function luauModule(headerLines, value) {
  return headerLines.map((l) => "-- " + l).join("\n") + "\n--!strict\nreturn " + toLuau(value) + "\n";
}
