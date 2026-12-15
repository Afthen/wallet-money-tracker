"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { chromium } = require("playwright");
const { startDevServer } = require("../dev-server");
const { hasAsciiControlCharacters, isLowercaseSlug, isPressKey, isPosixRelativePath } = require("../structured-text");

const MAX_SCENARIO_BYTES = 16 * 1024;
const MAX_ACTIONS = 25;
const MAX_ACTION_TIMEOUT_MS = 10_000;
const MAX_TOTAL_MS = 120_000;
const MAX_SCREENSHOTS = 5;
const MAX_SCREENSHOT_BYTES = 3 * 1024 * 1024;
const MAX_TRACE_BYTES = 10 * 1024 * 1024;
const MAX_EVIDENCE_BYTES = 15 * 1024 * 1024;
const MAX_DIAGNOSTIC_ENTRIES = 100;
const SELECTOR = value => typeof value === "string" && value.length > 0 && value.length <= 256 && !hasAsciiControlCharacters(value);
const TEXT = value => typeof value === "string" && value.length <= 500 && !value.includes("\0");
const ACTION_FIELDS = {
  navigate: ["type", "path", "timeoutMs"],
  click: ["type", "selector", "timeoutMs"],
  fill: ["type", "selector", "value", "timeoutMs"],
  select: ["type", "selector", "value", "timeoutMs"],
  press: ["type", "selector", "key", "timeoutMs"],
  waitFor: ["type", "selector", "timeoutMs"],
  assertText: ["type", "selector", "text", "timeoutMs"],
  screenshot: ["type", "name"]
};

function decodePath(value) {
  try { return decodeURIComponent(value); }
  catch { return null; }
}

function validateScenario(scenario) {
  if (!scenario || typeof scenario !== "object" || Array.isArray(scenario) ||
      Object.keys(scenario).some(key => !["schemaVersion", "name", "viewport", "actions"].includes(key)) ||
      scenario.schemaVersion !== 1 || typeof scenario.name !== "string" ||
      !isLowercaseSlug(scenario.name, 40, true)) {
    throw new Error("Scenario must be a v1 object with a safe name and no unknown fields.");
  }
  const viewport = scenario.viewport;
  if (!viewport || typeof viewport !== "object" || Array.isArray(viewport) ||
      Object.keys(viewport).some(key => !["width", "height"].includes(key)) ||
      !Number.isInteger(viewport.width) || viewport.width < 320 || viewport.width > 1440 ||
      !Number.isInteger(viewport.height) || viewport.height < 480 || viewport.height > 1200) {
    throw new Error("Scenario viewport must be between 320x480 and 1440x1200.");
  }
  if (!Array.isArray(scenario.actions) || scenario.actions.length < 1 || scenario.actions.length > MAX_ACTIONS) {
    throw new Error("Scenario must contain 1 to 25 actions.");
  }
  for (let index = 0; index < scenario.actions.length; index += 1) {
    const action = scenario.actions[index];
    if (!action || typeof action !== "object" || Array.isArray(action) ||
        !Object.hasOwn(ACTION_FIELDS, action.type) ||
        Object.keys(action).some(key => !ACTION_FIELDS[action.type].includes(key))) {
      throw new Error("Scenario action " + index + " has an unsupported type or field.");
    }
    if (action.timeoutMs !== undefined && (!Number.isInteger(action.timeoutMs) ||
        action.timeoutMs < 1 || action.timeoutMs > MAX_ACTION_TIMEOUT_MS)) {
      throw new Error("Scenario action timeout must be 1 to 10000 milliseconds.");
    }
    if (action.type === "navigate") {
      const decodedPath = decodePath(action.path);
      const relativePath = decodedPath === null ? null : decodedPath.slice(1);
      if (typeof action.path !== "string" || decodedPath === null || !action.path.startsWith("/") ||
          action.path.startsWith("//") || action.path.includes("?") || action.path.includes("#") ||
          decodedPath.includes("?") || decodedPath.includes("#") ||
          !(relativePath === "" || isPosixRelativePath(relativePath, 1024))) {
        throw new Error("Navigation must use a same-origin absolute path without traversal, query, or fragment.");
      }
    }
    if (["click", "fill", "select", "press", "waitFor", "assertText"].includes(action.type) &&
        !SELECTOR(action.selector)) throw new Error("Scenario action requires a bounded selector.");
    if (["fill", "select"].includes(action.type) && !TEXT(action.value)) {
      throw new Error("Fill/select values must be bounded text.");
    }
    if (action.type === "press" && (!isPressKey(action.key))) throw new Error("Scenario key is outside the supported key vocabulary.");
    if (action.type === "assertText" && !TEXT(action.text)) throw new Error("assertText requires bounded expected text.");
    if (action.type === "screenshot" && (!isLowercaseSlug(action.name, 40, true))) throw new Error("Screenshot name is invalid.");
  }
  const screenshotNames = scenario.actions.filter(action => action.type === "screenshot").map(action => action.name);
  if (screenshotNames.length > MAX_SCREENSHOTS) throw new Error("Scenario exceeds the five-screenshot limit.");
  if (new Set(screenshotNames).size !== screenshotNames.length) throw new Error("Screenshot names must be unique.");
  return scenario;
}

function safeUrl(value, options = {}) {
  try {
    const url = new URL(value);
    return options.originOnly ? url.origin : url.origin + url.pathname;
  } catch {
    return "[invalid-url]";
  }
}

function safeMessage(value) {
  const source = String(value);
  let output = "";
  let index = 0;
  while (index < source.length) {
    if (!source.startsWith("http://", index) && !source.startsWith("https://", index)) {
      output += source[index];
      index += 1;
      continue;
    }
    let end = index;
    while (end < source.length) {
      const character = source[end];
      if (character.trim() === "" || character === "\"" || character === "'" || character === "<" || character === ">") break;
      end += 1;
    }
    if (end === index) {
      output += source[index];
      index += 1;
    } else {
      output += safeUrl(source.slice(index, end));
      index = end;
    }
  }
  return output.slice(0, 500);
}
function addDiagnostic(report, key, value) {
  const entries = report.diagnostics[key];
  if (entries.length < MAX_DIAGNOSTIC_ENTRIES) entries.push(value);
  else report.diagnostics.droppedEntries += 1;
}

async function runInspection(options = {}) {
  const root = path.resolve(options.root || process.cwd());
  const scenarioPath = path.resolve(options.scenarioPath || path.join(__dirname, "browser-scenario.json"));
  const outputDir = path.resolve(options.outputDir || path.join(root, "artifacts", "agent-browser"));
  const startedAt = new Date().toISOString();
  const started = Date.now();
  const deadline = started + MAX_TOTAL_MS;
  const report = {
    schemaVersion: 1,
    status: "failure",
    scenario: null,
    sourceSha: null,
    startedAt,
    finishedAt: null,
    durationMs: 0,
    actions: [],
    screenshots: [],
    diagnostics: { consoleErrors: [], pageErrors: [], failedRequests: [], httpErrors: [], blockedExternalRequests: [], unexpectedPopups: 0, droppedEntries: 0 },
    errors: [],
    limits: { maxActions: MAX_ACTIONS, maxActionTimeoutMs: MAX_ACTION_TIMEOUT_MS, maxTotalMs: MAX_TOTAL_MS, maxScreenshots: MAX_SCREENSHOTS, maxTraceBytes: MAX_TRACE_BYTES, maxEvidenceBytes: MAX_EVIDENCE_BYTES, maxDiagnosticEntries: MAX_DIAGNOSTIC_ENTRIES }
  };
  let server = null;
  let browser = null;
  let context = null;
  let traceStarted = false;
  let screenshotBytes = 0;
  try {
    const scenarioStat = fs.statSync(scenarioPath);
    if (!scenarioStat.isFile() || scenarioStat.size > MAX_SCENARIO_BYTES) throw new Error("Scenario file must be a regular file no larger than 16 KiB.");
    const scenario = validateScenario(JSON.parse(fs.readFileSync(scenarioPath, "utf8")));
    report.scenario = scenario.name;
    report.sourceSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
    fs.mkdirSync(outputDir, { recursive: true });
    server = await startDevServer({ root, host: "127.0.0.1", port: 0 });
    const origin = new URL(server.url).origin;
    browser = await chromium.launch({ headless: true });
    context = await browser.newContext({ viewport: scenario.viewport, serviceWorkers: "block" });
    await context.tracing.start({ screenshots: true, snapshots: true, sources: false });
    traceStarted = true;
    await context.route("**/*", async route => {
      const url = route.request().url();
      if (new URL(url).origin !== origin) {
        addDiagnostic(report, "blockedExternalRequests", safeUrl(url, { originOnly: true }));
        await route.abort("blockedbyclient");
      } else {
        await route.continue();
      }
    });
    const page = await context.newPage();
    page.on("console", message => {
      if (message.type() === "error") addDiagnostic(report, "consoleErrors", safeMessage(message.text()));
    });
    page.on("pageerror", error => addDiagnostic(report, "pageErrors", safeMessage(error.message || error)));
    page.on("requestfailed", request => addDiagnostic(report, "failedRequests", safeUrl(request.url())));
    page.on("response", response => {
      if (response.status() >= 400) addDiagnostic(report, "httpErrors", { status: response.status(), url: safeUrl(response.url()) });
    });
    page.on("popup", popup => {
      report.diagnostics.unexpectedPopups += 1;
      popup.close().catch(() => {});
    });


    for (let index = 0; index < scenario.actions.length; index += 1) {
      if (Date.now() >= deadline) throw new Error("Browser inspection exceeded its 120-second total runtime budget.");
      const action = scenario.actions[index];
      const timeout = Math.min(action.timeoutMs || 5000, MAX_ACTION_TIMEOUT_MS, Math.max(1, deadline - Date.now()));
      const locator = action.selector ? page.locator(action.selector) : null;
      const record = { index, type: action.type, status: "success", durationMs: 0 };
      const actionStarted = Date.now();
      try {
        if (action.type === "navigate") {
      const decodedPath = decodePath(action.path);
          const target = new URL(action.path, origin);
          if (target.origin !== origin) throw new Error("Navigation escaped the loopback origin.");
          await page.goto(target.href, { waitUntil: "domcontentloaded", timeout });
        } else if (action.type === "click") await locator.click({ timeout });
        else if (action.type === "fill") await locator.fill(action.value, { timeout });
        else if (action.type === "select") await locator.selectOption(action.value, { timeout });
        else if (action.type === "press") await locator.press(action.key, { timeout });
        else if (action.type === "waitFor") await locator.waitFor({ state: "visible", timeout });
        else if (action.type === "assertText") {
          await locator.waitFor({ state: "visible", timeout });
          const actual = await locator.innerText({ timeout });
          if (!actual.includes(action.text)) throw new Error("Expected visible text was not found: " + action.text);
        } else if (action.type === "screenshot") {
          const target = path.join(outputDir, action.name + ".png");
          const bytes = await page.screenshot({ path: target, fullPage: false, animations: "disabled", timeout });
          screenshotBytes += bytes.length;
          if (bytes.length > MAX_SCREENSHOT_BYTES || screenshotBytes > MAX_EVIDENCE_BYTES) {
            fs.rmSync(target, { force: true });
            throw new Error("Screenshot evidence exceeded its per-file or total byte budget.");
          }
          report.screenshots.push({ path: action.name + ".png", bytes: bytes.length });
        }
      } catch (error) {
        record.status = "failure";
        record.error = String(error.message || error).slice(0, 500);
        report.errors.push("Action " + index + " (" + action.type + "): " + record.error);
      }
      record.durationMs = Date.now() - actionStarted;
      report.actions.push(record);
      if (record.status === "failure") break;
    }
    if (report.diagnostics.consoleErrors.length || report.diagnostics.pageErrors.length ||
        report.diagnostics.failedRequests.length || report.diagnostics.httpErrors.length ||
        report.diagnostics.blockedExternalRequests.length || report.diagnostics.unexpectedPopups) {
      report.errors.push("Browser runtime diagnostics reported console, page, network, HTTP, external-request, or popup failures.");
    }
    if (Date.now() - started > MAX_TOTAL_MS) report.errors.push("Browser inspection exceeded its total runtime budget.");
    if (traceStarted) {
      const tracePath = path.join(outputDir, "trace.zip");
      await context.tracing.stop({ path: tracePath });
      traceStarted = false;
      const traceBytes = fs.statSync(tracePath).size;
      report.traceBytes = traceBytes;
      if (traceBytes > MAX_TRACE_BYTES || screenshotBytes + traceBytes > MAX_EVIDENCE_BYTES) {
        fs.rmSync(tracePath, { force: true });
        report.errors.push("Trace and screenshot evidence exceeded the combined evidence byte budget.");
      }
    }
    report.status = report.errors.length ? "failure" : "success";
  } catch (error) {
    report.errors.push(String(error.message || error).slice(0, 1000));
  } finally {
    if (traceStarted && context) {
      try { await context.tracing.stop({ path: path.join(outputDir, "trace.zip") }); }
      catch (error) { report.errors.push("Trace cleanup failed: " + String(error.message || error).slice(0, 300)); }
    }
    if (context) {
      try { await context.close(); }
      catch (error) { report.errors.push("Browser context cleanup failed: " + String(error.message || error).slice(0, 300)); }
    }
    if (browser) {
      try { await browser.close(); }
      catch (error) { report.errors.push("Browser cleanup failed: " + String(error.message || error).slice(0, 300)); }
    }
    if (server) {
      try { await server.close(); }
      catch (error) { report.errors.push("Development server cleanup failed: " + String(error.message || error).slice(0, 300)); }
    }
    report.finishedAt = new Date().toISOString();
    report.durationMs = Date.now() - started;
    if (report.errors.length) report.status = "failure";
    fs.mkdirSync(outputDir, { recursive: true });
    fs.writeFileSync(path.join(outputDir, "report.json"), JSON.stringify(report, null, 2) + "\n");
  }
  return report;
}

if (require.main === module) {
  runInspection().then(report => {
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    if (report.status !== "success") process.exitCode = 1;
  }).catch(error => {
    process.stderr.write(String(error.message || error) + "\n");
    process.exitCode = 1;
  });
}

module.exports = { validateScenario, runInspection, safeUrl, safeMessage, MAX_ACTIONS, MAX_TOTAL_MS, MAX_EVIDENCE_BYTES };
