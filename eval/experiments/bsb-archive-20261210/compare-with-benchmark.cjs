#!/usr/bin/env node
'use strict';
// How far do community rows agree with the reviewed 438-video benchmark? This
// calibrates the archive as a reference: its agreement with reviewed labels
// bounds what any detector can score against it.
//
//   node compare-with-benchmark.cjs <sponsorTimes.csv> [report.json]      (run from the test-branch root)
const fs = require('node:fs');
const { loadBenchmark } = require('../../content-benchmark.cjs');
const { intersections } = require('../../audit-content-review.cjs');
const { loadArchive, references, TIERS } = require('./archive.cjs');

const overlap = (a, b) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
const seconds = ranges => ranges.reduce((total, range) => total + range.end - range.start, 0);
const matches = (a, b) => overlap(a, b) > 0 && Math.abs(a.start - b.start) <= 5 && Math.abs(a.end - b.end) <= 5;

function compare(state, parts) {
  const rows = [];
  for (const { item, source, ref } of state.rows) {
    const community = references(parts.get(`${item.bvid}:${item.cid}`) || []);
    rows.push({ bvid: item.bvid, split: item.split, duration: source.duration,
      reviewed: ref.skip.map(segment => {
        const hit = community.find(row => matches(segment, row)), near = community.filter(row => overlap(segment, row) > 0)
          .sort((a, b) => overlap(segment, b) - overlap(segment, a))[0];
        return { start: segment.start, end: segment.end, community: hit ? 'matched' : near ? 'overlap' : 'absent',
          startError: (hit || near) ? (hit || near).start - segment.start : null, endError: (hit || near) ? (hit || near).end - segment.end : null };
      }),
      community: community.map(row => {
        const hit = ref.skip.find(segment => matches(segment, row)), near = ref.skip.find(segment => overlap(segment, row) > 0);
        const keep = seconds(intersections([row], ref.keepSpeech)), length = row.end - row.start;
        return { start: row.start, end: row.end, tier: row.tier, users: row.users,
          reviewed: hit ? 'matched' : near ? 'overlap' : keep > 0.5 * length ? 'reviewed-as-content' : 'unreviewed',
          startError: (hit || near) ? row.start - (hit || near).start : null, endError: (hit || near) ? row.end - (hit || near).end : null };
      }) });
  }
  const reviewed = rows.flatMap(row => row.reviewed), community = rows.flatMap(row => row.community);
  const tally = (list, key) => list.reduce((counts, item) => ({ ...counts, [item[key]]: (counts[item[key]] || 0) + 1 }), {});
  const quantiles = values => { const sorted = values.slice().sort((a, b) => a - b);
    return Object.fromEntries([10, 25, 50, 75, 90].map(p => [`p${p}`, Math.round(10 * sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p / 100))]) / 10])); };
  const off = community.filter(row => row.reviewed === 'overlap');
  return { videos: rows.length, videosWithCommunityRows: rows.filter(row => row.community.length).length,
    reviewedAds: reviewed.length, reviewedAdsInArchive: tally(reviewed, 'community'),
    communitySegments: community.length, communityAgainstReview: tally(community, 'reviewed'),
    byTier: Object.fromEntries(TIERS.map(tier => [tier, tally(community.filter(row => row.tier === tier), 'reviewed')])),
    boundaryErrorWhenOverlapping: off.length ? { start: quantiles(off.map(row => row.startError)), end: quantiles(off.map(row => row.endError)) } : null,
    rows };
}

if (require.main === module) {
  const [archive, output] = process.argv.slice(2);
  if (!archive) { console.error('Usage: node compare-with-benchmark.cjs <sponsorTimes.csv> [report.json]'); process.exit(1); }
  const report = compare(loadBenchmark(), loadArchive(archive));
  if (output) fs.writeFileSync(output, JSON.stringify(report, null, 1) + '\n');
  const { rows, ...summary } = report;
  console.log(JSON.stringify(summary, null, 2));
}
module.exports = { compare };
