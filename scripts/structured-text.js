"use strict";

function splitLines(value) {
  return String(value ?? "").split("\n").map(line => line.endsWith("\r") ? line.slice(0, -1) : line);
}

function parseFenceOpening(line) {
  let index = 0;
  while (index < line.length && (line[index] === " " || line[index] === "\t")) index += 1;
  const character = line[index];
  if (character !== "`" && character !== "~") return null;
  const start = index;
  while (index < line.length && line[index] === character) index += 1;
  const length = index - start;
  if (length < 3) return null;
  return { character, length, info: line.slice(index).trim() };
}

function isFenceClosing(line, opening) {
  let index = 0;
  while (index < line.length && (line[index] === " " || line[index] === "\t")) index += 1;
  const start = index;
  while (index < line.length && line[index] === opening.character) index += 1;
  if (index - start < opening.length) return false;
  while (index < line.length && (line[index] === " " || line[index] === "\t")) index += 1;
  return index === line.length;
}

function extractTopLevelMarkedBlock(body, startMarker, endMarker) {
  const lines = splitLines(body);
  const starts = [];
  const ends = [];
  let fence = null;
  for (let index = 0; index < lines.length; index += 1) {
    const opening = parseFenceOpening(lines[index]);
    if (fence) {
      if (isFenceClosing(lines[index], fence)) fence = null;
      continue;
    }
    if (opening) {
      fence = opening;
      continue;
    }
    if (lines[index] === startMarker) starts.push(index);
    if (lines[index] === endMarker) ends.push(index);
  }
  if (starts.length === 0 && ends.length === 0) return null;
  if (starts.length !== 1 || ends.length !== 1 || ends[0] <= starts[0]) {
    throw new Error("metadata markers are missing, incomplete, or duplicated.");
  }
  return lines.slice(starts[0], ends[0] + 1).join("\n");
}

function extractMarkedContent(block, startMarker, endMarker) {
  if (typeof block !== "string") return null;
  const prefix = String(startMarker) + "\n";
  const suffix = "\n" + String(endMarker);
  if (!block.startsWith(prefix) || !block.endsWith(suffix) || block.length < prefix.length + suffix.length) return null;
  return block.slice(prefix.length, block.length - suffix.length);
}

function extractFencedCode(markedContent, language) {
  const lines = splitLines(markedContent);
  const matches = [];
  let opening = null;
  let content = [];
  let fenceCount = 0;
  let outsideText = false;
  for (const line of lines) {
    if (opening) {
      if (isFenceClosing(line, opening)) {
        if (opening.info.toLowerCase() === String(language).toLowerCase()) matches.push(content.join("\n"));
        opening = null;
        content = [];
      } else {
        content.push(line);
      }
      continue;
    }
    const candidate = parseFenceOpening(line);
    if (candidate) {
      fenceCount += 1;
      opening = candidate;
      content = [];
    } else if (line.trim() !== "") {
      outsideText = true;
    }
  }
  if (opening || fenceCount !== 1 || matches.length !== 1 || outsideText) {
    return { ok: false, reason: opening ? "unclosed code fence" : "expected exactly one isolated fenced " + language + " block" };
  }
  return { ok: true, content: matches[0] };
}

function extractLeadingFencedCode(markedContent, language) {
  const lines = splitLines(markedContent);
  let opening = null;
  let content = [];
  let started = false;
  for (const line of lines) {
    if (!started) {
      if (line.trim() === "") continue;
      opening = parseFenceOpening(line);
      if (!opening || opening.info.toLowerCase() !== String(language).toLowerCase()) {
        return { ok: false, reason: "expected a leading fenced " + language + " block" };
      }
      started = true;
      continue;
    }
    if (isFenceClosing(line, opening)) return { ok: true, content: content.join("\n") };
    content.push(line);
  }
  return { ok: false, reason: "unclosed code fence" };
}

function isAsciiDigit(character) {
  return typeof character === "string" && character.length === 1 && character >= "0" && character <= "9";
}

function isAsciiHex(character) {
  return isAsciiDigit(character) ||
    (typeof character === "string" && character.length === 1 && character >= "a" && character <= "f");
}

function isHexSha(value) {
  if (typeof value !== "string" || (value.length !== 40 && value.length !== 64)) return false;
  for (let index = 0; index < value.length; index += 1) if (!isAsciiHex(value[index])) return false;
  return true;
}

function isValidIdentifier(value) {
  if (typeof value !== "string" || value.length < 1 || value.length > 64) return false;
  const first = value[0];
  if (!((first >= "a" && first <= "z") || (first >= "0" && first <= "9"))) return false;
  for (let index = 1; index < value.length; index += 1) {
    const character = value[index];
    if (!((character >= "a" && character <= "z") ||
          (character >= "0" && character <= "9") ||
          character === "." || character === "_" || character === "-")) return false;
  }
  return true;
}

function isTaskProfileId(value) {
  if (typeof value !== "string" || value.length < 1 || value.length > 64) return false;
  if (value[0] < "a" || value[0] > "z") return false;
  for (let index = 1; index < value.length; index += 1) {
    const character = value[index];
    if (!((character >= "a" && character <= "z") ||
          (character >= "0" && character <= "9") || character === "-")) return false;
  }
  return true;
}

function isSha256Digest(value) {
  if (typeof value !== "string" || value.length !== 64) return false;
  for (let index = 0; index < value.length; index += 1) if (!isAsciiHex(value[index])) return false;
  return true;
}

function isDecimalInteger(value) {
  if (typeof value !== "string" || value.length === 0) return false;
  for (let index = 0; index < value.length; index += 1) if (!isAsciiDigit(value[index])) return false;
  return true;
}

function hasAsciiControlCharacters(value) {
  if (typeof value !== "string") return true;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function hasControlCharacters(value) {
  if (typeof value !== "string") return true;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 32 || (code >= 127 && code <= 159)) return true;
  }
  return false;
}

function isPosixRelativePath(value, maxLength = 1024, options = {}) {
  if (typeof value !== "string" || value.length === 0 || value.length > maxLength ||
      value[0] === "/" || value.includes("\\") || hasControlCharacters(value) ||
      (!options.allowColon && value.includes(":"))) return false;
  let segmentStart = 0;
  for (let index = 0; index <= value.length; index += 1) {
    if (index !== value.length && value[index] !== "/") continue;
    const length = index - segmentStart;
    if (length === 0 || (length === 1 && value[segmentStart] === ".") ||
        (length === 2 && value[segmentStart] === "." && value[segmentStart + 1] === ".")) return false;
    segmentStart = index + 1;
  }
  return true;
}

function isLowercaseSlug(value, maxLength = 40, allowLeadingDigit = true) {
  if (typeof value !== "string" || value.length < 1 || value.length > maxLength) return false;
  const first = value[0];
  const firstValid = (first >= "a" && first <= "z") || (allowLeadingDigit && isAsciiDigit(first));
  if (!firstValid) return false;
  for (let index = 1; index < value.length; index += 1) {
    const character = value[index];
    if (!((character >= "a" && character <= "z") || isAsciiDigit(character) || character === "-")) return false;
  }
  return true;
}

function isScriptIdentifier(value) {
  if (typeof value !== "string" || value.length < 1 || value.length > 128 ||
      value[0] < "a" || value[0] > "z") return false;
  for (let index = 1; index < value.length; index += 1) {
    const character = value[index];
    if (!((character >= "a" && character <= "z") || isAsciiDigit(character) ||
          character === ":" || character === "_" || character === "-")) return false;
  }
  return true;
}

function isPressKey(value) {
  if (typeof value !== "string" || value.length < 1 || value.length > 32) return false;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (!((character >= "a" && character <= "z") || (character >= "A" && character <= "Z") ||
          isAsciiDigit(character) || character === "+" || character === "_" || character === "-")) return false;
  }
  return true;
}

function isCommandLogFilename(value) {
  if (typeof value !== "string" || value.length !== 14 || !value.startsWith("command-") ||
      !value.endsWith(".log")) return false;
  return isAsciiDigit(value[8]) && isAsciiDigit(value[9]);
}

function parseKeyValueLine(line) {
  const separator = line.indexOf(":");
  if (separator <= 0) return null;
  const key = line.slice(0, separator);
  for (let index = 0; index < key.length; index += 1) {
    const character = key[index];
    const valid = (character >= "A" && character <= "Z") ||
      (character >= "a" && character <= "z") || character === "-";
    if (!valid) return null;
  }
  return { key, value: line.slice(separator + 1).trim() };
}

function parseKnownTrailers(message, knownKeys) {
  const values = {};
  const duplicates = [];
  const lines = splitLines(typeof message === "string" ? message : "");
  let lastContent = lines.length - 1;
  while (lastContent >= 0 && lines[lastContent].trim() === "") lastContent -= 1;
  let firstTrailer = 0;
  for (let index = lastContent; index >= 0; index -= 1) {
    if (lines[index].trim() === "") { firstTrailer = index + 1; break; }
  }
  for (let index = firstTrailer; index <= lastContent; index += 1) {
    const pair = parseKeyValueLine(lines[index]);
    if (!pair || !knownKeys.has(pair.key)) continue;
    if (Object.hasOwn(values, pair.key)) duplicates.push(pair.key);
    else values[pair.key] = pair.value;
  }
  return { values, duplicates, hasAny: Object.keys(values).length > 0 };
}

function scanIssueReferences(text, lineContains = null) {
  const references = [];
  const seen = new Set();
  const lines = splitLines(typeof text === "string" ? text : "");
  let fence = null;
  for (const line of lines) {
    const opening = parseFenceOpening(line);
    if (fence) {
      if (isFenceClosing(line, fence)) fence = null;
      continue;
    }
    if (opening) {
      fence = opening;
      continue;
    }
    if (lineContains && !line.toLowerCase().includes(String(lineContains).toLowerCase())) continue;
    let inlineCodeLength = 0;
    for (let index = 0; index < line.length; index += 1) {
      if (line[index] === "`") {
        let end = index;
        while (end < line.length && line[end] === "`") end += 1;
        const runLength = end - index;
        if (inlineCodeLength === 0) inlineCodeLength = runLength;
        else if (inlineCodeLength === runLength) inlineCodeLength = 0;
        index = end - 1;
        continue;
      }
      if (inlineCodeLength > 0 || line[index] !== "#") continue;
      const previous = index > 0 ? line[index - 1] : "";
      if (previous && isWordCharacter(previous)) continue;
      let end = index + 1;
      while (end < line.length && isAsciiDigit(line[end])) end += 1;
      if (end === index + 1) continue;
      const next = end < line.length ? line[end] : "";
      if (next && isWordCharacter(next)) continue;
      const number = Number(line.slice(index + 1, end));
      if (Number.isSafeInteger(number) && number > 0 && !seen.has(number)) {
        seen.add(number);
        references.push(number);
      }
      index = end - 1;
    }
  }
  return references;
}

function isWordCharacter(character) {
  return (character >= "a" && character <= "z") ||
    (character >= "A" && character <= "Z") ||
    isAsciiDigit(character) || character === "_";
}

module.exports = {
  splitLines,
  parseFenceOpening,
  isFenceClosing,
  extractTopLevelMarkedBlock,
  extractMarkedContent,
  extractFencedCode,
  extractLeadingFencedCode,
  isAsciiDigit,
  isHexSha,
  isSha256Digest,
  isValidIdentifier,
  isTaskProfileId,
  isDecimalInteger,
  hasAsciiControlCharacters,
  hasControlCharacters,
  isPosixRelativePath,
  isLowercaseSlug,
  isScriptIdentifier,
  isPressKey,
  isCommandLogFilename,
  parseKeyValueLine,
  parseKnownTrailers,
  scanIssueReferences
};
