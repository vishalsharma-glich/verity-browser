import express from "express";
import { chromium } from "playwright";
import dns from "node:dns/promises";
import net from "node:net";
import ipaddr from "ipaddr.js";

const app = express();
app.use(express.json({ limit: "10kb" }));

const PORT = process.env.PORT || 3000;
const SECRET = process.env.BROWSER_SERVER_SECRET;

let activeRequests = 0;
const MAX_CONCURRENT_REQUESTS = 2;

function isPublicIP(address) {
  try {
    return ipaddr.parse(address).range() === "unicast";
  } catch {
    return false;
  }
}

async function validateURL(value) {
  value = String(value || "").trim();

  if (!/^https?:\/\//i.test(value)) {
    value = "https://" + value;
  }

  let url;

  try {
    url = new URL(value);
  } catch {
    throw new Error("Invalid website URL.");
  }

  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("Only HTTP and HTTPS are allowed.");
  }

  if (url.username || url.password) {
    throw new Error("Website credentials are not allowed.");
  }

  if (url.port && !["80", "443"].includes(url.port)) {
    throw new Error("Website port is not allowed.");
  }

  const hostname = url.hostname.toLowerCase();

  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    hostname === "metadata.google.internal"
  ) {
    throw new Error("This website address is not allowed.");
  }

  if (net.isIP(hostname)) {
    if (!isPublicIP(hostname)) {
      throw new Error("Private network addresses are blocked.");
    }
  } else {
    let addresses;

    try {
      addresses = await dns.lookup(hostname, {
        all: true
      });
    } catch {
      throw new Error("Could not resolve website address.");
    }

    if (
      !addresses.length ||
      addresses.some(entry => !isPublicIP(entry.address))
    ) {
      throw new Error("This website address is not allowed.");
    }
  }

  return url.href;
}

// Health check
app.get("/", (req, res) => {
  res.json({
    status: "Online",
    browser: "Chrome Beta",
    searchProvider: "None"
  });
});

// Browser endpoint
app.post("/browse", async (req, res) => {

  if (!SECRET) {
    return res.status(500).json({
      error: "Browser server secret is missing."
    });
  }

  if (req.headers["x-verity-secret"] !== SECRET) {
    return res.status(401).json({
      error: "Unauthorized."
    });
  }

  if (activeRequests >= MAX_CONCURRENT_REQUESTS) {
    return res.status(429).json({
      error: "Browser is busy. Try again shortly."
    });
  }

  const input = String(req.body?.url || "").trim();

  if (!input || input.length > 1000) {
    return res.status(400).json({
      error: "Enter a valid website URL."
    });
  }

  activeRequests++;

  let browser;
  let context;

  try {

    // Validate requested URL
    const safeURL = await validateURL(input);

    // Launch Chrome Beta
    browser = await chromium.launch({
      channel: "chrome-beta",
      headless: true,
      args: [
        "--no-sandbox",
        "--disable-dev-shm-usage"
      ]
    });

    // Browser context
    context = await browser.newContext({
      javaScriptEnabled: true,
      acceptDownloads: false,
      serviceWorkers: "block"
    });

    const page = await context.newPage();

    page.setDefaultNavigationTimeout(30000);
    page.setDefaultTimeout(10000);

    // Navigate to website
    try {

      await page.goto(safeURL, {
        waitUntil: "commit",
        timeout: 30000
      });

      // Allow page content to appear
      await page.waitForTimeout(3000);

    } catch (error) {

      console.error(
        "[VerityBrowser] Navigation failed:",
        error.message
      );

      throw new Error(
        "Website failed to load: " + error.message
      );
    }

    // Extract website title
    const title = await page.evaluate(() => {
      return (
        document.title ||
        document.querySelector(
          'meta[property="og:title"]'
        )?.content ||
        document.querySelector("h1")?.innerText ||
        "Untitled page"
      );
    });

    // Wait briefly for dynamically rendered content
await page.waitForLoadState("domcontentloaded", {
  timeout: 10000
}).catch(() => {});

await page.waitForTimeout(5000);

// Extract visible page text
const content = await page.evaluate(() => {
  return document.body?.innerText || "";
});

const finalContent = content.trim()
  ? content.slice(0, 12000)
  : "Roblox loaded, but no readable text was found.";

    // Prepare result
    const result = {
      title: String(title).slice(0, 200),

      url: page.url().slice(0, 1000),

      content: String(
        content || "No readable page text found."
      ).slice(0, 12000)
    };

    console.log(
      "[VerityBrowser] Loaded:",
      result.url
    );

    return res.json({
      results: [result]
    });

  } catch (error) {

    console.error(
      "[VerityBrowser] Error:",
      error.message
    );

    return res.status(500).json({
      error: error.message || "Could not load website."
    });

  } finally {

    if (context) {
      await context.close().catch(() => {});
    }

    if (browser) {
      await browser.close().catch(() => {});
    }

    activeRequests--;
  }
});

// Start server
app.listen(PORT, "0.0.0.0", () => {
  console.log(
    `[VerityBrowser] Chrome Beta server running on port ${PORT}`
  );
});
