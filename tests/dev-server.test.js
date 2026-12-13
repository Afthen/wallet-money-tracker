"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { startDevServer } = require("../scripts/dev-server");

async function fixture(t, assets = ["index.html", "css/app.css", "design/round-1/choice-1.html"]) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wmt-dev-server-"));
  await fs.writeFile(path.join(root, "agent-repo.json"), JSON.stringify({ pages: { assets } }));
  await fs.writeFile(path.join(root, "index.html"), "<main>Wallet</main>");
  await fs.mkdir(path.join(root, "css"));
  await fs.writeFile(path.join(root, "css", "app.css"), "body { margin: 0; }");
  await fs.mkdir(path.join(root, "design", "round-1"), { recursive: true });
  await fs.writeFile(path.join(root, "design", "round-1", "choice-1.html"), "<main>Design preview</main>");
  await fs.mkdir(path.join(root, "src"));
  await fs.writeFile(path.join(root, "src", "app.ts"), "private source");
  await fs.writeFile(path.join(root, "README.md"), "private documentation");
  await fs.writeFile(path.join(root, "existing-google-sheets-wallet-money-tracker-formula.txt"), "private reference");
  const server = await startDevServer({ root, host: "127.0.0.1", port: 0 });
  t.after(async () => {
    await server.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  return { root, server };
}

test("serves only allowlisted app assets with correct MIME types and no-store headers", async t => {
  const { server } = await fixture(t);
  const page = await fetch(server.url);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type"), /^text\/html/);
  assert.equal(page.headers.get("cache-control"), "no-store");
  assert.equal(page.headers.get("x-content-type-options"), "nosniff");
  assert.equal(await page.text(), "<main>Wallet</main>");

  const css = await fetch(new URL("css/app.css", server.url));
  assert.equal(css.status, 200);
  assert.match(css.headers.get("content-type"), /^text\/css/);
  assert.equal(await css.text(), "body { margin: 0; }");

  for (const privatePath of [
    "agent-repo.json",
    "README.md",
    "src/app.ts",
    "existing-google-sheets-wallet-money-tracker-formula.txt"
  ]) {
    const response = await fetch(new URL(privatePath, server.url));
    assert.equal(response.status, 404, privatePath + " must not be served by the local preview.");
  }

  const preview = await fetch(new URL("design/round-1/choice-1.html", server.url));
  assert.equal(preview.status, 200);
  assert.match(preview.headers.get("content-type"), /^text\/html/);
  assert.equal(await preview.text(), "<main>Design preview</main>");

  const head = await fetch(server.url, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
});

test("rejects traversal, missing files, and unsupported methods", async t => {
  const { server } = await fixture(t);
  await assert.rejects(startDevServer({ root: path.resolve(__dirname, ".."), host: "0.0.0.0", port: 0 }), /loopback host/);
  const traversal = await fetch(new URL("%2e%2e%2fREADME.md", server.url));
  assert.notEqual(traversal.status, 200);
  assert.notEqual(await traversal.text(), "private documentation");

  const missing = await fetch(new URL("missing.js", server.url));
  assert.equal(missing.status, 404);

  const post = await fetch(server.url, { method: "POST" });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get("allow"), "GET, HEAD");
});

test("rejects private repository paths even if the manifest lists them", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wmt-dev-server-private-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, "index.html"), "<main>Wallet</main>");
  await fs.writeFile(path.join(root, "README.md"), "private documentation");
  await fs.writeFile(path.join(root, "agent-repo.json"), JSON.stringify({ pages: { assets: ["index.html", "README.md"] } }));
  await assert.rejects(startDevServer({ root, host: "127.0.0.1", port: 0 }), /private path cannot be served/);
  await fs.writeFile(path.join(root, "package.json"), "{}");
  await fs.writeFile(path.join(root, "agent-repo.json"), JSON.stringify({ pages: { assets: ["index.html", "package.json"] } }));
  await assert.rejects(startDevServer({ root, host: "127.0.0.1", port: 0 }), /Non-app repository path cannot be served/);
});

test("rejects unsafe or duplicate allowlist entries before listening", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wmt-dev-server-invalid-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, "agent-repo.json"), JSON.stringify({ pages: { assets: ["../secret.txt"] } }));
  await assert.rejects(startDevServer({ root, host: "127.0.0.1", port: 0 }), /Unsafe Pages asset path/);
  await fs.writeFile(path.join(root, "index.html"), "test");
  await fs.writeFile(path.join(root, "agent-repo.json"), JSON.stringify({ pages: { assets: ["index.html", "index.html"] } }));
  await assert.rejects(startDevServer({ root, host: "127.0.0.1", port: 0 }), /Duplicate Pages asset path/);
  await fs.writeFile(path.join(root, "private.txt"), "private");
  await fs.mkdir(path.join(root, "css"));
  await fs.symlink(path.join(root, "private.txt"), path.join(root, "css", "linked.css"));
  await fs.writeFile(path.join(root, "agent-repo.json"), JSON.stringify({ pages: { assets: ["css/linked.css"] } }));
  await assert.rejects(startDevServer({ root, host: "127.0.0.1", port: 0 }), /regular file/);
});
