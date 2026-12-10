#!/usr/bin/env node
'use strict';
// The reviewed 438-video benchmark replayed through the whole extension with
// the table each source directory ships. A table fitted by train-table.cjs has
// never seen the benchmark's uploaders, so no refitting per fold is needed:
// what is replayed is exactly what ships.
//
//   node replay-benchmark.cjs <scr directory>[,<scr directory>...] [--no-subtitles] [--wrong-keep]
//
// --wrong-keep lists every marking that takes speech the review keeps: who
// made it, how many kept seconds, and whether it would be skipped unprompted.
// Run from the test-branch root.
const path = require('node:path');
const { loadBenchmark } = require('../../content-benchmark.cjs');
const { loadProduction, runVideo } = require('../../runner.cjs');
const { detectorInput, normalizeReplay } = require('../../evaluate-segments.cjs');
const { assess, summarize } = require('../../compare-release-markings.cjs');
const { automatic } = require('../../cross-validate-pitch-model.cjs');

const overlap = (a, b) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));

// Where a marking that takes kept speech sits, in the review's own terms.
function place(candidate, ref, review) {
  const skip = ref.skip.filter(segment => overlap(segment, candidate) > 0);
  if (skip.length) return 'edge of a should-skip ad';
  const kept = (review.segments || []).some(segment => segment.skipDecision !== 'skip' && segment.contentType === 'ad'
    && overlap(segment, candidate) > 0.3 * (candidate.end - candidate.start));
  return kept ? 'ad the review keeps' : ref.skip.length ? 'elsewhere in a video with ads' : 'video without a should-skip ad';
}

async function replay(sourceDir, { withoutSubtitles = false } = {}) {
  const production = loadProduction(null, { sourceDir: path.resolve(sourceDir) }), rows = [];
  for (const { item, source, ref, quality, review } of loadBenchmark().rows) {
    const input = detectorInput(source);
    if (withoutSubtitles) input.subtitles = [];
    const result = normalizeReplay(source, await runVideo(input, production));
    const assessed = assess(ref, result.candidates, quality);
    const taken = new Set(result.automaticSegments.map(segment => `${segment.start}:${segment.end}`));
    rows.push({ bvid: item.bvid, split: item.split, title: source.title,
      versions: { current: { ...assessed, automaticSegments: result.automaticSegments, seekDestinations: result.seekDestinations } },
      markings: assessed.markings.map((marking, index) => {
        const candidate = result.candidates[index];
        return { ...marking, maker: `${candidate.source}/${candidate.reason}`, automatic: taken.has(`${candidate.start}:${candidate.end}`),
          place: marking.status === 'wrong-keep' ? place(candidate, ref, review) : null };
      }) });
  }
  return rows;
}

function report(rows, split) {
  const members = rows.filter(row => row.split === split), marks = members.flatMap(row => row.markings);
  const taken = marks.filter(mark => mark.automatic), seconds = list => list.reduce((sum, mark) => sum + mark.end - mark.start, 0);
  const kept = list => list.reduce((sum, mark) => sum + mark.extraKeepSeconds, 0);
  return { summary: summarize(members, 'current'), automatic: automatic(members),
    keptSeconds: Math.round(kept(marks)), automaticSeconds: Math.round(seconds(taken)), automaticKeptSeconds: Math.round(kept(taken)) };
}

if (require.main === module) (async () => {
  const args = process.argv.slice(2), flags = new Set(args.filter(arg => arg.startsWith('--')));
  const [list] = args.filter(arg => !arg.startsWith('--'));
  if (!list) { console.error('Usage: node replay-benchmark.cjs <scr directory>[,<scr directory>...] [--no-subtitles] [--wrong-keep]'); process.exit(1); }
  for (const sourceDir of list.split(',')) {
    const rows = await replay(sourceDir, { withoutSubtitles: flags.has('--no-subtitles') });
    console.log(`${path.resolve(sourceDir)}${flags.has('--no-subtitles') ? ' (no subtitles)' : ''}`);
    for (const split of ['development', 'validation']) {
      const { summary: s, automatic: a, keptSeconds, automaticSeconds, automaticKeptSeconds } = report(rows, split);
      console.log(`  ${split.padEnd(11)} 正确 ${s.correctMarkings}/${s.totalMarkings} (${s.correctPercent.toFixed(1)}%)  误标正文 ${s.wrongKeepMarkings} (${keptSeconds} 秒)  边界不合格 ${s.partialOrBoundary}  广告完整的视频 ${s.videosWithAllAdsCorrect}/${s.videosWithSkipAds}`
        + `  | 自动跳转 ${a.segments}: 正确 ${a.correct} / 广告内 ${a.insideAd} / 误跳正文 ${a.wrongKeep}，共 ${automaticSeconds} 秒，其中正文 ${automaticKeptSeconds} 秒`);
    }
    if (flags.has('--wrong-keep')) {
      for (const row of rows) for (const mark of row.markings) {
        if (mark.status !== 'wrong-keep') continue;
        console.log(`    ${row.split.padEnd(11)} ${row.bvid} ${mark.start.toFixed(1)}-${mark.end.toFixed(1)} ${mark.maker}${mark.automatic ? ' 自动' : ''}  正文 ${mark.extraKeepSeconds.toFixed(0)} 秒  ${mark.place}  《${(row.title || '').slice(0, 30)}》`);
      }
    }
  }
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
module.exports = { replay, report };
