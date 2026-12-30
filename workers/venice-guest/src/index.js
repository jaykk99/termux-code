import puppeteer from "@cloudflare/puppeteer";
import { createVeniceGuestCore } from "./core.js";

// Cloudflare Worker entry: the browser launcher is the only platform piece.
// All cap switching, model rotation and HTTP handling live in core.js so the
// same endpoint can be tested with a fake browser and no guest credit spent.
export default createVeniceGuestCore({
  launchBrowser: (env, opts) => puppeteer.launch(env.BROWSER, opts),
  browserLimits: (env) => puppeteer.limits(env.BROWSER),
});
