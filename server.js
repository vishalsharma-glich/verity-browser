import express from "express";

const app = express();
app.use(express.json({ limit: "20kb" }));

const PORT = process.env.PORT || 3000;
const SECRET = process.env.BROWSER_SERVER_SECRET;
const TAVILY_KEY = process.env.TAVILY_API_KEY;

app.get("/", (req, res) => {
  res.json({
    status: "online",
    search: "ready"
  });
});

app.post("/browse", async (req, res) => {
  // Check server configuration.
  if (!SECRET || !TAVILY_KEY) {
    return res.status(500).json({
      error: "Server not configured"
    });
  }

  // Authenticate the Netlify proxy.
  if (req.headers["x-verity-secret"] !== SECRET) {
    return res.status(401).json({
      error: "Unauthorized"
    });
  }

  // Validate the search query.
  const query = String(req.body?.query || "").trim();

  if (!query || query.length > 300) {
    return res.status(400).json({
      error: "Invalid query"
    });
  }

  try {
    // Search Tavily directly. No Chromium startup or page loading.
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
        signal: AbortSignal.timeout(8000)
      }
    );

    if (!searchResponse.ok) {
      console.error(
        "[VerityBrowser] Tavily returned:",
        searchResponse.status
      );

      return res.status(502).json({
        error: "Tavily search failed"
      });
    }

    const searchData = await searchResponse.json();

    // Format results for the existing Roblox browser GUI.
    const results = (searchData.results || [])
      .slice(0, 3)
      .map(item => {
        let safeUrl = "";

        try {
          const parsedUrl = new URL(String(item.url || ""));

          if (
            parsedUrl.protocol === "https:" ||
            parsedUrl.protocol === "http:"
          ) {
            safeUrl = parsedUrl.href.slice(0, 1000);
          }
        } catch {
          // Ignore invalid URLs.
        }

        return {
          title: String(item.title || "Untitled page").slice(0, 200),
          url: safeUrl,
          content: String(item.content || "").slice(0, 1800)
        };
      })
      .filter(item => item.url);

    console.log(
      "[VerityBrowser] Search completed:",
      query,
      "| Results:",
      results.length
    );

    return res.json({ results });

  } catch (error) {
    console.error(
      "[VerityBrowser] Request failed:",
      error.message
    );

    if (error.name === "TimeoutError") {
      return res.status(504).json({
        error: "Search timed out. Please try again."
      });
    }

    return res.status(500).json({
      error: "Browser request failed"
    });
  }
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(
    `[VerityBrowser] Search server running on port ${PORT}`
  );
});
