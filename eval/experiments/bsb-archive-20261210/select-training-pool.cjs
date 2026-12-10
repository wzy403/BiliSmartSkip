#!/usr/bin/env node
'use strict';
// The parts whose transcripts the line table learns from: the reliable stratum
// of the BilibiliSponsorBlock export (see select-seeds.cjs) beyond the parts
// already drawn for evaluation, in the same hash order. Which of them may be
// used is decided later, once their uploaders are known: train-table.cjs
// leaves out the holdout side of the split and the reviewed benchmark's
// uploaders.
//
//   node select-training-pool.cjs <sponsorTimes.csv> <output.json> <size> <evaluation seeds.json[,more.json]> [known corpus files ...]
//
// The known corpus files must be the ones select-seeds.cjs was given.
const fs = require('node:fs');
const { loadArchive, fileSha256 } = require('./archive.cjs');
const { knownVideos, select } = require('./select-seeds.cjs');

if (require.main === module) {
  const [archive, output, size, evaluationList, ...knownFiles] = process.argv.slice(2);
  if (!archive || !output || !(Number(size) > 0) || !evaluationList) {
    console.error('Usage: node select-training-pool.cjs <sponsorTimes.csv> <output.json> <size> <evaluation seeds.json[,more.json]> [known corpus files ...]');
    process.exit(1);
  }
  const drawn = new Set(evaluationList.split(',').flatMap(file => JSON.parse(fs.readFileSync(file, 'utf8')).videos)
    .map(seed => `${seed.bvid}:${seed.cid}`));
  const known = knownVideos(knownFiles), result = select(loadArchive(archive), known, { reliable: Infinity, tail: 0 });
  const videos = result.seeds.filter(seed => !drawn.has(`${seed.bvid}:${seed.cid}`)).slice(0, Number(size))
    .map(({ position, ...seed }) => ({ ...seed, stratum: 'train-reliable' }));
  fs.writeFileSync(output, JSON.stringify({ kind: 'bsb-archive-seeds-training-pool', seed: 'bsb-fresh-20261210',
    archive: { file: archive, sha256: fileSha256(archive) }, knownVideosExcluded: known.size, pools: result.pools, skipped: result.skipped,
    policy: 'The reliable stratum of select-seeds.cjs beyond the parts drawn for evaluation, in the same hash order.',
    videos }, null, 1) + '\n');
  console.log(JSON.stringify({ pools: result.pools, evaluationParts: drawn.size, selected: videos.length }));
}
