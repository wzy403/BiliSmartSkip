#!/usr/bin/env node
'use strict';
// How far can one comment be trusted? For every way of writing a destination,
// counted on videos with community-marked ads: how often a comment that nobody
// else echoes names the end of a marked ad, and how often one does that agrees
// with other comments. These are the figures quoted in the detector's tests.
//
//   node singles.cjs <scr directory> <videos directory> <development | holdout> <seeds.json> [more seeds.json ...]
const fs = require('node:fs');
const path = require('node:path');
const { splitOf } = require('./replay.cjs');

function run(sourceDir, directory, scope, seedFiles) {
  const production = require(path.resolve(sourceDir, 'ad-signals.js')), { LIMITS } = production;
  const tally = {}, count = (table, row, hit) => {
    const cell = (tally[table] = tally[table] || {})[row] = tally[table][row] || { comments: 0, atAdEnd: 0 };
    cell.comments++; cell.atAdEnd += hit ? 1 : 0;
  };
  let videos = 0;
  for (const seedFile of seedFiles) for (const seed of JSON.parse(fs.readFileSync(seedFile, 'utf8')).videos) {
    const filename = path.join(directory, `${seed.bvid}-${seed.cid}.json`);
    if (!fs.existsSync(filename)) continue;
    const record = JSON.parse(fs.readFileSync(filename, 'utf8'));
    if (record.acquisition.metadata !== 'available' || record.acquisition.danmaku !== 'available') continue;
    if (Math.abs(record.duration - seed.videoDuration) > 2 || splitOf(record) !== scope) continue;
    videos++;
    const signals = production.collectSignals(record.danmaku);
    const plausible = item => item.destination - item.time >= LIMITS.minSeconds && item.destination - item.time <= LIMITS.maxSeconds
      && item.destination <= record.duration + 2;
    const all = [...signals.pointers.map(pointer => ({ ...pointer, role: 'pointer' })),
      ...(signals.witnesses || []).map(witness => ({ ...witness, role: 'witness' }))].filter(plausible);
    const atAdEnd = item => seed.references.some(ref => Math.abs(item.destination - ref.end) <= (item.kind === 'presses' ? 15 : 5)
      && item.time >= ref.start - 30 && item.time < ref.end);
    for (const item of all) {
      // Echoed: another comment within a minute names the same second in a format that is a time by itself.
      const echoed = all.some(other => other !== item && other.role === 'pointer' && Math.abs(other.time - item.time) <= LIMITS.reactionSeconds
        && Math.abs(other.destination - item.destination) <= (other.kind === 'presses' || item.kind === 'presses' ? LIMITS.pressTolerance : LIMITS.destinationTolerance));
      const jump = item.destination - item.time;
      const family = item.role === 'witness' ? 'number without a separator'
        : item.kind === 'presses' ? 'key presses'
          : item.cue ? (item.kind === 'code' ? 'NNN工程 and the like' : 'time with a jump word')
            : item.alone ? (item.time >= LIMITS.openingSeconds && jump <= LIMITS.usualSeconds ? 'time and nothing else, 30 s in, jump <= 2 min'
              : 'time and nothing else, opening seconds or longer jump') : 'time inside a remark';
      count(echoed ? 'echoed by another comment' : 'lone', family, atAdEnd(item));
    }
    const overlap = (a, b) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
    for (const cluster of production.pointerClusters(signals, record.duration)) {
      const ends = seed.references.some(ref => Math.abs(ref.end - cluster.end) <= 5 && overlap(ref, cluster) > 0);
      count('destinations by where the jump starts', cluster.start < LIMITS.openingSeconds ? 'first 30 s'
        : cluster.start < LIMITS.introSeconds ? '30-60 s' : 'after a minute', ends);
      if (cluster.cues.includes('感谢')) count('destinations', 'a bare number thanked by name on landing', ends);
    }
  }
  return { scope, videos, tally };
}

if (require.main === module) {
  const [sourceDir, directory, scope, ...seedFiles] = process.argv.slice(2);
  if (!seedFiles.length || !['development', 'holdout'].includes(scope)) {
    console.error('Usage: node singles.cjs <scr directory> <videos directory> <development | holdout> <seeds.json> [more seeds.json ...]');
    process.exit(1);
  }
  const result = run(sourceDir, directory, scope, seedFiles);
  console.log(`${result.scope}: ${result.videos} videos. comments (or destinations) | of them at the end of a community-marked ad`);
  for (const [table, rows] of Object.entries(result.tally)) {
    console.log(`\n${table}`);
    for (const [row, cell] of Object.entries(rows).sort()) {
      console.log(`  ${row.padEnd(56)} ${String(cell.comments).padStart(5)} | ${String(cell.atAdEnd).padStart(5)}  ${(100 * cell.atAdEnd / cell.comments).toFixed(0)}%`);
    }
  }
}
module.exports = { run };
