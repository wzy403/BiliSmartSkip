#!/usr/bin/env node
'use strict';
// Fast comparison of community-evidence variants: calls ad-signals.js detect()
// directly on each collected part (no player, no page pipeline), and scores it
// like replay.cjs. For iterating on development data; the numbers to quote come
// from replay.cjs, which runs the whole extension.
//
//   node quick.cjs <development | holdout> <videos directory> <seeds.json[,more.json]> <scr directory> [more scr directories ...]
const fs = require('node:fs');
const path = require('node:path');
const { splitOf, score, summarize } = require('./replay.cjs');

function loadRecords(seedFiles, directory, scope) {
  const records = [];
  for (const seedFile of seedFiles) for (const seed of JSON.parse(fs.readFileSync(seedFile, 'utf8')).videos) {
    const filename = path.join(directory, `${seed.bvid}-${seed.cid}.json`);
    if (!fs.existsSync(filename)) continue;
    const record = JSON.parse(fs.readFileSync(filename, 'utf8'));
    if (record.acquisition.metadata !== 'available' || record.acquisition.danmaku !== 'available') continue;
    if (Math.abs(record.duration - seed.videoDuration) > 2 || splitOf(record) !== scope) continue;
    if (seed.references.some(ref => ref.end > record.duration + 2)) continue;
    records.push({ seed, record });
  }
  return records;
}

function loadVariant(directory) {
  const context = {}, load = name => {
    const filename = path.resolve(directory, name);
    delete require.cache[filename];
    return require(filename);
  };
  // The pitch table is a browser global; evaluate it the way the page would.
  const model = new Function(`${fs.readFileSync(path.resolve(directory, 'pitch-model.js'), 'utf8')}\nreturn BILI_PITCH_MODEL;`)();
  return { signals: load('ad-signals.js'), model, context };
}

function evaluate(records, variant) {
  const rows = records.map(({ seed, record }) => {
    const marks = variant.signals.detect({ duration: record.duration, danmaku: record.danmaku, subtitles: record.subtitles }, { model: variant.model });
    return score(seed, record, { candidates: marks, automaticSegments: marks.filter(mark => mark.requiresConfirmation === false) });
  });
  const groups = {};
  for (const row of rows) (groups[row.stratum] = groups[row.stratum] || []).push(row);
  return { rows, summary: Object.fromEntries(Object.entries(groups).map(([name, members]) => [name, summarize(members)])) };
}

function line(name, s) {
  const m = s.markingStatus, a = s.automaticStatus;
  return `${name.padEnd(34)} ${String(s.videos).padStart(4)} | ${String(s.matched).padStart(3)}/${String(s.references).padEnd(4)} ${(s.references ? 100 * s.matched / s.references : 0).toFixed(1).padStart(5)}% | part ${String(s.partial).padStart(3)} miss ${String(s.missed).padStart(3)} | marks ${String(s.markings).padStart(3)}: ${m.correct}/${m.inside}/${m.spill}/${m['other-label']}/${m.unlabelled} | auto ${String(s.automatic).padStart(3)}: ${a.correct}/${a.inside}/${a.spill}/${a['other-label']}/${a.unlabelled} | videos marked ${s.videosAnyMarking}`;
}

if (require.main === module) {
  const [scope, directory, seedList, ...variants] = process.argv.slice(2);
  if (!variants.length || !['development', 'holdout'].includes(scope)) {
    console.error('Usage: node quick.cjs <development | holdout> <videos directory> <seeds.json[,more.json]> <scr directory> [more scr directories ...]');
    process.exit(1);
  }
  const records = loadRecords(seedList.split(','), directory, scope);
  console.log(`${scope}: ${records.length} parts.  matched/refs | partial missed | markings: correct/inside/spill/other-label/unlabelled | automatic: same`);
  for (const variantDir of variants) {
    const result = evaluate(records, loadVariant(variantDir));
    for (const [name, summary] of Object.entries(result.summary)) console.log(line(`${path.basename(path.dirname(path.resolve(variantDir, 'x')))}:${name}`, summary));
  }
}
module.exports = { loadRecords, loadVariant, evaluate, line };
