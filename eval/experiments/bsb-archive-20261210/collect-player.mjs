#!/usr/bin/env node
// Subtitles and chapters for selected parts, through the owner's own login.
// Bilibili lists machine-made subtitles only for a signed-in viewer, so the
// owner supplies a cookie export from their browser. It is read once, kept in
// memory, sent to the player API and nowhere else, and never written or logged.
// One request per interval to that API; a sign of rate limiting, risk control
// or an expired login stops the run. The subtitle file itself comes from a
// public CDN without the cookie and is downloaded while the next part is asked
// for. Finished parts are cached, so a stopped run resumes where it left off.
//
// Asked too quickly, the API keeps answering but leaves the subtitle list out
// of an otherwise normal answer. Such an answer is not saved: the part is put
// back at the end of the queue, the pace is halved, and the run rests before
// going on; when the list stays away at the slowest pace, the run stops.
//
//   node collect-player.mjs <cookie export.json> <output directory> <seeds.json[,more.json]> [limit] [public videos directory]
//
// With a public videos directory, parts whose public page could not be read are skipped.
import fs from 'node:fs';
import path from 'node:path';
import { createRequester, subtitleURL, CollectionError } from '../../acquisition.mjs';

const API_ORIGIN = 'https://api.bilibili.com', API_PATH = '/x/player/wbi/v2';
const HEADERS = { Accept: 'application/json', Referer: 'https://www.bilibili.com/', 'User-Agent': 'BiliSmartSkip-Eval/0.1' };
const DOWNLOADS = 4;
const PACE = Object.freeze({ start: 5000, fastest: 4000, slowest: 40000, restMs: 60000, calmBeforeFaster: 40, patience: 4, attempts: 3 });
const rest = ms => new Promise(resolve => setTimeout(resolve, ms));

function cookieHeader(file) {
  const cookies = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(cookies)) throw new Error('Expected a browser cookie export: an array of {name, value, domain}');
  const pairs = cookies.filter(cookie => cookie && typeof cookie.name === 'string' && typeof cookie.value === 'string'
    && /(^|\.)bilibili\.com$/.test(String(cookie.domain || '')) && !/[\s;,\0]/.test(cookie.name) && !/[\r\n\0;]/.test(cookie.value))
    .map(cookie => `${cookie.name}=${cookie.value}`);
  if (!pairs.some(pair => pair.startsWith('SESSDATA='))) throw new Error('The cookie export holds no bilibili.com login');
  return pairs.join('; ');
}

function createSession(cookie, { apiInterval = 1500 } = {}) {
  const api = createRequester({ intervalMs: apiInterval, fetchImpl: (value, options) => {
    const url = new URL(value);
    if (url.origin !== API_ORIGIN || url.pathname !== API_PATH || url.username || url.password) throw new Error('unexpected-api-url');
    return fetch(url.href, { ...options, headers: { ...HEADERS, Cookie: cookie }, redirect: 'error' });
  } });
  const download = async value => {
    const response = await fetch(subtitleURL(value), { headers: HEADERS, credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new CollectionError(`http-${response.status}`, { pause: [401, 403, 412, 429].includes(response.status) });
    return response.json();
  };
  return { api, download };
}

const validLines = lines => Array.isArray(lines) && lines.every(line => line && Number.isFinite(line.from) && Number.isFinite(line.to)
  && line.from >= 0 && line.to > line.from && typeof line.content === 'string');

// The player's answer for one part: its chapters, and which subtitle track the
// extension would read (the first Chinese one, else the first). Mirrors
// enrichRecord in acquisition.mjs, with the download left to the caller.
async function ask(session, seed) {
  const record = { bvid: seed.bvid, cid: Number(seed.cid), subtitles: [], chapters: [], acquisition: { subtitleFetchedAt: new Date().toISOString(), subtitleMethod: 'owner-login-player-api' } };
  const finish = (status, reason, extra = {}) => ({ record: { ...record, acquisition: { ...record.acquisition, subtitles: status, subtitleReason: reason } }, status, ...extra });
  let player;
  try {
    const url = new URL(API_ORIGIN + API_PATH);
    url.searchParams.set('bvid', seed.bvid);
    url.searchParams.set('cid', String(seed.cid));
    player = await session.api(url.href, { credentials: 'include' });
  } catch (error) {
    return finish(error.status || 'error', error.message || 'request-failed', { pause: !!error.pause });
  }
  if (player?.code === -352) return finish('error', 'risk-control--352', { pause: true });
  if (player?.code === -101) return finish('login-required', 'api-login-required', { pause: true });
  if (player?.code !== 0 || !player.data || typeof player.data !== 'object') return finish('error', typeof player?.code === 'number' ? `api-code-${player.code}` : 'missing-player-schema');
  const data = player.data;
  if ((data.cid != null && String(data.cid) !== String(seed.cid)) || (data.bvid != null && data.bvid !== seed.bvid)) return finish('error', 'player-identity-mismatch');
  if (Array.isArray(data.view_points) && validLines(data.view_points)) record.chapters = data.view_points.map(({ from, to, content }) => ({ from, to, content }));
  if (data.need_login_subtitle) return finish('login-required', 'need-login-subtitle', { pause: true });
  if (data.subtitle == null) return finish('withheld', 'subtitle-list-withheld', { withheld: true });
  const tracks = data.subtitle.subtitles;
  if (!Array.isArray(tracks)) return finish('unsupported', 'missing-subtitle-track-schema');
  if (!tracks.length) return finish('empty', 'no-tracks-not-proof-of-no-subtitles');
  const track = tracks.find(candidate => candidate?.lan === 'zh-CN' || candidate?.lan === 'ai-zh') || tracks[0];
  record.acquisition.subtitleLanguage = typeof track.lan === 'string' ? track.lan : 'unknown';
  record.acquisition.subtitleSource = track.type === 1 || String(track.lan).startsWith('ai-') ? 'ai' : track.type === 0 ? 'human' : 'unknown';
  return finish('pending', null, { track: track?.subtitle_url });
}

async function collect(seeds, output, session, { limit = seeds.length, publicDirectory = null } = {}) {
  fs.mkdirSync(output, { recursive: true });
  const summary = { requested: 0, cached: 0, skippedNoPublicRecord: 0, collected: 0, available: 0, empty: 0, other: 0, withChapters: 0, withheld: 0, intervalMs: PACE.start, stopped: null };
  const seen = new Set(), downloads = new Set(), queue = seeds.map(seed => ({ seed, attempts: 0 }));
  let interval = PACE.start, lastAsked = 0, calm = 0, withheldInARow = 0;
  const save = (filename, record, status, reason) => {
    fs.writeFileSync(filename, JSON.stringify({ ...record, acquisition: { ...record.acquisition, subtitles: status, subtitleReason: reason } }) + '\n');
    summary.collected++;
    summary[status === 'available' ? 'available' : status === 'empty' ? 'empty' : 'other']++;
    if (record.chapters.length) summary.withChapters++;
    if (summary.collected % 50 === 0) console.log(JSON.stringify(summary));
  };
  for (let position = 0; position < queue.length; position++) {
    const entry = queue[position], { seed } = entry, key = `${seed.bvid}-${seed.cid}`;
    if (summary.stopped) break;
    if (!entry.attempts) {
      if (seen.has(key)) continue;
      seen.add(key);
      if (summary.requested >= limit) continue;
      summary.requested++;
    }
    const filename = path.join(output, `${key}.json`);
    if (fs.existsSync(filename)) { summary.cached++; continue; }
    if (publicDirectory) {
      const page = path.join(publicDirectory, `${key}.json`);
      if (!fs.existsSync(page) || JSON.parse(fs.readFileSync(page, 'utf8')).acquisition.metadata !== 'available') { summary.skippedNoPublicRecord++; continue; }
    }
    await rest(Math.max(0, interval - (Date.now() - lastAsked)));
    lastAsked = Date.now();
    const answer = await ask(session, seed);
    if (answer.pause) { summary.stopped = `${seed.bvid}: ${answer.record.acquisition.subtitleReason}`; break; }
    if (answer.withheld) {
      summary.withheld++;
      if (++withheldInARow >= PACE.patience && interval >= PACE.slowest) { summary.stopped = `${seed.bvid}: the subtitle list stays withheld at the slowest pace`; break; }
      if (++entry.attempts < PACE.attempts) queue.push(entry);
      summary.intervalMs = interval = Math.min(PACE.slowest, interval * 2);
      calm = 0;
      console.log(JSON.stringify({ withheld: summary.withheld, nextIntervalMs: interval }));
      await rest(PACE.restMs);
      continue;
    }
    withheldInARow = 0;
    if (++calm % PACE.calmBeforeFaster === 0) summary.intervalMs = interval = Math.max(PACE.fastest, Math.round(interval * 0.8));
    if (answer.status !== 'pending') { save(filename, answer.record, answer.status, answer.record.acquisition.subtitleReason); continue; }
    const task = session.download(answer.track).then(body => {
      if (!validLines(body?.body)) return save(filename, answer.record, 'unsupported', 'invalid-subtitle-body');
      const subtitles = body.body.map(({ from, to, content }) => ({ from, to, content }));
      save(filename, { ...answer.record, subtitles }, subtitles.length ? 'available' : 'empty', subtitles.length ? null : 'empty-subtitle-body');
    }).catch(error => {
      // Not saved: the part is asked for again on the next run.
      if (error.pause) summary.stopped = `${seed.bvid}: subtitle ${error.message}`;
    }).finally(() => downloads.delete(task));
    downloads.add(task);
    if (downloads.size >= DOWNLOADS) await Promise.race(downloads);
  }
  await Promise.all(downloads);
  return summary;
}

const [cookieFile, output, seedList, limit, publicDirectory] = process.argv.slice(2);
if (!cookieFile || !output || !seedList) {
  console.error('Usage: node collect-player.mjs <cookie export.json> <output directory> <seeds.json[,more.json]> [limit] [public videos directory]');
  process.exit(1);
}
const seeds = seedList.split(',').flatMap(file => JSON.parse(fs.readFileSync(file, 'utf8')).videos);
collect(seeds, output, createSession(cookieHeader(cookieFile)), { limit: limit && limit !== 'all' ? Number(limit) : seeds.length, publicDirectory })
  .then(summary => { console.log(JSON.stringify(summary, null, 2)); if (summary.stopped) process.exitCode = 2; })
  .catch(error => { console.error(error.message); process.exitCode = 1; });
