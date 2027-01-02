import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import puppeteer from "puppeteer-core";
import { createVeniceGuestCore } from "./src/core.js";

const PORT = Number(process.env.PORT || 8788);
const HOST = process.env.HOST || "127.0.0.1";
const TOKEN = String(process.env.VENICE_RUNNER_TOKEN || "");
if (TOKEN.length < 32) {
  throw new Error("VENICE_RUNNER_TOKEN must be set to a random secret of at least 32 characters");
}

function authorized(value) {
  const supplied = Buffer.from(String(value || "").replace(/^Bearer\s+/i, ""));
  const expected = Buffer.from(TOKEN);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

const core = createVeniceGuestCore({
  launchBrowser: async () => puppeteer.launch({
    headless: true,
    executablePath: process.env.CHROME_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
    timeout: 30000,
  }),
  browserLimits: null,
});

const server = createServer(async (incoming, outgoing) => {
  if (!authorized(incoming.headers.authorization)) {
    outgoing.writeHead(401, { "content-type": "application/json", "cache-control": "no-store" });
    outgoing.end(JSON.stringify({ ok: false, error: "Unauthorized" }));
    return;
  }
  const chunks = [];
  for await (const chunk of incoming) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const headers = new Headers();
  for (const [key, value] of Object.entries(incoming.headers)) {
    if (Array.isArray(value)) headers.set(key, value.join(", "));
    else if (value !== undefined) headers.set(key, value);
  }
  headers.delete("host");
  const url = new URL(incoming.url || "/", `http://${HOST}:${PORT}`);
  const request = new Request(url, {
    method: incoming.method,
    headers,
    ...(incoming.method === "GET" || incoming.method === "HEAD" ? {} : { body, duplex: "half" }),
  });
  try {
    const response = await core.fetch(request, {});
    outgoing.writeHead(response.status, Object.fromEntries(response.headers.entries()));
    if (!response.body) return outgoing.end();
    const reader = response.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!outgoing.write(Buffer.from(value))) await new Promise((resolve) => outgoing.once("drain", resolve));
    }
    outgoing.end();
  } catch (error) {
    if (!outgoing.headersSent) outgoing.writeHead(500, { "content-type": "application/json" });
    outgoing.end(JSON.stringify({ ok: false, error: String(error?.message || error) }));
  }
});

server.listen(PORT, HOST, () => {
  process.stdout.write(`venice-guest local runner listening on http://${HOST}:${PORT}\n`);
});
