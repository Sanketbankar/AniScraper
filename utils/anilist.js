const axios = require("axios");
const { SimpleCache } = require("./simpleCache");

const anilistIdCache = new SimpleCache(24 * 60 * 60 * 1000); // 24h — MAL→AniList mapping never changes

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
            { headers: { "Content-Type": "application/json", Accept: "application/json" }, timeout: 10000 }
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

module.exports = { getAnilistIdFromMal };
