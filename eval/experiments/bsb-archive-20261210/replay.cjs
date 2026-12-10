#!/usr/bin/env node
'use strict';
// Replay the real extension code over collected parts and compare its markings
// with the community's sponsor rows. The rows are references for scoring only;
// the detector receives the same whitelisted inputs as in every other replay.
//
//   node replay.cjs <branch | scr directory> <seeds.json[,more.json]> <videos directory[,player directory]> <report.json> [development | holdout | all] [no-subtitles]
const fs = require('node:fs');
const path = require('node:path');
const { loadProduction, runVideo } = require('../../runner.cjs');
const { detectorInput, normalizeReplay } = require('../../evaluate-segments.cjs');
const { resolveSource } = require('../../../tests/export-source.cjs');

const TOLERANCE = 5;
// Uploaders, not videos, are divided: a habit of one channel learned on the
// development side cannot be rewarded on the holdout side. Look at the holdout
// only to confirm a change that was settled on development.
const { createHash } = require('node:crypto');
const HOLDOUT_SHARE = 0.3;
function splitOf(record) {
  const author = record.creator?.mid ?? `unknown:${record.bvid}`;
  const draw = createHash('sha256').update(`bsb-fresh-split-v1\0${author}`).digest().readUInt32BE(0) / 0x100000000;
  return draw < HOLDOUT_SHARE ? 'holdout' : 'development';
}
const overlap = (a, b) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
const matches = (ref, mark) => overlap(ref, mark) > 0 && Math.abs(ref.start - mark.start) <= TOLERANCE
  && Math.abs(ref.end - mark.end) <= TOLERANCE;

// One marking may answer one reference: no credit for fragments or duplicates.
function assign(refs, marks) {
  const edges = marks.map(mark => refs.map((ref, index) => ({ index, error: Math.abs(ref.start - mark.start) + Math.abs(ref.end - mark.end), ok: matches(ref, mark) }))
    .filter(edge => edge.ok).sort((a, b) => a.error - b.error).map(edge => edge.index));
  const owner = new Map();
  const place = (mark, seen) => {
    for (const ref of edges[mark]) {
      if (seen.has(ref)) continue;
      seen.add(ref);
      if (!owner.has(ref) || place(owner.get(ref), seen)) { owner.set(ref, mark); return true; }
    }
    return false;
  };
  marks.forEach((_, index) => place(index, new Set()));
  return owner;
}

function score(seed, record, replay) {
  const refs = seed.references, marks = replay.candidates;
  const automatic = new Set(replay.automaticSegments.map(segment => `${segment.start}:${segment.end}`));
  const owner = assign(refs, marks), matched = new Set(owner.values());
  const markings = marks.map((mark, index) => {
    const touched = refs.map((ref, refIndex) => ({ ref, refIndex, shared: overlap(ref, mark) })).filter(item => item.shared > 0)
      .sort((a, b) => b.shared - a.shared)[0];
    const outside = touched ? Math.max(0, touched.ref.start - mark.start) + Math.max(0, mark.end - touched.ref.end) : mark.end - mark.start;
    const zone = seed.otherZones.find(other => overlap(other, mark) > 0.5 * Math.min(other.end - other.start, mark.end - mark.start));
    // correct: both ends within tolerance. inside: part of a labelled ad and
    // nothing else. spill: a labelled ad plus more than the tolerance of
    // something else. other-label: the community filed these seconds under a
    // different category or rejected them as sponsor. unlabelled: nobody
    // marked these seconds, which is not proof that they are main content.
    const status = matched.has(index) ? 'correct' : touched ? (outside <= TOLERANCE ? 'inside' : 'spill')
      : zone ? 'other-label' : seed.fullVideoLabels.length ? 'whole-video-label' : 'unlabelled';
    return { start: mark.start, end: mark.end, source: mark.source || null, reason: mark.reason || null,
      automatic: automatic.has(`${mark.start}:${mark.end}`), status, reference: touched?.refIndex ?? null,
      startError: touched ? mark.start - touched.ref.start : null, endError: touched ? mark.end - touched.ref.end : null,
      zone: !touched && zone ? `${zone.category}:${zone.state}` : null, support: mark.support ?? null,
      keywords: (mark.matchedKeywords || []).slice(0, 8) };
  });
  const references = refs.map((ref, index) => {
    const best = owner.has(index) ? markings[owner.get(index)]
      : markings.filter(mark => mark.reference === index).sort((a, b) => overlap(ref, b) - overlap(ref, a))[0];
    return { ...ref, outcome: owner.has(index) ? 'matched' : best ? 'partial' : 'missed',
      marking: best ? { start: best.start, end: best.end, source: best.source, automatic: best.automatic,
        startError: best.start - ref.start, endError: best.end - ref.end } : null };
  });
  return { bvid: record.bvid, cid: record.cid, stratum: seed.stratum, split: splitOf(record), duration: record.duration, title: record.title,
    creator: record.creator?.mid ?? null, danmaku: record.danmaku.length, danmakuTotal: record.stat?.danmaku ?? null,
    subtitles: record.subtitles.length, references, markings };
}

// Seconds rather than segments: how much of the labelled sponsor time the
// markings cover, and how much time they take outside it (which includes
// stretches the community filed under another category or never labelled).
function union(spans) {
  const merged = [];
  for (const span of [...spans].sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && span.start <= last.end) last.end = Math.max(last.end, span.end);
    else merged.push({ start: span.start, end: span.end });
  }
  return merged;
}
const total = spans => spans.reduce((sum, span) => sum + span.end - span.start, 0);
const shared = (a, b) => a.reduce((sum, one) => sum + b.reduce((inner, other) => inner + overlap(one, other), 0), 0);
function seconds(rows) {
  const sum = { sponsor: 0, covered: 0, coveredAutomatically: 0, markedOutside: 0, automaticOutside: 0 };
  for (const row of rows) {
    const refs = union(row.references), marks = union(row.markings), auto = union(row.markings.filter(mark => mark.automatic));
    sum.sponsor += total(refs);
    sum.covered += shared(refs, marks);
    sum.coveredAutomatically += shared(refs, auto);
    sum.markedOutside += total(marks) - shared(refs, marks);
    sum.automaticOutside += total(auto) - shared(refs, auto);
  }
  return Object.fromEntries(Object.entries(sum).map(([name, value]) => [name, Math.round(value)]));
}

function summarize(rows) {
  const refs = rows.flatMap(row => row.references), marks = rows.flatMap(row => row.markings), auto = marks.filter(mark => mark.automatic);
  const count = (list, key, value) => list.filter(item => item[key] === value).length;
  const tally = list => Object.fromEntries(['correct', 'inside', 'spill', 'other-label', 'whole-video-label', 'unlabelled']
    .map(status => [status, count(list, 'status', status)]));
  return { videos: rows.length, references: refs.length, matched: count(refs, 'outcome', 'matched'), partial: count(refs, 'outcome', 'partial'),
    missed: count(refs, 'outcome', 'missed'), videosAllMatched: rows.filter(row => row.references.every(ref => ref.outcome === 'matched')).length,
    videosAnyMarking: rows.filter(row => row.markings.length).length, markings: marks.length, markingStatus: tally(marks),
    automatic: auto.length, automaticStatus: tally(auto), seconds: seconds(rows) };
}

// The public record of a part, with the subtitles and chapters collected
// through a login (collect-player.mjs) when a second directory is given.
function loadRecord(directory, seed) {
  const [publicDirectory, playerDirectory] = directory.split(',');
  const filename = path.join(publicDirectory, `${seed.bvid}-${seed.cid}.json`);
  if (!fs.existsSync(filename)) return null;
  const record = JSON.parse(fs.readFileSync(filename, 'utf8'));
  const player = playerDirectory && path.join(playerDirectory, `${seed.bvid}-${seed.cid}.json`);
  record.playerStatus = 'not-collected';
  if (player && fs.existsSync(player)) {
    const extra = JSON.parse(fs.readFileSync(player, 'utf8'));
    Object.assign(record, { subtitles: extra.subtitles || [], chapters: extra.chapters || [], playerStatus: extra.acquisition?.subtitles || 'unknown' });
  }
  return record;
}

async function run(sourceDir, seeds, directory, { transform = input => input } = {}) {
  const production = loadProduction(null, { sourceDir });
  const rows = [], excluded = { notCollected: 0, metadataFailed: 0, danmakuFailed: 0, durationChanged: 0, invalidReference: 0 };
  const seen = new Set();
  for (const seed of seeds) {
    // A part listed in two strata is replayed once, in the first.
    if (seen.has(`${seed.bvid}:${seed.cid}`)) continue;
    seen.add(`${seed.bvid}:${seed.cid}`);
    const record = loadRecord(directory, seed);
    if (!record) { excluded.notCollected++; continue; }
    if (record.acquisition.metadata !== 'available') { excluded.metadataFailed++; continue; }
    // With a player directory, replay only parts whose player data has arrived.
    if (directory.includes(',') && record.playerStatus === 'not-collected') { excluded.playerNotCollected = (excluded.playerNotCollected || 0) + 1; continue; }
    if (record.acquisition.danmaku !== 'available') { excluded.danmakuFailed++; continue; }
    // The labels were made on a file of this length; a different length is a different cut.
    if (Math.abs(record.duration - seed.videoDuration) > 2) { excluded.durationChanged++; continue; }
    if (seed.references.some(ref => ref.end > record.duration + 2)) { excluded.invalidReference++; continue; }
    const replay = normalizeReplay(record, await runVideo(transform(detectorInput(record)), production));
    rows.push(score(seed, record, replay));
  }
  const groups = {};
  for (const split of ['development', 'holdout']) for (const stratum of [...new Set(seeds.map(seed => seed.stratum))]) {
    groups[`${split}/${stratum}`] = rows.filter(row => row.split === split && row.stratum === stratum);
  }
  return { kind: 'bsb-archive-replay', createdAt: new Date().toISOString(), sourceSha256: production.sourceSha256,
    policy: `A marking is correct when both ends are within ${TOLERANCE} s of one community sponsor segment (one-to-one). Unlabelled seconds are not known to be main content.`,
    excluded, summary: Object.fromEntries(Object.entries(groups).map(([name, members]) => [name, summarize(members)])), rows };
}

function format(report) {
  const line = (name, s) => `${name} | ${s.videos} | ${s.references ? `${s.matched}/${s.references} (${(100 * s.matched / s.references).toFixed(1)}%)` : '—'} | ${s.partial} | ${s.missed} | ${s.markings} | ${s.markingStatus.correct}/${s.markingStatus.inside}/${s.markingStatus.spill}/${s.markingStatus['other-label']}/${s.markingStatus.unlabelled} | ${s.automatic}: ${s.automaticStatus.correct}/${s.automaticStatus.inside}/${s.automaticStatus.spill}/${s.automaticStatus['other-label']}/${s.automaticStatus.unlabelled}`;
  const share = (part, whole) => (whole ? `${(100 * part / whole).toFixed(1)}%` : '—');
  const time = (name, s) => `${name} | ${s.seconds.sponsor} | ${s.seconds.covered} (${share(s.seconds.covered, s.seconds.sponsor)}) | ${s.seconds.coveredAutomatically} (${share(s.seconds.coveredAutomatically, s.seconds.sponsor)}) | ${s.seconds.markedOutside} | ${s.seconds.automaticOutside}`;
  return ['分层 | 视频 | 广告段两端都对 | 找到但边界不合格 | 完全没标 | 标记总数 | 标记：正确/在广告内/越界/其他类别/无标注 | 自动跳转：正确/在广告内/越界/其他类别/无标注',
    '--- | --- | --- | --- | --- | --- | --- | ---', ...Object.entries(report.summary).map(([name, s]) => line(name, s)),
    '', '分层 | 社区标注的广告秒数 | 被标记覆盖 | 其中自动跳过 | 标记落在广告标注之外的秒数 | 其中自动跳过',
    '--- | --- | --- | --- | --- | ---', ...Object.entries(report.summary).filter(([, s]) => s.seconds).map(([name, s]) => time(name, s))].join('\n');
}

if (require.main === module) (async () => {
  const [spec, seedFile, directory, output, scope = 'development', mode] = process.argv.slice(2);
  if (!spec || !seedFile || !directory || !output || !['development', 'holdout', 'all'].includes(scope)) {
    console.error('Usage: node replay.cjs <branch | scr directory> <seeds.json[,more.json]> <videos directory[,player directory]> <report.json> [development | holdout | all] [no-subtitles]');
    process.exit(1);
  }
  const source = resolveSource(spec);
  try {
    const seeds = seedFile.split(',').flatMap(file => JSON.parse(fs.readFileSync(file, 'utf8')).videos);
    const report = await run(source.directory, seeds, directory,
      mode === 'no-subtitles' ? { transform: input => ({ ...input, subtitles: [] }) } : {});
    if (scope !== 'all') {
      // Keep the other side out of the file as well as out of the table.
      report.rows = report.rows.filter(row => row.split === scope);
      report.summary = Object.fromEntries(Object.entries(report.summary).filter(([name]) => name.startsWith(scope)));
    }
    report.scope = scope;
    report.source = source.label;
    fs.mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
    fs.writeFileSync(output, JSON.stringify(report) + '\n');
    console.log(`评测对象：${source.label}\n排除：${JSON.stringify(report.excluded)}\n${format(report)}`);
  } finally {
    source.cleanup();
  }
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
module.exports = { TOLERANCE, HOLDOUT_SHARE, splitOf, matches, assign, score, summarize, loadRecord, run, format };
