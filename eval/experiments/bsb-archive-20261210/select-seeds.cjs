#!/usr/bin/env node
'use strict';
// Draw video parts from the BilibiliSponsorBlock export that this project has
// never collected, in two strata: parts whose sponsor rows are confirmed or
// independently agreed (reference quality), and the remaining single-submitter
// parts (the long tail, noisier). The order is a hash of the identity, so the
// same export always yields the same list and a longer list extends a shorter.
//
//   node select-seeds.cjs <sponsorTimes.csv> <output.json> [reliable=1000] [tail=500] [known.jsonl|.json ...]
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { loadArchive, references, otherZones, live, fileSha256 } = require('./archive.cjs');

const SEED = 'bsb-fresh-20261210';
const order = key => createHash('sha256').update(`${SEED}\0${key}`).digest('hex');

function knownVideos(files) {
  const known = new Set();
  const visit = value => {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === 'object') {
      if (typeof value.bvid === 'string') known.add(value.bvid);
      for (const key of ['videos', 'seeds', 'records', 'excluded']) if (Array.isArray(value[key])) visit(value[key]);
    }
  };
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    if (file.endsWith('.jsonl')) text.split('\n').filter(line => line.trim()).forEach(line => visit(JSON.parse(line)));
    else visit(JSON.parse(text));
  }
  return known;
}

function select(parts, known, sizes) {
  const pools = { reliable: [], tail: [] }, skipped = { known: 0, noSponsor: 0, ported: 0, short: 0, wholeVideo: 0 };
  for (const [key, rows] of parts) {
    const refs = references(rows);
    if (!refs.length) { skipped.noSponsor++; continue; }
    const [bvid, cid] = key.split(':');
    if (known.has(bvid)) { skipped.known++; continue; }
    // Mirrors of YouTube videos carry labels and votes imported from there:
    // no Bilibili viewer marked them, and such uploads rarely have danmaku.
    if (refs.every(ref => ref.ported)) { skipped.ported++; continue; }
    const durations = rows.filter(live).map(row => row.videoDuration).filter(value => value > 0).sort((a, b) => a - b);
    const duration = durations[Math.floor(durations.length / 2)] || 0;
    // Half-minute clips are advertisements themselves, not videos with one inside.
    if (duration < 60) { skipped.short++; continue; }
    if (refs.every(ref => ref.end - ref.start > duration * 0.6)) { skipped.wholeVideo++; continue; }
    const reliable = refs.some(ref => ref.tier === 'confirmed' || ref.tier === 'agreed');
    pools[reliable ? 'reliable' : 'tail'].push({ bvid, cid, videoDuration: duration, stratum: reliable ? 'reliable' : 'tail',
      order: order(key), references: refs, otherZones: otherZones(rows),
      fullVideoLabels: [...new Set(rows.filter(row => row.actionType === 'full' && live(row)).map(row => row.category))] });
  }
  const seeds = [];
  for (const [name, pool] of Object.entries(pools)) {
    pool.sort((a, b) => (a.order < b.order ? -1 : 1));
    // Spread each stratum evenly over the list, so that a collection stopped
    // early is still balanced.
    const chosen = pool.slice(0, sizes[name]);
    seeds.push(...chosen.map((seed, rank) => ({ ...seed, position: (rank + 0.5) / chosen.length })));
  }
  seeds.sort((a, b) => a.position - b.position || (a.order < b.order ? -1 : 1));
  return { seeds, pools: Object.fromEntries(Object.entries(pools).map(([name, pool]) => [name, pool.length])), skipped };
}

if (require.main === module) {
  const [archive, output, reliable = '1000', tail = '500', ...knownFiles] = process.argv.slice(2);
  if (!archive || !output) {
    console.error('Usage: node select-seeds.cjs <sponsorTimes.csv> <output.json> [reliable=1000] [tail=500] [known corpus files ...]');
    process.exit(1);
  }
  const known = knownVideos(knownFiles), parts = loadArchive(archive);
  const result = select(parts, known, { reliable: Number(reliable), tail: Number(tail) });
  fs.writeFileSync(output, JSON.stringify({ kind: 'bsb-archive-seeds', seed: SEED, archive: { file: archive, sha256: fileSha256(archive) },
    knownVideosExcluded: known.size, pools: result.pools, skipped: result.skipped,
    policy: 'Live sponsor/skip rows only (not hidden, not shadow-hidden, votes >= 0); parts whose labels were all imported from YouTube are left out. reliable = at least one reference confirmed by a vote/lock or marked within 3 s at both ends by two users. Parts shorter than 60 s and parts whose every reference covers over 60% of the video are left out.',
    videos: result.seeds }, null, 1) + '\n');
  console.log(JSON.stringify({ parts: parts.size, pools: result.pools, skipped: result.skipped, selected: result.seeds.length,
    knownVideosExcluded: known.size }, null, 2));
}
module.exports = { knownVideos, select, order };
