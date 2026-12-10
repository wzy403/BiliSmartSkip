#!/usr/bin/env node
'use strict';
// Every group of comments that names one jump destination, with what supports
// it and whether the community labelled an ad ending there. This is the table
// behind the question "which kinds of evidence deserve a prompt, and which an
// unprompted skip": the shipped rules decide per cluster, so they are judged
// per cluster, on videos with labelled ads and on videos presumed to have none.
//
//   node clusters.cjs <scr directory> <output.json> <development | holdout | all> <videos directory> <seeds.json> [more seeds.json ...]
const fs = require('node:fs');
const path = require('node:path');
const { splitOf } = require('./replay.cjs');

const overlap = (a, b) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));

function describe(cluster, signals, seed, record, production) {
  const { LIMITS } = production;
  const members = signals.pointers.filter(pointer => pointer.destination - pointer.time >= LIMITS.minSeconds
    && pointer.destination - pointer.time <= LIMITS.maxSeconds
    && Math.abs(pointer.destination - cluster.end) <= (pointer.kind === 'presses' ? LIMITS.pressTolerance : LIMITS.destinationTolerance));
  const kinds = {};
  for (const pointer of members) kinds[pointer.kind] = (kinds[pointer.kind] || 0) + 1;
  const window = reaction => reaction.time >= cluster.start - 3 && reaction.time <= Math.min(cluster.end + 5, cluster.start + LIMITS.reactionSeconds);
  const reactions = signals.adReactions.filter(window);
  const ref = seed.references.map(candidate => ({ candidate, error: Math.abs(candidate.end - cluster.end) }))
    .filter(item => item.error <= 5 && overlap(item.candidate, cluster) > 0).sort((a, b) => a.error - b.error)[0]?.candidate;
  const touched = seed.references.find(candidate => overlap(candidate, cluster) > 0);
  const zone = seed.otherZones.find(other => overlap(other, cluster) > 0.5 * Math.min(other.end - other.start, cluster.end - cluster.start));
  const zoneEnd = seed.otherZones.find(other => Math.abs(other.end - cluster.end) <= 5 && overlap(other, cluster) > 0);
  return { bvid: record.bvid, stratum: seed.stratum, duration: record.duration, start: cluster.start, end: cluster.end,
    length: cluster.end - cluster.start, burst: cluster.burst, count: cluster.count, cueCount: cluster.cueCount, cues: cluster.cues,
    arrivals: cluster.arrivals, kinds, reactionTexts: new Set(reactions.map(reaction => reaction.text)).size, reactionComments: reactions.length,
    // ad-end: the destination is the end of a labelled ad. in-ad: it lands
    // elsewhere inside or across one. other: the community filed the stretch
    // under another category. none: nobody labelled anything there.
    label: ref ? 'ad-end' : touched ? 'in-ad' : (zoneEnd || zone) ? `other:${(zoneEnd || zone).category}` : 'none',
    startError: ref ? cluster.start - ref.start : null, endError: ref ? cluster.end - ref.end : null,
    texts: cluster.references.map(reference => `${reference.time.toFixed(0)}s ${reference.text}`) };
}

function run(sourceDir, seedFiles, directory, scope) {
  const production = require(path.resolve(sourceDir, 'ad-signals.js'));
  const rows = [], videos = {};
  for (const seedFile of seedFiles) for (const seed of JSON.parse(fs.readFileSync(seedFile, 'utf8')).videos) {
    const filename = path.join(directory, `${seed.bvid}-${seed.cid}.json`);
    if (!fs.existsSync(filename)) continue;
    const record = JSON.parse(fs.readFileSync(filename, 'utf8'));
    if (record.acquisition.metadata !== 'available' || record.acquisition.danmaku !== 'available') continue;
    if (Math.abs(record.duration - seed.videoDuration) > 2 || (scope !== 'all' && splitOf(record) !== scope)) continue;
    videos[seed.stratum] = (videos[seed.stratum] || 0) + 1;
    const signals = production.collectSignals(record.danmaku);
    for (const cluster of production.pointerClusters(signals, record.duration)) rows.push(describe(cluster, signals, seed, record, production));
  }
  return { videos, rows };
}

if (require.main === module) {
  const [sourceDir, output, scope, directory, ...seedFiles] = process.argv.slice(2);
  if (!seedFiles.length || !['development', 'holdout', 'all'].includes(scope)) {
    console.error('Usage: node clusters.cjs <scr directory> <output.json> <development | holdout | all> <videos directory> <seeds.json> [more seeds.json ...]');
    process.exit(1);
  }
  const result = run(sourceDir, seedFiles, directory, scope);
  fs.writeFileSync(output, JSON.stringify({ kind: 'bsb-archive-pointer-clusters', scope, ...result }) + '\n');
  const tally = {};
  for (const row of result.rows) { const key = `${row.stratum} ${row.label.split(':')[0]}`; tally[key] = (tally[key] || 0) + 1; }
  console.log(JSON.stringify({ videos: result.videos, clusters: result.rows.length, tally }, null, 2));
}
module.exports = { describe, run };
