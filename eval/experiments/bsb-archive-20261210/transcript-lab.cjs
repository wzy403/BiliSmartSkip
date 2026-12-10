'use strict';
// Workbench for reading sponsor passages out of a transcript: subtitles
// collected through a login plus the community's sponsor segments as labels.
// Trains the line table the extension ships (pitch-model.js), decodes
// passages from line scores, and scores them against the community segments.
// Labels are used here only; nothing in this file runs in the extension.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { loadRecord, splitOf } = require('./replay.cjs');
const { train } = require('../../train-pitch-model.cjs');

const overlap = (a, b) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));

// Parts with a transcript, their labels, and the side of the uploader split they fall on.
function loadCorpus(seedFiles, directory, { withoutAuthors = new Set() } = {}) {
  const corpus = [], seen = new Set(), skipped = { notCollected: 0, noPage: 0, noTranscript: 0, durationChanged: 0, excludedAuthor: 0 };
  for (const seedFile of seedFiles) for (const seed of JSON.parse(fs.readFileSync(seedFile, 'utf8')).videos) {
    const key = `${seed.bvid}:${seed.cid}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const record = loadRecord(directory, seed);
    if (!record || record.playerStatus === 'not-collected') { skipped.notCollected++; continue; }
    if (record.acquisition.metadata !== 'available') { skipped.noPage++; continue; }
    if (Math.abs(record.duration - seed.videoDuration) > 2 || seed.references.some(ref => ref.end > record.duration + 2)) { skipped.durationChanged++; continue; }
    if (!record.subtitles.length) { skipped.noTranscript++; continue; }
    const author = `id:${record.creator?.mid ?? `unknown:${record.bvid}`}`;
    if (withoutAuthors.has(author)) { skipped.excludedAuthor++; continue; }
    record.subtitles = record.subtitles.filter(line => line && Number.isFinite(line.from) && Number.isFinite(line.to) && line.to > line.from
      && typeof line.content === 'string').sort((a, b) => a.from - b.from || a.to - b.to);
    corpus.push({ seed, record, author, split: splitOf(record) });
  }
  return { corpus, skipped };
}

// The reviewed 438-video benchmark in the same shape, for training on one
// source and testing on the other. References are the reviewed should-skip
// ads; ads the review decided to keep are left out of both classes.
function benchmarkCorpus(state) {
  return state.rows.map(({ item, source, ref, review }) => ({
    seed: { bvid: item.bvid, cid: item.cid, stratum: `benchmark-${item.split}`, references: ref.skip.map(segment => ({ start: segment.start, end: segment.end, tier: 'reviewed' })),
      otherZones: (review.segments || []).filter(segment => !(segment.skipDecision === 'skip' && segment.confidence === 'high'))
        .map(segment => ({ start: segment.start, end: segment.end, category: 'sponsor', state: 'reviewed-keep-or-uncertain' })), fullVideoLabels: [] },
    record: { ...source, subtitles: source.subtitles.slice().sort((a, b) => a.from - b.from || a.to - b.to) }, author: item.author, split: `benchmark-${item.split}` }));
}

// 1 = inside a community sponsor segment, 0 = outside every labelled stretch,
// -1 = not to be learned from: straddling a boundary, or in a stretch the
// community filed as self-promotion or voted down as sponsor.
function labelLines(item) {
  const unsure = item.seed.otherZones.filter(zone => zone.category === 'sponsor' || zone.category === 'selfpromo' || zone.category === 'exclusive_access');
  return item.record.subtitles.map(line => {
    const span = { start: line.from, end: line.to }, length = line.to - line.from;
    const inside = Math.max(0, ...item.seed.references.map(ref => overlap(ref, span)));
    if (inside >= 0.9 * length) return 1;
    if (inside > 0.1 * length) return -1;
    return unsure.some(zone => overlap(zone, span) > 0) ? -1 : 0;
  });
}

const foldOf = (author, folds) => createHash('sha256').update(`transcript-lab-v1:${author}`).digest().readUInt32BE(0) % folds;

function trainTable(items, lineFeatures, options = {}) {
  const videos = items.map(item => {
    const labels = labelLines(item);
    return { author: item.author, lines: item.record.subtitles.map((line, index) => ({ features: [...lineFeatures(line.content)], label: labels[index] }))
      .filter(line => line.label >= 0) };
  });
  return train(videos, options);
}

const lineScore = (model, features) => { let logit = model.bias; for (const feature of features) logit += model.weights.get(feature) || 0; return logit; };

// Passages decoded from line scores by the extension's own decoder, so that
// what is tuned here is what ships. `production` is the ad-signals.js module.
function decode(lines, scores, params = {}, production = decode.production) {
  const rule = { shift: 0, clip: 6, switchCost: 6, minSeconds: 10, maxSeconds: 300, minScore: 0, tailFloor: -Infinity, ownLevel: Infinity, ...params };
  const scored = lines.map((line, index) => ({ from: line.from, to: line.to, logit: scores[index] }));
  return production.passages(scored, rule).map(passage => ({ start: scored[passage.first].from, end: scored[passage.last].to,
    first: passage.first, last: passage.last, score: passage.score }))
    .filter(segment => segment.score >= rule.minScore && segment.end - segment.start >= rule.minSeconds && segment.end - segment.start <= rule.maxSeconds);
}

// How the decoded passages compare with the community's: both ends within 5 s
// (the project's criterion), or at least the same stretch (IoU >= 0.5).
function assess(items, segmentsOf) {
  const tally = { videos: items.length, references: 0, matched: 0, found: 0, touched: 0, segments: 0, segmentsOnAd: 0, segmentsElsewhere: 0, segmentsOnOtherLabels: 0 };
  for (const item of items) {
    const segments = segmentsOf(item), refs = item.seed.references;
    tally.references += refs.length; tally.segments += segments.length;
    for (const ref of refs) {
      const best = segments.map(segment => ({ segment, shared: overlap(ref, segment) })).filter(entry => entry.shared > 0).sort((a, b) => b.shared - a.shared)[0];
      if (!best) continue;
      tally.touched++;
      const union = Math.max(ref.end, best.segment.end) - Math.min(ref.start, best.segment.start);
      if (best.shared / union >= 0.5) tally.found++;
      if (Math.abs(best.segment.start - ref.start) <= 5 && Math.abs(best.segment.end - ref.end) <= 5) tally.matched++;
    }
    for (const segment of segments) {
      if (refs.some(ref => overlap(ref, segment) > 0)) tally.segmentsOnAd++;
      else if (item.seed.otherZones.some(zone => overlap(zone, segment) > 0.5 * Math.min(zone.end - zone.start, segment.end - segment.start))) tally.segmentsOnOtherLabels++;
      else tally.segmentsElsewhere++;
    }
  }
  return tally;
}

// Area under the ROC curve of line scores against line labels (unknown lines left out).
function lineAuc(pairs) {
  const sorted = pairs.slice().sort((a, b) => a.score - b.score);
  let rank = 0, positives = 0, sum = 0;
  for (let i = 0; i < sorted.length;) {
    let j = i;
    while (j < sorted.length && sorted[j].score === sorted[i].score) j++;
    const average = (i + j + 1) / 2;
    for (let k = i; k < j; k++) if (sorted[k].label === 1) { sum += average; positives++; }
    rank = j; i = j;
  }
  const negatives = sorted.length - positives;
  return positives && negatives ? (sum - positives * (positives + 1) / 2) / (positives * negatives) : NaN;
}

module.exports = { loadCorpus, benchmarkCorpus, labelLines, foldOf, trainTable, lineScore, decode, assess, lineAuc, overlap };
