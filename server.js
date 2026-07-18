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
const getDirectServers = require("./directServers/resolveDirectServers");
const getDownloadLinks = require("./downloadLinks/downloadLinks");
const { handleHlsProxy } = require("./proxy/hlsProxy");


const cors = require("cors");
const rateLimit = require("express-rate-limit");
const helmet = require("helmet");
const app = express();

// Standard security headers (X-Content-Type-Options, X-Frame-Options,
// etc.) — previously missing from this server entirely. Disabled
// contentSecurityPolicy/crossOriginResourcePolicy defaults here since
// this is a JSON API consumed cross-origin by the Next.js proxy, not an
// HTML-serving app — helmet's stricter defaults for those two are meant
// for apps rendering their own pages and would have no benefit (and
// some risk of unexpected header conflicts) here.
app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: false }));

// Trusts x-forwarded-for from exactly one hop in front of this server —
// our own Next.js proxy (see /api/scraper/[...path]/route.js), which
// forwards the real visitor's IP. Without this, the rate limiter below
// (and req.ip generally) would only ever see the proxy's own outbound
// connection, bucketing every real visitor under one shared IP instead
// of individually.
app.set("trust proxy", 1);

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

// In-memory (per warm instance) rate limit — not perfectly accurate
// across multiple concurrent serverless instances, but a real, previously
// entirely missing layer of protection: this API has no auth (by design —
// it's public scrape data, same as what a browser already fetches to
// render the site), so without ANY rate limit, a script could hit it as
// as fast as the network allows. Now correctly keyed per real visitor
// (see trust proxy + the forwarded-IP fix in the Next.js proxy) rather
// than accidentally bucketing all traffic under this server's own
// connecting IP. 200 requests/minute per IP comfortably covers real
// covers real browsing (hovering many cards, switching servers/episodes
// rapidly) while blocking bulk scripted scraping.
app.use(rateLimit({
  windowMs: 60 * 1000,
  limit: 200,
  standardHeaders: true,
  legacyHeaders: false,
  // The HLS proxy gets its own, much more generous limiter below — a
  // single episode alone is easily 100-250+ segment requests (plus key/
  // init-chunk fetches, plus quality-switch re-fetches), which this
  // JSON-API-oriented limit was never sized for.
  skip: (req) => req.path.startsWith("/api/proxy/"),
  message: { success: false, message: "Too many requests — please slow down." },
}));

// Segment/manifest traffic for one actively-playing episode is a LOT of
// requests in a short window by design (that's just how HLS works) —
// this exists purely to bound outright abuse (something hammering this
// open proxy directly), not to constrain normal playback the way the
// limiter above does for the JSON API.
app.use("/api/proxy", rateLimit({
  windowMs: 60 * 1000,
  limit: 3000,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many requests — please slow down." },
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
  if (req.path.startsWith("/api/proxy/")) return next(); // see proxy/hlsProxy.js — hit directly by the browser's hls.js, which can't attach this header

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
//
// max-age (in addition to s-maxage) lets the BROWSER's own private cache
// also serve repeat identical requests within the same freshness window
// — previously only Vercel's shared/edge cache benefited from this
// header, so re-fetching the same URL from the same browser (revisiting
// a page, a tab reload, pagination back to a page already seen) still
// counted as a fresh edge request every time. Same staleness window
// already accepted at the CDN layer, just applied to private caching too.
function cacheControl(maxAgeSeconds, staleSeconds = maxAgeSeconds) {
  return (req, res, next) => {
    res.set(
      "Cache-Control",
      `public, max-age=${maxAgeSeconds}, s-maxage=${maxAgeSeconds}, stale-while-revalidate=${staleSeconds}`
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

// Intentionally NOT CDN-cached — same reasoning as /api/episode/sources
// below: Flixcloud/AniKitty URLs are signed/time-limited, and
// resolveDirectServers.js already has its own short-TTL in-memory cache.
// Called by the frontend IN PARALLEL with /api/episode/servers and
// /api/episode/sources (not nested inside either) — so a slow reanime.to
// or AniKitty never holds up the embed servers or the watch page itself.
app.get("/api/episode/direct-servers", async (req, res) => {
  try {
    const { animeEpisodeId, only } = req.query;

    if (!animeEpisodeId || typeof animeEpisodeId !== "string") {
      return res.status(400).json({
        success: false,
        message: "animeEpisodeId is required (anime-id/ep-1)"
      });
    }

    const result = await getDirectServers(animeEpisodeId, only || null);

    return res.json(result);

  } catch (err) {
    return res.status(500).json({
      success: false,
      message: err.message
    });
  }
});

// Intentionally NOT CDN-cached — downloadLinks.js already has its own
// 10-min in-memory cache, and this scrapes a full external HTML page
// (anineko.to), which is slower and less predictable than our JSON API
// integrations. Deliberately NOT called during the watch page's own
// SSR/initial load anywhere — the frontend only hits this on-demand, the
// first time someone actually opens the Download tab, so a slow or flaky
// scrape here can never add to the watch page's own load time.
app.get("/api/episode/download-links", async (req, res) => {
  try {
    const { animeEpisodeId } = req.query;

    if (!animeEpisodeId || typeof animeEpisodeId !== "string") {
      return res.status(400).json({
        success: false,
        message: "animeEpisodeId is required (anime-id/ep-1)"
      });
    }

    const result = await getDownloadLinks(animeEpisodeId);

    return res.json(result);

  } catch (err) {
    return res.status(500).json({
      success: false,
      message: err.message
    });
  }
});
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

// Our own HLS proxy — replaces reliance on nekowatch.xyz's third-party
// proxy for every non-preProxied source (Nekowatch direct-group,
// animepower via AniKuro, animex/Mex). See proxy/hlsProxy.js for the
// manifest-rewriting logic that makes this actually work end-to-end
// (not just the top-level manifest fetch). No cacheControl() here on
// purpose — the handler itself sets its own Cache-Control per response
// type (no-store for manifests, a real cache window for segments).
app.get("/api/proxy/hls", handleHlsProxy);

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
