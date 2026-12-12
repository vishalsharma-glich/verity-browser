
import express from "express";
import { chromium } from "playwright";

const app = express();
app.use(express.json({ limit: "20kb" }));

const PORT = process.env.PORT || 3000;
const SECRET = process.env.BROWSER_SERVER_SECRET;
const TAVILY_KEY = process.env.TAVILY_API_KEY;

let browser = null;
let browserPromise = null;
let browserStarting = false;

// Start Chromium once and reuse it.
async function startBrowser() {
  if (browser && browser.isConnected()) {
    return browser;
  }

  if (browserPromise) {
    return browserPromise;
  }

  browserStarting = true;

  browserPromise = chromium.launch({
    headless: true,
    args: ["--disable-dev-shm-usage"]
  }).then(instance => {
    browser = instance;
    browserStarting = false;

    console.log("[VerityBrowser] Chromium ready.");

    instance.on("disconnected", () => {
      console.log("[VerityBrowser] Chromium disconnected.");
      browser = null;
      browserPromise = null;
    });

    return instance;
  }).catch(error => {
    browserStarting = false;
    browser = null;
    browserPromise = null;

    console.error("[VerityBrowser] Chromium launch failed:", error.message);
    throw error;
  });

  return browserPromise;
}

// Start Chromium in the background.
startBrowser().catch(() => {});

app.get("/", (req, res) => {
  res.json({
    status: "online",
    chromium: browser?.isConnected() ? "ready" : "starting"
  });
});

app.post("/browse", async (req, res) => {
  if (!SECRET || !TAVILY_KEY) {
    return res.status(500).json({
      error: "Server not configured"
    });
  }

  if (req.headers["x-verity-secret"] !== SECRET) {
    return res.status(401).json({
      error: "Unauthorized"
    });
  }

  const query = String(req.body?.query || "").trim();

  if (!query || query.length > 300) {
    return res.status(400).json({
      error: "Invalid query"
    });
  }

  try {
    // 1. Search Tavily.
    const searchResponse = await fetch(
      "https://api.tavily.com/search",
      {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${TAVILY_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          query,
          search_depth: "basic",
          topic: "general",
          max_results: 3,
          include_answer: false
        }),
        signal: AbortSignal.timeout(9000)
      }
    );

    if (!searchResponse.ok) {
      console.error(
        "[VerityBrowser] Tavily status:",
        searchResponse.status
      );

      return res.status(502).json({
        error: "Tavily search failed"
      });
    }

    const searchData = await searchResponse.json();

    // 2. Prepare immediate fallback results.
    const results = (searchData.results || [])
      .slice(0, 3)
      .map(item => ({
        title: String(item.title || "Untitled").slice(0, 200),
        url: String(item.url || "").slice(0, 1000),
        content: String(item.content || "").slice(0, 1800)
      }));

    // 3. Use Chromium if it is ready.
    // Don't wait too long for a cold browser startup.
    let activeBrowser = browser;

    if (!activeBrowser || !activeBrowser.isConnected()) {
      try {
        activeBrowser = await Promise.race([
          startBrowser(),
          new Promise((_, reject) =>
            setTimeout(
              () => reject(new Error("Chromium startup timeout")),
              2000
            )
          )
        ]);
      } catch (error) {
        console.log(
          "[VerityBrowser] Using Tavily summaries:",
          error.message
        );

        return res.json({ results });
      }
    }

    // 4. Read at most two pages.
    const context = await activeBrowser.newContext({
      userAgent: "Mozilla/5.0 (compatible; VerityBot/1.0)"
    });

    try {
      for (const item of results.slice(0, 2)) {
        let page;

        try {
          const url = new URL(item.url);

          // Basic URL safety checks.
          if (
            url.protocol !== "https:" ||
            url.username ||
            url.password ||
            url.hostname === "localhost" ||
            url.hostname.endsWith(".localhost") ||
            url.hostname.endsWith(".local") ||
            /^[0-9.]+$/.test(url.hostname) ||
            url.hostname.includes(":")
          ) {
            continue;
          }

          page = await context.newPage();

          page.setDefaultNavigationTimeout(5000);
          page.setDefaultTimeout(3000);

          await page.goto(url.href, {
            waitUntil: "domcontentloaded",
            timeout: 5000
          });

          const title = await page.title();

          const content = await page.locator("body").innerText({
            timeout: 3000
          });

          if (content && content.trim()) {
            item.title = title.slice(0, 200) || item.title;
            item.content = content.slice(0, 1800);
          }

          console.log("[VerityBrowser] Read:", item.url);

        } catch (error) {
          console.log(
            "[VerityBrowser] Page skipped:",
            error.message
          );
        } finally {
          if (page) {
            await page.close().catch(() => {});
          }
        }
      }
    } finally {
      await context.close().catch(() => {});
    }

    console.log(
      "[VerityBrowser] Search completed:",
      query,
      "| Results:",
      results.length
    );

    return res.json({ results });

  } catch (error) {
    console.error("[VerityBrowser] Request failed:", error);

    return res.status(500).json({
      error: "Browser request failed"
    });
  }
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`[VerityBrowser] Server running on port ${PORT}`);
});
