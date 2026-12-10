#!/usr/bin/env node
'use strict';
// Fit the line table the extension ships (scr/pitch-model.js) on transcripts
// collected for the BilibiliSponsorBlock sample, with the community's sponsor
// segments as labels. Left out of the fit: every uploader on the holdout side
// of the split, and every uploader of the reviewed 438-video benchmark, so
// that both stay tests the table has never seen. The same inputs always give
// the same file.
//
//   node train-table.cjs <scr directory> <videos directory,player directory> <seeds.json[,more.json]> <output pitch-model.js> [options as JSON] [parts list to write.json]
//
// options: { train: {keep, minAuthors, epochs, ...}, passage: {shift, clip, switchCost, minScore, plainScore, tailFloor, ownLevel, within, trustScore} }
// Run from the test-branch root (the benchmark's uploaders are read from it).
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const lab = require('./transcript-lab.cjs');

const PASSAGE = Object.freeze({ shift: -0.75, clip: 6, switchCost: 12, minScore: 20, plainScore: 30, tailFloor: 0, ownLevel: -2, within: 1, trustScore: 40 });

function serialize(model, passage, provenance) {
  const { unit } = model.options, pairs = new Map(), words = {};
  for (const [feature, weight] of [...model.weights].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const quantized = Math.round(weight / unit);
    if (!quantized) continue;
    if (/^[a-z]+$/.test(feature)) words[feature] = quantized;
    else if (feature.length === 2) pairs.set(quantized, (pairs.get(quantized) || '') + feature);
    else throw new Error(`Unexpected feature shape: ${feature}`);
  }
  const body = { version: 2, bias: Math.round(model.bias * 1000) / 1000, unit,
    pairs: Object.fromEntries([...pairs].sort((a, b) => a[0] - b[0])), words, passage };
  const features = [...pairs.values()].reduce((total, text) => total + text.length / 2, 0) + Object.keys(words).length;
  return ['// == BiliSmartSkip: generated pitch-likeness table ==',
    '// Do not edit by hand. Regenerate on test-branch with',
    '// eval/experiments/bsb-archive-20261210/train-table.cjs.',
    '// Each two-character pair (or Latin word) seen in a subtitle line adds its weight',
    '// (in `unit` logits) to that line; positive lines read like a sponsor pitch.',
    '// ad-signals.js decodes sponsor passages from these line scores with the',
    '// `passage` rule, which was fitted together with the table.',
    `// Provenance: ${JSON.stringify({ ...provenance, features })}`,
    `const BILI_PITCH_MODEL = Object.freeze(${JSON.stringify(body)});`, ''].join('\n');
}

function benchmarkAuthors() {
  // Reviewed videos are a test for this table, never its teacher.
  const { loadBenchmark } = require('../../content-benchmark.cjs');
  return new Set(loadBenchmark().rows.map(row => row.item.author).filter(author => author !== 'unknown-creator'));
}

function trainingItems(seedFiles, directory, withoutAuthors) {
  const { corpus, skipped } = lab.loadCorpus(seedFiles, directory, { withoutAuthors });
  return { items: corpus.filter(item => item.split !== 'holdout' && item.seed.references.length), skipped,
    heldOut: corpus.filter(item => item.split === 'holdout').length };
}

const partKey = item => `${item.seed.bvid}:${item.seed.cid}:${item.record.subtitles.length}`;

// The table and the list of parts it was fitted on. With `only` (such a list)
// the fit is restricted to exactly those parts, so that a shipped table can be
// reproduced after more transcripts have been collected; null when one of
// them is no longer available as it was.
function build(sourceDir, directory, seedFiles, options = {}, only = null) {
  const { lineFeatures } = require(path.resolve(sourceDir, 'ad-signals.js'));
  const all = trainingItems(seedFiles, directory, benchmarkAuthors());
  const wanted = only && new Set(only), items = wanted ? all.items.filter(item => wanted.has(partKey(item))) : all.items;
  if (wanted && items.length !== wanted.size) return null;
  const model = lab.trainTable(items, lineFeatures, options.train || {});
  const passage = { ...PASSAGE, ...(options.passage || {}) }, parts = items.map(partKey).sort();
  const corpus = createHash('sha256').update(parts.join('\n')).digest('hex');
  const text = serialize(model, passage, { corpus: `bsb-archive-20261210:${corpus.slice(0, 16)}`, videos: model.videos, lines: model.lines,
    uploadersHeldOut: 'holdout split and reviewed benchmark', options: model.options });
  return { text, model, passage, parts, leftOut: { holdoutVideos: all.heldOut, benchmarkUploaderVideos: all.skipped.excludedAuthor } };
}

if (require.main === module) {
  const [sourceDir, directory, seedList, output, optionsJson, partsFile] = process.argv.slice(2);
  if (!output) { console.error('Usage: node train-table.cjs <scr directory> <videos directory,player directory> <seeds.json[,more.json]> <output pitch-model.js> [options as JSON] [parts list to write.json]'); process.exit(1); }
  const built = build(sourceDir, directory, seedList.split(','), optionsJson ? JSON.parse(optionsJson) : {});
  fs.mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
  fs.writeFileSync(output, built.text);
  // What the shipped table was fitted on, for eval/train-pitch-model.test.cjs to refit from.
  if (partsFile) fs.writeFileSync(partsFile, JSON.stringify({ kind: 'bsb-table-corpus', seeds: seedList.split(',').map(file => path.basename(file)),
    train: built.model.options, parts: built.parts }) + '\n');
  console.log(JSON.stringify({ output, bytes: Buffer.byteLength(built.text), videos: built.model.videos, lines: built.model.lines, features: built.model.weights.size,
    passage: built.passage, leftOut: built.leftOut, sha256: createHash('sha256').update(built.text).digest('hex') }, null, 2));
}
module.exports = { PASSAGE, serialize, benchmarkAuthors, trainingItems, build };
