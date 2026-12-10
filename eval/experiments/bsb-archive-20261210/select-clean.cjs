#!/usr/bin/env node
'use strict';
// Videos that probably contain no sponsor segment. The archive records no
// "nothing here" verdicts, so this is a proxy: a user marked two or more other
// kinds of segment in the part (intro, outro, interaction, ...), which shows a
// thorough labeller watched it, and nobody ever submitted a sponsor,
// self-promotion or paid-access row for any part of the video, live or rejected.
// A marking on such a video is a suspect, to be read, not a counted error.
//
//   node select-clean.cjs <sponsorTimes.csv> <output.json> [count=400] [any | <category>] [known corpus files ...]
const fs = require('node:fs');
const { loadArchive, live, timed, fileSha256 } = require('./archive.cjs');
const { knownVideos, order } = require('./select-seeds.cjs');

const COMMERCIAL = new Set(['sponsor', 'selfpromo', 'exclusive_access']);

function selectClean(parts, known, count, requiredCategory = null) {
  const commercialVideos = new Set();
  for (const [key, rows] of parts) if (rows.some(row => COMMERCIAL.has(row.category))) commercialVideos.add(key.split(':')[0]);
  const pool = [], skipped = { known: 0, commercial: 0, thin: 0, short: 0 };
  for (const [key, rows] of parts) {
    const [bvid, cid] = key.split(':');
    if (commercialVideos.has(bvid)) { skipped.commercial++; continue; }
    if (known.has(bvid)) { skipped.known++; continue; }
    const marked = rows.filter(row => timed(row) && live(row));
    const thorough = [...new Set(marked.map(row => row.user))].some(user =>
      new Set(marked.filter(row => row.user === user).map(row => row.category)).size >= 2);
    if (!thorough) { skipped.thin++; continue; }
    // Episodes of series dominate intro/outro labels; "interaction" (asking for
    // likes and follows) is how an uploader's own video gets recognised.
    if (requiredCategory && !marked.some(row => row.category === requiredCategory)) { skipped.otherKind = (skipped.otherKind || 0) + 1; continue; }
    const durations = marked.map(row => row.videoDuration).filter(value => value > 0).sort((a, b) => a - b);
    const duration = durations[Math.floor(durations.length / 2)] || 0;
    // Sponsor reads sit in longer videos: compare like with like.
    if (duration < 180) { skipped.short++; continue; }
    pool.push({ bvid, cid, videoDuration: duration, stratum: 'presumed-clean', order: order(key), references: [],
      otherZones: marked.map(row => ({ start: row.start, end: row.end, category: row.category, state: 'live' })), fullVideoLabels: [] });
    if (requiredCategory) pool.at(-1).stratum = `presumed-clean-${requiredCategory}`;
  }
  pool.sort((a, b) => (a.order < b.order ? -1 : 1));
  return { seeds: pool.slice(0, count), pool: pool.length, skipped };
}

if (require.main === module) {
  const [archive, output, count = '400', category = 'any', ...knownFiles] = process.argv.slice(2);
  if (!archive || !output) { console.error('Usage: node select-clean.cjs <sponsorTimes.csv> <output.json> [count=400] [any | <category every part must carry>] [known corpus files ...]'); process.exit(1); }
  const result = selectClean(loadArchive(archive), knownVideos(knownFiles), Number(count), category === 'any' ? null : category);
  fs.writeFileSync(output, JSON.stringify({ kind: 'bsb-archive-presumed-clean-seeds', archive: { file: archive, sha256: fileSha256(archive) },
    pool: result.pool, skipped: result.skipped,
    policy: 'Parts where one user marked at least two non-commercial categories and no sponsor, selfpromo or exclusive_access row exists for the video in any state. Presumed, not verified, to contain no sponsor segment.',
    videos: result.seeds }, null, 1) + '\n');
  console.log(JSON.stringify({ pool: result.pool, skipped: result.skipped, selected: result.seeds.length }, null, 2));
}
module.exports = { selectClean };
