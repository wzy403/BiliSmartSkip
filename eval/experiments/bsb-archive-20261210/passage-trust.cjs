#!/usr/bin/env node
'use strict';
// When can a passage read from the transcript be skipped without asking? For
// every decoded passage (table fitted without the video's uploader): what
// supports it, and whether skipping it would have cost anything but the ad.
//   exact      both ends within 5 s of a community segment
//   safe       inside a community segment (plus 5 s): only ad is skipped, some may be left
//   overshoot  touches a segment but skips more than 5 s outside it
//   other      on a stretch the community filed under another category
//   stray      nothing labelled there
//
//   node passage-trust.cjs <scr directory> <videos directory,player directory> <seeds.json[,more.json]> [options as JSON]
const path = require('node:path');
const lab = require('./transcript-lab.cjs');

function collect(items, production, { folds = 5, trainOptions = {}, decodeParams = { shift: -0.5, switchCost: 12 } } = {}) {
  const rows = [];
  for (let fold = 0; fold < folds; fold++) {
    const model = lab.trainTable(items.filter(item => lab.foldOf(item.author, folds) !== fold && item.seed.references.length), production.lineFeatures, trainOptions);
    for (const item of items.filter(item => lab.foldOf(item.author, folds) === fold)) {
      const { record, seed } = item, lines = record.subtitles;
      const scores = lines.map(line => lab.lineScore(model, production.lineFeatures(line.content)));
      const signals = production.collectSignals(record.danmaku);
      for (const passage of lab.decode(lines, scores, decodeParams)) {
        const body = lines.slice(passage.first, passage.last + 1).map(line => production.commercialEvidence(line.content));
        const ref = seed.references.map(candidate => ({ candidate, shared: lab.overlap(candidate, passage) })).filter(entry => entry.shared > 0)
          .sort((a, b) => b.shared - a.shared)[0]?.candidate;
        const zone = !ref && seed.otherZones.find(other => lab.overlap(other, passage) > 0.5 * Math.min(other.end - other.start, passage.end - passage.start));
        const outside = ref ? Math.max(0, ref.start - passage.start) + Math.max(0, passage.end - ref.end) : passage.end - passage.start;
        rows.push({ bvid: seed.bvid, stratum: seed.stratum, start: passage.start, end: passage.end, seconds: passage.end - passage.start, score: passage.score,
          lines: passage.last - passage.first + 1, decisive: body.reduce((n, e) => n + e.decisive, 0), strong: body.reduce((n, e) => n + e.strong, 0),
          reactions: signals.adReactions.filter(reaction => reaction.time >= passage.start - 10 && reaction.time <= Math.min(passage.end, passage.start + 30)).length,
          arrivals: signals.arrivals.filter(arrival => arrival.time >= passage.end - 5 && arrival.time <= passage.end + 12).length,
          startError: ref ? passage.start - ref.start : null, endError: ref ? passage.end - ref.end : null, outside,
          outcome: ref ? (Math.abs(passage.start - ref.start) <= 5 && Math.abs(passage.end - ref.end) <= 5 ? 'exact' : outside <= 5 ? 'safe' : 'overshoot')
            : zone ? 'other' : 'stray' });
      }
    }
  }
  return rows;
}

function table(rows, name, test) {
  const picked = rows.filter(test), count = outcome => picked.filter(row => row.outcome === outcome).length;
  const n = picked.length || 1;
  const seconds = picked.reduce((sum, row) => sum + row.seconds, 0), outside = picked.reduce((sum, row) => sum + row.outside, 0);
  return `${name.padEnd(46)} ${String(picked.length).padStart(5)} | exact ${String(count('exact')).padStart(4)} (${(100 * count('exact') / n).toFixed(0)}%) safe ${String(count('safe')).padStart(4)} overshoot ${String(count('overshoot')).padStart(4)} (${(100 * count('overshoot') / n).toFixed(0)}%) other ${String(count('other')).padStart(3)} stray ${String(count('stray')).padStart(3)} (${(100 * count('stray') / n).toFixed(0)}%) | ${Math.round(seconds)} s, outside any segment ${Math.round(outside)} s (${(100 * outside / (seconds || 1)).toFixed(1)}%)`;
}

if (require.main === module) {
  const [sourceDir, directory, seedList, optionsJson] = process.argv.slice(2);
  if (!seedList) { console.error('Usage: node passage-trust.cjs <scr directory> <videos directory,player directory> <seeds.json[,more.json]> [options as JSON]'); process.exit(1); }
  const production = require(path.resolve(sourceDir, 'ad-signals.js'));
  lab.decode.production = production;
  const { corpus } = lab.loadCorpus(seedList.split(','), directory);
  const items = corpus.filter(item => item.split !== 'holdout');
  const rows = collect(items, production, optionsJson ? JSON.parse(optionsJson) : {});
  const sponsored = rows.filter(row => row.stratum === 'reliable' || row.stratum === 'tail' || row.stratum === 'train-reliable');
  const clean = rows.filter(row => row.stratum.startsWith('presumed-clean'));
  console.log(`videos ${items.length}; passages on videos with sponsor labels ${sponsored.length}, on presumed-clean videos ${clean.length}`);
  for (const [name, test] of [['all', () => true], ['score >= 20', row => row.score >= 20], ['score >= 40', row => row.score >= 40], ['score >= 80', row => row.score >= 80],
    ['a decisive phrase', row => row.decisive >= 1], ['two decisive phrases', row => row.decisive >= 2], ['no commercial phrase at all', row => row.decisive + row.strong === 0],
    ['ad reactions at the start >= 1', row => row.reactions >= 1], ['ad reactions at the start >= 2', row => row.reactions >= 2], ['ad reactions >= 3', row => row.reactions >= 3],
    ['arrivals at the end >= 1', row => row.arrivals >= 1], ['reactions >= 2 and decisive', row => row.reactions >= 2 && row.decisive >= 1],
    ['reactions >= 2 and score >= 40', row => row.reactions >= 2 && row.score >= 40], ['decisive >= 2 and score >= 40', row => row.decisive >= 2 && row.score >= 40],
    ['shorter than 20 s', row => row.seconds < 20], ['20-120 s', row => row.seconds >= 20 && row.seconds <= 120], ['longer than 120 s', row => row.seconds > 120]]) {
    console.log(table(sponsored, name, test));
  }
  if (clean.length) {
    console.log(table(clean, 'presumed-clean videos: all passages', () => true));
    for (const row of clean) console.log(`  ${row.bvid} ${row.start.toFixed(0)}-${row.end.toFixed(0)} score ${row.score.toFixed(0)} decisive ${row.decisive} strong ${row.strong} reactions ${row.reactions} arrivals ${row.arrivals} ${row.outcome}`);
  }
  const touching = sponsored.filter(row => row.startError !== null);
  const share = test => `${touching.filter(test).length}`;
  console.log(`\nof ${touching.length} passages on a community segment: start early >5 s ${share(row => row.startError < -5)}, start late >5 s ${share(row => row.startError > 5)}, end early >5 s ${share(row => row.endError < -5)}, end late >5 s ${share(row => row.endError > 5)}`);
}
module.exports = { collect };
