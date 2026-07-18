const axios = require("axios");
const { SimpleCache } = require("./simpleCache");
const { httpAgent, httpsAgent } = require("./httpAgents");

const anilistIdCache = new SimpleCache(24 * 60 * 60 * 1000); // 24h — MAL→AniList mapping never changes
const anilistTitleCache = new SimpleCache(24 * 60 * 60 * 1000); // 24h — an anime's title never changes

const QUERY = `
query ($idMal: Int) {
  Media(idMal: $idMal, type: ANIME) {
    id
  }
}
`;

const _fetchAnilistIdFromMal = async (malId) => {
    try {
        const { data } = await axios.post(
            "https://graphql.anilist.co",
            { query: QUERY, variables: { idMal: Number(malId) } },
            { headers: { "Content-Type": "application/json", Accept: "application/json" }, timeout: 10000, httpAgent, httpsAgent }
        );
        const id = data?.data?.Media?.id ?? null;
        return { success: !!id, id };
    } catch {
        return { success: false, id: null };
    }
};

const getAnilistIdFromMal = async (malId) => {
    if (!malId) return null;
    const result = await anilistIdCache.getOrSet(String(malId), () => _fetchAnilistIdFromMal(malId));
    return result?.id ?? null;
};

const TITLE_QUERY = `
query ($id: Int) {
  Media(id: $id, type: ANIME) {
    title {
      english
      romaji
    }
  }
}
`;

// Used by animexServers.js — animex.one's own watch-page URLs embed a
// slugified TITLE alongside the anilistId (see animexServers.js for the
// full pattern), so this needs the anime's actual title, not anikototv's
// URL slug (which has its own trailing hash suffix baked in and isn't a
// real title at all). English title preferred since that's what the one
// confirmed example ("Daemons of the Shadow Realm") matched; falls back
// to romaji for anime with no English title.
const _fetchAnilistTitle = async (anilistId) => {
    try {
        const { data } = await axios.post(
            "https://graphql.anilist.co",
            { query: TITLE_QUERY, variables: { id: Number(anilistId) } },
            { headers: { "Content-Type": "application/json", Accept: "application/json" }, timeout: 10000, httpAgent, httpsAgent }
        );
        const title = data?.data?.Media?.title?.english || data?.data?.Media?.title?.romaji || null;
        return { success: !!title, title };
    } catch {
        return { success: false, title: null };
    }
};

const getAnilistTitle = async (anilistId) => {
    if (!anilistId) return null;
    const result = await anilistTitleCache.getOrSet(String(anilistId), () => _fetchAnilistTitle(anilistId));
    return result?.title ?? null;
};

module.exports = { getAnilistIdFromMal, getAnilistTitle };
