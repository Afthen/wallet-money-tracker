const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const ts = require("typescript");

test("strict TypeScript domain contracts compile without diagnostics", () => {
  const configPath = path.resolve(__dirname, "..", "tsconfig.json");
  const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
  assert.equal(configFile.error, undefined, "TypeScript configuration must be readable");

  const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, path.dirname(configPath));
  const program = ts.createProgram(parsed.fileNames, parsed.options);
  const diagnostics = [...parsed.errors, ...ts.getPreEmitDiagnostics(program)];
  const message = ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCurrentDirectory: ts.sys.getCurrentDirectory,
    getCanonicalFileName: fileName => fileName,
    getNewLine: () => ts.sys.newLine
  });

  assert.equal(diagnostics.length, 0, message);
});

test("strict service-worker TypeScript source compiles without diagnostics", () => {
  const configPath = path.resolve(__dirname, "..", "tsconfig.service-worker.json");
  const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
  assert.equal(configFile.error, undefined, "Service-worker TypeScript configuration must be readable");

  const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, path.dirname(configPath));
  const program = ts.createProgram(parsed.fileNames, parsed.options);
  const diagnostics = [...parsed.errors, ...ts.getPreEmitDiagnostics(program)];
  const message = ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCurrentDirectory: ts.sys.getCurrentDirectory,
    getCanonicalFileName: fileName => fileName,
    getNewLine: () => ts.sys.newLine
  });

  assert.equal(diagnostics.length, 0, message);
});
