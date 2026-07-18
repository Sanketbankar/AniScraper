"use strict";

const http = require("http");
const https = require("https");

// Shared across every outbound axios call in this codebase — same fix
// already applied to proxy/hlsProxy.js, extended here. A single episode
// page load fans out roughly 33 concurrent outbound requests across all
// the direct-server resolvers combined (Kitty's 6 providers, AniKuro's 3
// legs, just4anime's up to 16, Anilight's 6, Senshi's 1) — without
// connection reuse, every single one pays a full TCP+TLS handshake from
// scratch, which is real overhead under this much concurrent connection-
// establishment load and a plausible contributor to seeing ECONNABORTED
// across several unrelated services at once (that pattern points at
// contention on OUR side, not any one upstream being down).
const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 50 });
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 50 });

module.exports = { httpAgent, httpsAgent };
