#!/usr/bin/env node
'use strict';
// Anonymous public inputs for the selected parts: the video page (title,
// description, duration, uploader) and the public danmaku XML. No login, no
// cookies, no API endpoints. Each host is asked at most once per interval; a
// 401/403/412/429 from either stops the run. Finished parts are cached, so a
// stopped run resumes where it left off.
//
//   node collect.cjs <seeds.json> <output directory> [limit] [interval ms = 1200]
const fs = require('node:fs');
const path = require('node:path');
const { initialState, parseDanmaku } = require('../../collect-public.cjs');

const HEADERS = { 'User-Agent': 'BiliSmartSkip-public-evaluation/1.0', Referer: 'https://www.bilibili.com/' };
const STOP = new Set([401, 403, 412, 429]);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function get(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(25000), headers: HEADERS, redirect: 'follow' });
  if (!response.ok) {
    const error = new Error(`HTTP ${response.status}`);
    error.stop = STOP.has(response.status);
    throw error;
  }
  return response.text();
}

async function collectPart(seed) {
  const item = { bvid: seed.bvid, cid: Number(seed.cid), page: null, title: '', desc: '', duration: 0, creator: null,
    category: null, published: null, stat: null, chapters: [], subtitles: [], danmaku: [],
    acquisition: { capturedAt: new Date().toISOString(), method: 'anonymous-public-page-and-xml', metadata: 'pending',
      danmaku: 'pending', chapters: 'unavailable', subtitles: 'unavailable', subtitleReason: 'not-exposed-in-public-page' } };
  const [page, xml] = await Promise.allSettled([get(`https://www.bilibili.com/video/${seed.bvid}/`),
    get(`https://comment.bilibili.com/${seed.cid}.xml`)]);
  const stop = [page, xml].some(result => result.status === 'rejected' && result.reason.stop);
  if (page.status === 'fulfilled') {
    try {
      const video = initialState(page.value).videoData;
      if (!video || video.bvid !== seed.bvid) throw new Error('Unexpected or missing video identity');
      const part = video.pages?.find(candidate => String(candidate.cid) === String(seed.cid));
      // Labels belong to one uploaded file. A replaced or re-cut video has another cid.
      if (!part) throw new Error('Reference CID not present in this video');
      Object.assign(item, { page: part.page, title: video.title || '', desc: video.desc || '', duration: part.duration,
        creator: { mid: video.owner?.mid ?? null, name: video.owner?.name || '' }, category: video.tname_v2 || video.tname || null,
        published: video.pubdate ?? null, parts: video.pages.length,
        stat: { view: video.stat?.view ?? null, danmaku: video.stat?.danmaku ?? null, reply: video.stat?.reply ?? null },
        publicSubtitleTracks: (video.subtitle?.list || []).map(track => track.lan) });
      item.acquisition.metadata = 'available';
    } catch (error) { item.acquisition.metadata = 'failed'; item.acquisition.error = error.message; }
  } else { item.acquisition.metadata = 'failed'; item.acquisition.error = page.reason.message; }
  if (xml.status === 'fulfilled') {
    try {
      item.danmaku = parseDanmaku(xml.value);
      item.danmakuLimit = Number(xml.value.match(/<maxlimit>(\d+)<\/maxlimit>/)?.[1]) || null;
      item.acquisition.danmaku = 'available';
    } catch (error) { item.acquisition.danmaku = 'failed'; item.acquisition.danmakuError = error.message; }
  } else { item.acquisition.danmaku = 'failed'; item.acquisition.danmakuError = xml.reason.message; }
  return { item, stop };
}

async function collect(seeds, output, { limit = seeds.length, interval = 1200 } = {}) {
  fs.mkdirSync(output, { recursive: true });
  const summary = { requested: Math.min(limit, seeds.length), cached: 0, collected: 0, metadataFailed: 0, danmakuFailed: 0, stopped: null };
  for (const seed of seeds.slice(0, limit)) {
    if (!/^BV[\da-zA-Z]{10}$/.test(seed.bvid) || !/^[1-9]\d*$/.test(String(seed.cid))) throw new Error(`Invalid seed identity: ${seed.bvid}`);
    const filename = path.join(output, `${seed.bvid}-${seed.cid}.json`);
    if (fs.existsSync(filename)) { summary.cached++; continue; }
    const started = Date.now(), { item, stop } = await collectPart(seed);
    if (stop) { summary.stopped = `${seed.bvid}: ${item.acquisition.error || item.acquisition.danmakuError}`; break; }
    fs.writeFileSync(filename, JSON.stringify(item) + '\n');
    summary.collected++;
    if (item.acquisition.metadata !== 'available') summary.metadataFailed++;
    if (item.acquisition.danmaku !== 'available') summary.danmakuFailed++;
    if (summary.collected % 50 === 0) console.log(JSON.stringify(summary));
    await sleep(Math.max(0, interval - (Date.now() - started)));
  }
  fs.writeFileSync(path.join(output, 'collection-summary.json'), JSON.stringify(summary, null, 2) + '\n');
  return summary;
}

if (require.main === module) {
  const [seedFile, output, limit, interval] = process.argv.slice(2);
  if (!seedFile || !output) {
    console.error('Usage: node collect.cjs <seeds.json> <output directory> [limit] [interval ms = 1200]');
    process.exit(1);
  }
  const seeds = JSON.parse(fs.readFileSync(seedFile, 'utf8')).videos;
  collect(seeds, output, { limit: limit ? Number(limit) : seeds.length, interval: interval ? Math.max(1200, Number(interval)) : 1200 })
    .then(summary => { console.log(JSON.stringify(summary, null, 2)); if (summary.stopped) process.exitCode = 2; })
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
module.exports = { collectPart, collect };
