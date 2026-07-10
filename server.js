require("dotenv").config();
const express = require("express");
const getSpotlightAnimes = require("./homePage/homePage");
const getAzList = require("./azList/azList");
const getAnimeEpisodes = require("./episodes/episodes");
const getAnimeQtip = require("./qTip/qTip");
const getAnimeInfo = require("./anime/anime");
const getSearchResults = require("./search/search");
const getSearchSuggestion = require("./suggestions/suggestions");
const getProducerAnimes = require("./producer/producer");
const getGenreAnimes = require("./genre/genre");
const getCategoryAnimes = require("./category/category");
const getSchedule = require("./schedule/schedule");
const getNextEpisodeSchedule = require("./nextEpisode/nextEpisode");
const getEpisodeServers = require("./episodeServers/episodeServers");
const getEpisodeSources = require("./episodeSources/episodeSources");


const cors = require("cors");
const app = express();
const allowedOrigins = [
  "https://yoanime.me",
  "https://www.yoanime.me",
  "https://yoanime2.vercel.app",
  "http://localhost:3000",
  "http://localhost:3001" 
];

app.use(cors({
  origin: function (origin, callback) {
    // Allow requests with no origin (Postman, mobile apps, server-to-server)
    if (!origin) return callback(null, true);

    if (allowedOrigins.includes(origin)) {
      return callback(null, true);
    }

    return callback(new Error("Not allowed by CORS"));
  }
}));

app.use((req, res, next) => {
  const origin = req.headers.origin;

  if (
    process.env.NODE_ENV === "production" &&
    origin &&
    !allowedOrigins.includes(origin)
  ) {
    return res.status(403).json({
      success: false,
      message: "Forbidden"
    });
  }

  next();
});

// Shared-secret check — every request from your own frontend attaches this
// header (see components/utils/apiConfig.js on the frontend). Requests
// missing it, or with the wrong value, are rejected before reaching any
// route. This is visible in the browser (Network tab, shipped JS) since
// it's called directly from client-side code — it stops casual URL-copy
// abuse and blind bots/scanners, not a determined person who reads it out
// of a real request and replays it with curl. Combined with the origin
// check above, this meaningfully raises the bar against the overwhelming
// majority of unwanted automated traffic.
app.use((req, res, next) => {
  const provided = req.headers["x-internal-secret"];
  const expected = process.env.INTERNAL_API_SECRET;

  if (!expected) {
    // Fail safe: if the secret isn't configured on this deployment at all,
    // don't silently allow everything through — that would defeat the
    // whole point. Misconfiguration should be loud, not invisible.
    console.error("INTERNAL_API_SECRET is not set on this deployment.");
    return res.status(500).json({ success: false, message: "Server misconfigured" });
  }

  if (provided !== expected) {
    return res.status(401).json({ success: false, message: "Unauthorized" });
  }

  next();
});

// Sets Cache-Control so Vercel's Edge Network can serve repeat requests for
// the SAME url (path + query) directly from the CDN — the function itself
// isn't invoked again until the cache entry expires. This is what actually
// reduces Edge Requests/Function Invocations, on top of the in-memory
// SimpleCache inside each scraper file (which only helps once the function
// has already been invoked).
//
// stale-while-revalidate lets the CDN serve a slightly-stale response
// instantly while it refreshes in the background, so visitors never wait
// on a slow scrape just because the cache expired a moment earlier.
function cacheControl(maxAgeSeconds, staleSeconds = maxAgeSeconds) {
  return (req, res, next) => {
    res.set(
      "Cache-Control",
      `public, s-maxage=${maxAgeSeconds}, stale-while-revalidate=${staleSeconds}`
    );
    next();
  };
}

const PORT = process.env.PORT || 3001; // 3001, not 3000 — avoids clashing with Next.js's own default dev port

app.get("/api/home", cacheControl(600, 300), async (req, res) => {
  try {
    const result = await getSpotlightAnimes(); // your scraper function

    res.json(result);
  } catch (err) {
    res.status(500).json({
      success: false,
      message: err.message,
    });
  }
});

app.get("/api/azlist/:sortOption", cacheControl(1800, 600), async (req, res) => {
  try {
    const { sortOption } = req.params;
    const page = parseInt(req.query.page) || 1;

    const result = await getAzList(sortOption, page);

    res.json(result);
  } catch (err) {
    res.status(500).json({
      success: false,
      message: err.message,
    });
  }
});

app.get("/api/anime/:animeId/episodes", cacheControl(900, 300), async (req, res) => {
  try {
    const { animeId } = req.params;

    const result =
      await getAnimeEpisodes(animeId);

    res.json(result);
  } catch (err) {
    res.status(500).json({
      success: false,
      message: err.message,
    });
  }
});

app.get("/api/qtip/:animeId", cacheControl(300, 120), async (req, res) => {
  try {
    const result = await getAnimeQtip(
      req.params.animeId
    );

    res.json(result);
  } catch (err) {
    res.status(500).json({
      success: false,
      message: err.message,
    });
  }
});

app.get("/api/anime/:animeId", cacheControl(1800, 600), async (req, res) => {
  try {
    const result = await getAnimeInfo(
      req.params.animeId
    );

    res.json(result);
  } catch (err) {
    res.status(500).json({
      success: false,
      message: err.message,
    });
  }
});

// Short CDN cache — search has a large query permutation space, but repeat
// identical searches (e.g. someone refreshing, or two users searching the
// same term) within 2 minutes are still served instantly from the edge.
app.get("/api/search", cacheControl(120, 60), async (req, res) => {
  try {
    const q = req.query;

    // Filter.jsx sends separate year/month/day fields — combine into the
    // YYYY-MM-DD format search.js's start_date/end_date params expect.
    const buildDate = (year, month, day) => {
      if (!year) return "";
      return `${year}-${month || "0"}-${day || "0"}`;
    };

    const params = {
      q: q.q || q.keyword || "",
      page: q.page || 1,
      sort: q.sort || "",
      score: q.score || "",
      start_date: buildDate(q.start_year, q.start_month, q.start_day),
      end_date: buildDate(q.end_year, q.end_month, q.end_day),
      genres: q.genre || "", // Filter.jsx sends numeric genre IDs as "genre" (singular)
      type: q.type || "",
      season: q.season || "",
      year: q.year || "",
      status: q.status || "",
      language: q.language || "",
      rated: q.rated || "",
      source: q.source || "",
      ep_min: q.ep_min || "",
      ep_max: q.ep_max || "",
    };

    const result = await getSearchResults(params);
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.get("/api/search/suggestion", cacheControl(300, 120), async (req, res) => {
  try {
    const result = await getSearchSuggestion(req.query.q || "");
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.get("/api/producer/:name", cacheControl(1800, 600), async (req, res) => {
  try {
    const result = await getProducerAnimes(req.params.name, req.query.page || 1);
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.get("/api/genre/:name", cacheControl(1800, 600), async (req, res) => {
  try {
    const result = await getGenreAnimes(req.params.name, req.query.page || 1);
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.get("/api/category/:name", cacheControl(600, 300), async (req, res) => {
  try {
    const result = await getCategoryAnimes(req.params.name, req.query.page || 1);
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.get("/api/schedule", cacheControl(1200, 300), async (req, res) => {
  try {
    const { date, tzOffset } = req.query;

    const tz = tzOffset !== undefined ? Number(tzOffset) : -330;

    // date is optional — omit it to get all 7 days
    const result = await getSchedule(date || null, tz);
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.get("/api/anime/:animeId/next-episode-schedule", cacheControl(300, 120), async (req, res) => {
  try {
    const { animeId } = req.params;

    const data = await getNextEpisodeSchedule(animeId);

    if (!data.success) {
      return res.status(404).json(data);
    }

    res.json(data);
  } catch (error) {
    // console.error(error);

    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
});

app.get("/api/episode/servers", cacheControl(900, 300), async (req, res) => {
  try {
    const { animeEpisodeId } = req.query;

    if (!animeEpisodeId || typeof animeEpisodeId !== "string") {
      return res.status(400).json({
        success: false,
        message: "animeEpisodeId is required (anime-id/ep-1)"
      });
    }

    const result = await getEpisodeServers(animeEpisodeId);

    return res.json(result);

  } catch (err) {
    return res.status(500).json({
      success: false,
      message: err.message
    });
  }
});

// Intentionally NOT CDN-cached — episode source/embed URLs can be
// time-limited tokens from the underlying provider. Caching this response
// at the edge risks serving an expired/broken video link to many users at
// once. episodeSources.js already has its own short-TTL in-memory cache
// with a proper cache-key per server+category, which is the safer place
// for this kind of caching given the token-expiry risk.
app.get('/api/episode/sources', async (req, res) => {
  const { animeEpisodeId, server, category } = req.query; // ✅ read category
  const result = await getEpisodeSources(animeEpisodeId, server || null, category || null);
  res.json(result);
});

if (process.env.NODE_ENV !== "production") {
  app.listen(PORT, () => {
    // console.log(`Server running on http://localhost:${PORT}`);
  });
}

// Explicitly never cached — the whole point is a different anime each time.
app.get("/api/random", cacheControl(0, 0), async (req, res) => {
  try {
    const letters = ["all", "a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l",
      "m", "n", "o", "p", "q", "r", "s", "t", "u", "v", "w", "x", "y", "z"];
    const randomLetter = letters[Math.floor(Math.random() * letters.length)];

    const result = await getAzList(randomLetter, 1);
    const animes = result?.data?.animes || result?.animes || [];
    if (!animes.length) {
      return res.status(404).json({ success: false, message: "No anime found" });
    }

    const pick = animes[Math.floor(Math.random() * animes.length)];
    const episodesResult = await getAnimeEpisodes(pick.id);
    const episodes = episodesResult?.data?.episodes || [];

    if (!episodes.length) {
      return res.status(404).json({ success: false, message: "No episodes found for random pick" });
    }

    res.json({
      success: true,
      data: { animeId: pick.id, episodeId: episodes[0].episodeId },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = app;
