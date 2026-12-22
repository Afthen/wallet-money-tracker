"use strict";

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const MIME_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".manifest": "application/manifest+json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json"
};

function isWithinRoot(root, candidate) {
  return candidate === root || candidate.startsWith(root + path.sep);
}

function sendText(response, status, message, extraHeaders = {}) {
  response.writeHead(status, {
    "Cache-Control": "no-store",
    "Content-Type": "text/plain; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders
  });
  response.end(message);
}

function readAllowedAssets(root) {
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(root, "agent-repo.json"), "utf8"));
  } catch (error) {
    throw new Error("Cannot read agent-repo.json Pages allowlist: " + error.message);
  }

  const assets = manifest.pages && manifest.pages.assets;
  if (!Array.isArray(assets) || assets.length === 0) {
    throw new Error("agent-repo.json pages.assets must be a non-empty array.");
  }

  const forbiddenFiles = new Set([
    "agent-repo.json",
    "AGENTS.md",
    "AGENTS.index.json",
    "CORE_RULES.md",
    "README.md",
    "existing-google-sheets-wallet-money-tracker-formula.txt"
  ]);
  const forbiddenDirectories = [".github", "src", "tests", "scripts", "types", "node_modules", "_site"];
  const publicRootFiles = new Set(["index.html", "manifest.json", "service-worker.js", "goals.js"]);
  const publicAssetDirectories = new Set(["css", "js", "icons", "design"]);
  const allowed = new Map();
  for (const relativePath of assets) {
    const segments = typeof relativePath === "string" ? relativePath.split("/") : [];
    if (typeof relativePath !== "string" || !relativePath || path.isAbsolute(relativePath) || relativePath.includes("\\") ||
        segments.some(segment => !segment || segment === "." || segment === "..")) {
      throw new Error("Unsafe Pages asset path: " + relativePath);
    }
    if (forbiddenFiles.has(relativePath) || forbiddenDirectories.some(directory =>
      relativePath === directory || relativePath.startsWith(directory + "/")
    )) {
      throw new Error("Repository-only or private path cannot be served: " + relativePath);
    }

    if (!publicRootFiles.has(relativePath) && !publicAssetDirectories.has(segments[0])) {
      throw new Error("Non-app repository path cannot be served: " + relativePath);
    }

    const target = path.resolve(root, relativePath);
    if (!isWithinRoot(root, target)) {
      throw new Error("Pages asset escapes the repository root: " + relativePath);
    }

    let actualPath;
    try {
      actualPath = fs.realpathSync(target);
    } catch (error) {
      throw new Error("Cannot resolve Pages asset " + relativePath + ": " + error.message);
    }
    if (!isWithinRoot(root, actualPath) || actualPath !== target) {
      throw new Error("Pages asset must resolve to a regular file inside the repository root: " + relativePath);
    }
    if (!fs.lstatSync(target).isFile()) {
      throw new Error("Pages asset is not a regular file: " + relativePath);
    }

    const normalized = path.relative(root, target).split(path.sep).join("/");
    if (allowed.has(normalized)) {
      throw new Error("Duplicate Pages asset path: " + normalized);
    }
    allowed.set(normalized, actualPath);
  }
  if (!allowed.has("index.html")) throw new Error("Pages allowlist must include index.html.");
  return allowed;
}

async function startDevServer(options = {}) {
  const root = fs.realpathSync(options.root || path.resolve(__dirname, ".."));
  const allowedAssets = readAllowedAssets(root);
  const host = options.host || "localhost";
  if (!["localhost", "127.0.0.1", "::1"].includes(host)) {
    throw new Error("The development server must bind to a loopback host.");
  }
  const port = options.port ?? Number(process.env.PORT || 5173);

  const server = http.createServer((request, response) => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      sendText(response, 405, "Method not allowed", { Allow: "GET, HEAD" });
      return;
    }

    let pathname;
    try {
      pathname = decodeURIComponent(new URL(request.url || "/", "http://localhost").pathname);
    } catch {
      sendText(response, 400, "Invalid request path");
      return;
    }

    if (pathname === "/") pathname = "/index.html";
    const target = path.resolve(root, "." + pathname);
    if (!isWithinRoot(root, target)) {
      sendText(response, 403, "Forbidden");
      return;
    }

    const relativePath = path.relative(root, target).split(path.sep).join("/");
    const allowlistedPath = allowedAssets.get(relativePath);
    if (!allowlistedPath) {
      sendText(response, 404, "Not found");
      return;
    }

    fs.realpath(allowlistedPath, (realpathError, actualPath) => {
      if (realpathError) {
        sendText(response, 404, "Not found");
        return;
      }
      if (!isWithinRoot(root, actualPath) || actualPath !== allowlistedPath) {
        sendText(response, 403, "Forbidden");
        return;
      }

      fs.stat(actualPath, (statError, stats) => {
        if (statError || !stats.isFile()) {
          sendText(response, 404, "Not found");
          return;
        }

        response.writeHead(200, {
          "Cache-Control": "no-store",
          "Content-Length": stats.size,
          "Content-Type": MIME_TYPES[path.extname(actualPath).toLowerCase()] || "application/octet-stream",
          "X-Content-Type-Options": "nosniff"
        });
        if (request.method === "HEAD") {
          response.end();
          return;
        }

        const stream = fs.createReadStream(actualPath);
        stream.on("error", () => {
          if (response.headersSent) response.destroy();
          else sendText(response, 500, "Unable to read file");
        });
        stream.pipe(response);
      });
    });
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    await new Promise(resolve => server.close(resolve));
    throw new Error("The development server did not bind to a TCP port.");
  }

  return {
    host,
    port: address.port,
    url: `http://${host}:${address.port}/`,
    close: () => new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    })
  };
}

if (require.main === module) {
  startDevServer().then(({ url }) => {
    process.stdout.write(`Wallet Money Tracker development server: ${url}\nPress Ctrl+C to stop.\n`);
  }).catch(error => {
    process.stderr.write(`Unable to start development server: ${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { startDevServer };
