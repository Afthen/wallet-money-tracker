"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { startDevServer } = require("../scripts/dev-server");

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wmt-dev-server-"));
  const secret = path.join(path.dirname(root), path.basename(root) + "-secret.txt");
  await fs.writeFile(path.join(root, "index.html"), "<main>Wallet</main>");
  await fs.mkdir(path.join(root, "css"));
  await fs.writeFile(path.join(root, "css", "app.css"), "body { margin: 0; }");
  await fs.writeFile(secret, "outside-root");
  const server = await startDevServer({ root, host: "127.0.0.1", port: 0 });
  t.after(async () => {
    await server.close();
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(secret, { force: true });
  });
  return { root, secret, server };
}

test("serves the app shell and assets with correct MIME types and no-store headers", async t => {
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

  const head = await fetch(server.url, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
});

test("rejects traversal, missing files, and unsupported methods", async t => {
  const { server, secret } = await fixture(t);
  const traversal = await fetch(new URL("%2e%2e%2f" + path.basename(secret), server.url));
  assert.equal(traversal.status, 403);
  assert.notEqual(await traversal.text(), "outside-root");

  const missing = await fetch(new URL("missing.js", server.url));
  assert.equal(missing.status, 404);

  const post = await fetch(server.url, { method: "POST" });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get("allow"), "GET, HEAD");
});
