#!/usr/bin/env node
'use strict';
// Honest development figure for an extension whose line table is fitted on the
// same corpus: uploaders are divided into folds, and each fold's videos are
// replayed through the whole extension with a table fitted without them.
// Holdout uploaders take no part; they are replayed with the shipped table by
// replay.cjs.
//
//   node replay-cv.cjs <scr directory> <videos directory,player directory> <evaluation seeds.json[,more]> <training-only seeds.json[,more] | -> <report.json> [options as JSON]
//
// Run from the test-branch root.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const lab = require('./transcript-lab.cjs');
const { run, summarize, format, loadRecord, splitOf } = require('./replay.cjs');
const { serialize, benchmarkAuthors, PASSAGE } = require('./train-table.cjs');

const FOLDS = 5;
const authorOf = record => `id:${record.creator?.mid ?? `unknown:${record.bvid}`}`;

async function crossReplay(sourceDir, directory, evaluationSeeds, trainingSeedFiles, options = {}) {
  const { lineFeatures } = require(path.resolve(sourceDir, 'ad-signals.js'));
  const without = benchmarkAuthors();
  const training = lab.loadCorpus(trainingSeedFiles, directory, { withoutAuthors: without }).corpus
    .filter(item => item.split !== 'holdout' && item.seed.references.length);
  const rows = [], temporary = [];
  try {
    for (let fold = 0; fold < FOLDS; fold++) {
      const model = lab.trainTable(training.filter(item => lab.foldOf(item.author, FOLDS) !== fold), lineFeatures, options.train || {});
      const directoryForFold = fs.mkdtempSync(path.join(os.tmpdir(), 'bss-replay-cv-'));
      temporary.push(directoryForFold);
      for (const name of fs.readdirSync(sourceDir)) if (name.endsWith('.js')) fs.copyFileSync(path.join(sourceDir, name), path.join(directoryForFold, name));
      fs.writeFileSync(path.join(directoryForFold, 'pitch-model.js'), serialize(model, { ...PASSAGE, ...(options.passage || {}) }, { fold, videos: model.videos }));
      const seeds = evaluationSeeds.filter(seed => {
        const record = loadRecord(directory, seed);
        return record && record.acquisition.metadata === 'available' && splitOf(record) === 'development' && lab.foldOf(authorOf(record), FOLDS) === fold;
      });
      const report = await run(directoryForFold, seeds, directory, options.withoutSubtitles ? { transform: input => ({ ...input, subtitles: [] }) } : {});
      rows.push(...report.rows);
    }
  } finally {
    for (const directoryForFold of temporary) fs.rmSync(directoryForFold, { recursive: true, force: true });
  }
  const groups = {};
  for (const row of rows) (groups[`development/${row.stratum}`] = groups[`development/${row.stratum}`] || []).push(row);
  return { kind: 'bsb-archive-replay-cross-validated', createdAt: new Date().toISOString(), folds: FOLDS, trainingVideos: training.length,
    summary: Object.fromEntries(Object.entries(groups).map(([name, members]) => [name, summarize(members)])), rows };
}

if (require.main === module) (async () => {
  const [sourceDir, directory, evaluationList, trainingList, output, optionsJson] = process.argv.slice(2);
  if (!output) { console.error('Usage: node replay-cv.cjs <scr directory> <videos directory,player directory> <evaluation seeds.json[,more]> <training-only seeds.json[,more] | -> <report.json> [options as JSON]'); process.exit(1); }
  const evaluationFiles = evaluationList.split(','), trainingFiles = [...evaluationFiles, ...(trainingList === '-' ? [] : trainingList.split(','))];
  const seen = new Set(), evaluationSeeds = evaluationFiles.flatMap(file => JSON.parse(fs.readFileSync(file, 'utf8')).videos)
    .filter(seed => !seen.has(`${seed.bvid}:${seed.cid}`) && seen.add(`${seed.bvid}:${seed.cid}`));
  const report = await crossReplay(path.resolve(sourceDir), directory, evaluationSeeds, trainingFiles, optionsJson ? JSON.parse(optionsJson) : {});
  fs.mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
  fs.writeFileSync(output, JSON.stringify(report) + '\n');
  console.log(`tables fitted on ${report.trainingVideos} videos (minus each fold's uploaders)\n${format(report)}`);
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
module.exports = { crossReplay };
