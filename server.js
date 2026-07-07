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

const PORT = 3000;

app.get("/api/home", async (req, res) => {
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

app.get("/api/azlist/:sortOption", async (req, res) => {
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

app.get("/api/anime/:animeId/episodes", async (req, res) => {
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

app.get("/api/qtip/:animeId", async (req, res) => {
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

app.get("/api/anime/:animeId", async (req, res) => {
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

app.get("/api/search", async (req, res) => {
  try {
    const q = req.query;

    // req.query parses bracket params like year%5B%5D=2017&year%5B%5D=2014
    // into { "year[]": ["2017", "2014"] } — pass arrays directly, don't join
    const params = {
      q: q.q || q.keyword || "",
      page: q.page || 1,
      sort: q.sort || "",
      score: q.score || "",
      start_date: q.start_date || "",
      end_date: q.end_date || "",

      // Keep as arrays (or wrap single string in array) — buildFilterUrl handles both
      genres: [].concat(q["genre[]"] || []),
      type: [].concat(q["term_type[]"] || []),
      season: [].concat(q["season[]"] || []),
      year: [].concat(q["year[]"] || []),
      status: [].concat(q["status[]"] || []),
      language: [].concat(q["language[]"] || []),
      rated: [].concat(q["rating[]"] || []),
    };

    const result = await getSearchResults(params);
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.get("/api/search/suggestion", async (req, res) => {
  try {
    const result = await getSearchSuggestion(req.query.q || "");
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.get("/api/producer/:name", async (req, res) => {
  try {
    const result = await getProducerAnimes(req.params.name, req.query.page || 1);
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.get("/api/genre/:name", async (req, res) => {
  try {
    const result = await getGenreAnimes(req.params.name, req.query.page || 1);
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.get("/api/category/:name", async (req, res) => {
  try {
    const result = await getCategoryAnimes(req.params.name, req.query.page || 1);
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.get("/api/schedule", async (req, res) => {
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

app.get("/api/anime/:animeId/next-episode-schedule", async (req, res) => {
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

app.get("/api/episode/servers", async (req, res) => {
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

// app.get("/api/episode/sources", async (req, res) => {
//     try {
//         const { animeEpisodeId, server, category } = req.query;
 
//         if (!animeEpisodeId) {
//             return res.status(400).json({
//                 success: false,
//                 message: "animeEpisodeId is required. Format: anime-slug/ep-{number}",
//             });
//         }
 
//         const result = await getEpisodeSources(
//             animeEpisodeId,
//             server   || null,
//             category || "sub"
//         );
 
//         res.json(result);
//     } catch (err) {
//         res.status(500).json({ success: false, message: err.message });
//     }
// });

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

app.get("/api/random", async (req, res) => {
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