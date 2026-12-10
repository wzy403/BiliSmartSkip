#!/usr/bin/env node
'use strict';
// Cross-validated estimate for the transcript table and the passage decoder:
// uploaders are divided into folds, each fold's videos are scored by a table
// that never saw that uploader. Holdout uploaders are left out entirely.
//
//   node transcript-cv.cjs <scr directory> <videos directory,player directory> <seeds.json[,more.json]> [options as JSON]
const path = require('node:path');
const lab = require('./transcript-lab.cjs');

function crossValidate(items, lineFeatures, { folds = 5, trainOptions = {}, grid = [{}] } = {}) {
  const pairs = [], decoded = grid.map(() => new Map());
  let features = 0;
  for (let fold = 0; fold < folds; fold++) {
    const held = items.filter(item => lab.foldOf(item.author, folds) === fold);
    const model = lab.trainTable(items.filter(item => lab.foldOf(item.author, folds) !== fold), lineFeatures, trainOptions);
    features = model.weights.size;
    for (const item of held) {
      const labels = lab.labelLines(item), lines = item.record.subtitles;
      const scores = lines.map(line => lab.lineScore(model, lineFeatures(line.content)));
      scores.forEach((score, index) => { if (labels[index] >= 0) pairs.push({ score, label: labels[index] }); });
      grid.forEach((params, index) => decoded[index].set(item, lab.decode(lines, scores, params)));
    }
  }
  return { auc: lab.lineAuc(pairs), features, lines: pairs.length, adLines: pairs.filter(pair => pair.label === 1).length,
    results: grid.map((params, index) => ({ params, ...lab.assess(items, item => decoded[index].get(item)) })) };
}

if (require.main === module) {
  const [sourceDir, directory, seedList, optionsJson] = process.argv.slice(2);
  if (!seedList) { console.error('Usage: node transcript-cv.cjs <scr directory> <videos directory,player directory> <seeds.json[,more.json]> [options as JSON]'); process.exit(1); }
  const options = optionsJson ? JSON.parse(optionsJson) : {};
  const production = require(path.resolve(sourceDir, 'ad-signals.js')), { lineFeatures } = production;
  lab.decode.production = production;
  const { corpus, skipped } = lab.loadCorpus(seedList.split(','), directory);
  const items = corpus.filter(item => item.split !== 'holdout');
  const sponsored = items.filter(item => item.seed.references.length);
  console.log(`videos with a transcript: ${items.length} (with sponsor labels ${sponsored.length}); left out: holdout ${corpus.length - items.length}, ${JSON.stringify(skipped)}`);
  const grid = options.grid || [{ shift: 0, switchCost: 6 }, { shift: 0, switchCost: 10 }, { shift: 0.5, switchCost: 8 }, { shift: 1, switchCost: 8 }, { shift: 1, switchCost: 12 }, { shift: 1.5, switchCost: 10 }];
  const result = crossValidate(items, lineFeatures, { folds: options.folds || 5, trainOptions: options.train || {}, grid });
  console.log(`line AUC ${result.auc.toFixed(4)} over ${result.lines} lines (${result.adLines} in ads), table of ${result.features} features`);
  console.log('decoder params | refs | both ends ±5 s | same stretch (IoU>=0.5) | touched | passages | on an ad / other label / elsewhere');
  for (const row of result.results) {
    console.log(`${JSON.stringify(row.params)} | ${row.references} | ${row.matched} (${(100 * row.matched / row.references).toFixed(1)}%) | ${row.found} (${(100 * row.found / row.references).toFixed(1)}%) | ${row.touched} | ${row.segments} | ${row.segmentsOnAd} / ${row.segmentsOnOtherLabels} / ${row.segmentsElsewhere}`);
  }
}
module.exports = { crossValidate };
