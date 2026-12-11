
import express from "express";
import { chromium } from "playwright";

const app = express();
app.use(express.json({ limit: "20kb" }));

const PORT = process.env.PORT || 3000;
const SECRET = process.env.BROWSER_SERVER_SECRET;
const TAVILY_KEY = process.env.TAVILY_API_KEY;

app.post("/browse", async (req, res) => {
  if (!SECRET || !TAVILY_KEY) {
    return res.status(500).json({ error: "Server not configured" });
  }

  if (req.headers["x-verity-secret"] !== SECRET) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const query = String(req.body?.query || "").trim();

  if (!query || query.length > 300) {
    return res.status(400).json({ error: "Invalid query" });
  }

  let browser;

  try {
    // Search the web.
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
          max_results: 4
        }),
        signal: AbortSignal.timeout(15000)
      }
    );

    if (!searchResponse.ok) {
      throw new Error("Search provider failed");
    }

    const searchData = await searchResponse.json();

    // Open pages in invisible Chromium.
    browser = await chromium.launch({ headless: true });

    const page = await browser.newPage({
      userAgent: "Mozilla/5.0 (compatible; VerityBot/1.0)"
    });

    const results = [];

    for (const item of (searchData.results || []).slice(0, 4)) {
      try {
        const url = new URL(item.url);

        // Only allow ordinary public web URLs.
        if (
          !["https:", "http:"].includes(url.protocol) ||
          url.username ||
          url.password ||
          ["localhost", "127.0.0.1", "::1"].includes(url.hostname)
        ) {
          continue;
        }

        await page.goto(url.href, {
          waitUntil: "domcontentloaded",
          timeout: 12000
        });

        const content = await page.locator("body").innerText({
          timeout: 5000
        });

        results.push({
          title: (await page.title()).slice(0, 200),
          url: url.href.slice(0, 1000),
          content: content.slice(0, 5000)
        });

      } catch (error) {
        console.log("[VerityBrowser] Could not read page:", error.message);
      }
    }

    return res.json({ results });

  } catch (error) {
    console.error("[VerityBrowser]", error);
    return res.status(500).json({
      error: "Browser request failed"
    });
  } finally {
    if (browser) {
      await browser.close();
    }
  }
});

app.get("/", (req, res) => {
  res.send("Verity browser server is running.");
});

app.listen(PORT, () => {
  console.log(`Verity browser running on port ${PORT}`);
});
