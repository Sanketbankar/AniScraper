# AniScraper

[![GitHub Pages](https://github.com/Sanketbankar/AniScraper/actions/workflows/pages.yml/badge.svg)](https://github.com/Sanketbankar/AniScraper/actions/workflows/pages.yml)

**Project website:** https://sanketbankar.github.io/AniScraper/

A Node.js and Express-based anime scraping API. AniScraper collects anime metadata, episode information, schedules, streaming-server details, and download links from its configured upstream sources, then exposes the results through JSON endpoints.

> **Note:** This project is an API server, not an npm package. It is designed to be deployed as a Node.js service (the repository includes Vercel configuration).

## Features

- Home and spotlight anime data
- A–Z anime listings and category browsing
- Anime details, episodes, and quick information
- Search and search suggestions
- Genre and producer listings
- Weekly schedule and next-episode schedule
- Episode server discovery, source resolution, and direct-server resolution
- Download-link lookup
- HLS proxy endpoint
- Response caching, security headers, CORS allow-list, and rate limiting

## Requirements

- Node.js 18 or newer
- npm

## Installation

```bash
git clone https://github.com/Sanketbankar/AniScraper.git
cd AniScraper
npm install
```

Create your local environment file:

```bash
cp .env.example .env
```

Set a strong, private value for `INTERNAL_API_SECRET` in `.env`. Never commit `.env` or share its contents.

## Configuration

| Variable | Required | Default | Description |
|---|---:|---|---|
| `INTERNAL_API_SECRET` | Yes | — | Shared secret expected in the `x-internal-secret` request header for API routes (the HLS proxy route is exempt). |
| `PORT` | No | `3001` | Local development server port. |
| `NODE_ENV` | No | — | Set to `production` for production origin checks. |

The server loads environment variables with `dotenv`. In production, configure these values in your hosting provider's environment-variable settings rather than uploading a `.env` file.

## Run locally

Development (auto-restart with nodemon):

```bash
npm run dev
```

Production-style start:

```bash
npm start
```

By default, the local server listens on `http://localhost:3001`.

## Authentication

Except for `/api/proxy/hls`, requests must include the configured shared secret:

```http
x-internal-secret: YOUR_INTERNAL_API_SECRET
```

Example:

```bash
curl -H "x-internal-secret: YOUR_INTERNAL_API_SECRET" \
  http://localhost:3001/api/home
```

The secret is a lightweight access gate, not a substitute for user authentication. Do not expose a production secret in a public client bundle. If a browser client must call the API, route requests through a trusted server-side proxy.

## API endpoints

All endpoints are relative to your deployed base URL (for example, `http://localhost:3001`). Unless noted otherwise, send the `x-internal-secret` header.

| Method | Endpoint | Parameters | Purpose |
|---|---|---|---|
| GET | `/api/home` | — | Spotlight/home-page anime |
| GET | `/api/azlist/:sortOption` | `page` (query, optional; defaults to 1) | A–Z list filtered by sort option |
| GET | `/api/anime/:animeId` | `animeId` (path) | Anime details |
| GET | `/api/anime/:animeId/episodes` | `animeId` (path) | Episode list for an anime |
| GET | `/api/qtip/:animeId` | `animeId` (path) | Quick anime information |
| GET | `/api/search` | `q` or `keyword`, `page`, `sort`, `score`, `start_year`, `start_month`, `start_day`, `end_year`, `end_month`, `end_day`, `genre`, `type`, `season`, `year`, `status`, `language`, `rated`, `source`, `ep_min`, `ep_max` | Search anime with optional filters |
| GET | `/api/search/suggestion` | `q` | Search suggestions |
| GET | `/api/producer/:name` | `name` (path), `page` (query, optional) | Anime by producer |
| GET | `/api/genre/:name` | `name` (path), `page` (query, optional) | Anime by genre |
| GET | `/api/category/:name` | `name` (path), `page` (query, optional) | Anime by category |
| GET | `/api/schedule` | `date` (optional), `tzOffset` (optional; defaults to `-330`) | Schedule for a date or the full week |
| GET | `/api/anime/:animeId/next-episode-schedule` | `animeId` (path) | Next episode schedule for an anime |
| GET | `/api/episode/servers` | `animeEpisodeId` (required; format such as `anime-id/ep-1`) | Available episode servers |
| GET | `/api/episode/sources` | `animeEpisodeId`, `server` (optional), `category` (optional) | Resolve a selected episode source |
| GET | `/api/episode/direct-servers` | `animeEpisodeId` (required), `only` (optional) | Resolve direct server options |
| GET | `/api/episode/download-links` | `animeEpisodeId` (required) | Retrieve episode download links |
| GET | `/api/proxy/hls` | Proxy parameters supplied by the HLS player | Proxy HLS manifests and segments (does not require the shared-secret header) |
| GET | `/api/random` | — | Return a random anime and its first episode |

### Example requests

```bash
# Home data
curl -H "x-internal-secret: YOUR_INTERNAL_API_SECRET" \
  http://localhost:3001/api/home

# Search
curl -G -H "x-internal-secret: YOUR_INTERNAL_API_SECRET" \
  --data-urlencode "q=one piece" \
  --data-urlencode "page=1" \
  http://localhost:3001/api/search

# Anime details
curl -H "x-internal-secret: YOUR_INTERNAL_API_SECRET" \
  http://localhost:3001/api/anime/one-piece
```

## CORS and rate limits

The server allows browser origins configured in `server.js`. Update the `allowedOrigins` list to include your own frontend origin before deploying.

The general API limiter is 200 requests per minute per IP. The HLS proxy has a separate limit of 3,000 requests per minute per IP. Limits are in-memory per running instance.

## Deployment

The repository includes a `vercel.json` configuration for deploying the Express app to Vercel. Configure `INTERNAL_API_SECRET` (and any hosting-specific variables) in the Vercel project settings. Do not upload your local `.env` file.

## Project structure

```text
AniScraper/
├── anime/             # Anime details
├── azList/            # A–Z listings
├── category/          # Category listings
├── directServers/     # Direct streaming-server resolution
├── downloadLinks/     # Download-link extraction
├── episodeServers/    # Episode server discovery
├── episodeSources/    # Stream source resolution
├── episodes/          # Episode lists
├── genre/             # Genre listings
├── homePage/          # Home/spotlight data
├── nextEpisode/       # Next-episode schedule
├── producer/          # Producer listings
├── proxy/             # HLS proxy
├── qTip/              # Quick anime information
├── schedule/          # Release schedule
├── search/            # Search
├── suggestions/       # Search suggestions
├── utils/             # Shared helpers
├── server.js          # Express application and API routes
├── .env.example       # Safe configuration template
└── vercel.json        # Vercel deployment configuration
```

## Disclaimer

This project is intended for educational and personal development use. It does not host anime video content. Availability and behavior depend on third-party websites and services, which may change without notice. Users are responsible for complying with applicable laws and the terms of the upstream services they access.

## License

No license file is currently included. Add a license before redistributing or accepting external contributions.
