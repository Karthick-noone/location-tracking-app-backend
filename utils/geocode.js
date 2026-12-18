// Reverse geocoding (lat/lng -> place name) using OpenStreetMap Nominatim.
// - No new npm packages (uses Node's built-in https).
// - Results are cached in MySQL (geocode_cache) so each spot is looked up once.
// - Calls to Nominatim are serialized, max ~1 per second (their usage policy).
// - Never throws: returns null when the lookup fails.
//
// Optional .env:
//   GEOCODER_URL=https://nominatim.openstreetmap.org/reverse   (or your own Nominatim)
//   GEOCODER_EMAIL=you@example.com                              (recommended by OSM policy)
const https = require('https');
const http = require('http');
const { query } = require('../config/db');

const BASE_URL = process.env.GEOCODER_URL || 'https://nominatim.openstreetmap.org/reverse';
const EMAIL = process.env.GEOCODER_EMAIL || '';
const USER_AGENT = 'StaffLocationTracker/1.0' + (EMAIL ? ` (${EMAIL})` : '');
const MIN_GAP_MS = 1100;
const TIMEOUT_MS = 7000;

const mem = new Map(); // key -> { label, full }
const inflight = new Map(); // key -> Promise
const failedUntil = new Map(); // key -> timestamp (avoid hammering on errors)
let lastCall = 0;
let tail = Promise.resolve();
let tableReady = null;

const keyOf = (lat, lng) => `${Number(lat).toFixed(4)},${Number(lng).toFixed(4)}`; // ~11 m grid

function ensureTable() {
  if (!tableReady) {
    tableReady = query(
      `CREATE TABLE IF NOT EXISTS geocode_cache (
         cache_key VARCHAR(32) PRIMARY KEY,
         label VARCHAR(255) NOT NULL,
         full_address VARCHAR(500) NULL,
         created_at DATETIME DEFAULT CURRENT_TIMESTAMP
       )`
    ).catch((e) => {
      tableReady = null;
      console.error('geocode_cache table error:', e.message);
    });
  }
  return tableReady;
}

function getJson(urlStr) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const lib = u.protocol === 'http:' ? http : https;
    const req = lib.get(
      u,
      { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, timeout: TIMEOUT_MS },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (body += c));
        res.on('end', () => {
          if (res.statusCode !== 200) return reject(new Error('HTTP ' + res.statusCode));
          try {
            resolve(JSON.parse(body));
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

// Builds a short, specific name such as
// "Nagercoil Junction Railway Station, Vadasery, Nagercoil".
function buildLabel(j) {
  const a = j.address || {};
  const nd = j.namedetails || {};
  const poi = j.name || nd['name:en'] || nd.name || '';
  const road = a.road || a.pedestrian || a.footway || a.path || a.cycleway || '';
  const area =
    a.neighbourhood || a.suburb || a.quarter || a.hamlet || a.city_district || a.village || '';
  const city = a.city || a.town || a.municipality || a.village || a.county || a.state_district || '';

  const parts = [];
  const add = (v) => {
    if (!v) return;
    const lv = v.toLowerCase();
    if (parts.some((p) => p.toLowerCase() === lv)) return;
    parts.push(v);
  };
  add(poi);
  add(road);
  add(area);
  add(city);
  let label = parts.slice(0, 3).join(', ');
  if (!label && j.display_name) label = j.display_name.split(',').slice(0, 3).join(',').trim();
  return { label, full: j.display_name || label };
}

function throttledFetch(lat, lng) {
  const run = async () => {
    const wait = lastCall + MIN_GAP_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastCall = Date.now();
    const q =
      `${BASE_URL}?format=jsonv2&lat=${lat}&lon=${lng}&zoom=18&addressdetails=1` +
      `&namedetails=1&accept-language=en` +
      (EMAIL ? `&email=${encodeURIComponent(EMAIL)}` : '');
    return getJson(q);
  };
  const p = tail.then(run, run);
  tail = p.then(() => {}, () => {});
  return p;
}

/** Cache-only lookup (fast, never calls the network). */
async function getCached(lat, lng) {
  if (lat == null || lng == null) return null;
  const key = keyOf(lat, lng);
  if (mem.has(key)) return mem.get(key);
  try {
    await ensureTable();
    const rows = await query('SELECT label, full_address FROM geocode_cache WHERE cache_key=?', [key]);
    if (rows.length) {
      const v = { label: rows[0].label, full: rows[0].full_address || rows[0].label };
      mem.set(key, v);
      return v;
    }
  } catch (e) {
    console.error('geocode cache read:', e.message);
  }
  return null;
}

/** Cache first, then Nominatim. Resolves to { label, full } or null. */
function resolve(lat, lng) {
  if (lat == null || lng == null || isNaN(lat) || isNaN(lng)) return Promise.resolve(null);
  const key = keyOf(lat, lng);
  if (inflight.has(key)) return inflight.get(key);

  const p = (async () => {
    const cached = await getCached(lat, lng);
    if (cached) return cached;
    if ((failedUntil.get(key) || 0) > Date.now()) return null;
    try {
      const j = await throttledFetch(Number(lat).toFixed(6), Number(lng).toFixed(6));
      if (!j || j.error) throw new Error(j && j.error ? j.error : 'empty');
      const v = buildLabel(j);
      if (!v.label) throw new Error('no label');
      mem.set(key, v);
      if (mem.size > 5000) mem.delete(mem.keys().next().value);
      try {
        await ensureTable();
        await query(
          'INSERT IGNORE INTO geocode_cache (cache_key,label,full_address) VALUES (?,?,?)',
          [key, v.label.slice(0, 255), (v.full || '').slice(0, 500)]
        );
      } catch (e) {
        console.error('geocode cache write:', e.message);
      }
      return v;
    } catch (e) {
      failedUntil.set(key, Date.now() + 60 * 1000); // retry after a minute
      console.error('geocode failed:', e.message);
      return null;
    }
  })().finally(() => inflight.delete(key));

  inflight.set(key, p);
  return p;
}

module.exports = { resolve, getCached, buildLabel };
