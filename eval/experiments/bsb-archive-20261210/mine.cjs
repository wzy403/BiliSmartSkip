#!/usr/bin/env node
'use strict';
// Which ways of writing a jump destination, and which words, really mark an ad?
// Counted on the development side only, against the community's segments:
//   - for each way of writing a time, how often a forward-pointing comment
//     names the end of a labelled ad (chance level is a few percent);
//   - for each short phrase, how concentrated it is where ads begin or end.
// Unlabelled seconds may hide ads, so every share here is a lower bound.
//
//   node mine.cjs <scr directory> <seeds.json> <videos directory> <output.json>
const fs = require('node:fs');
const path = require('node:path');
const { splitOf } = require('./replay.cjs');

const tidy = text => String(text ?? '').replace(/\s+/g, ' ').trim();
const FORWARD = { min: 10, max: 300 };

function families(text, production) {
  const found = [], add = (family, seconds, extra = {}) => { if (Number.isFinite(seconds)) found.push({ family, seconds, ...extra }); };
  const read = production.readComment({ time: 0, textContent: text });
  // Whatever the shipped parser makes of the comment, measured as it is used.
  // (Key presses are relative to the comment's own time: the caller adds it.)
  if (read?.pointer) add(`shipped:${read.pointer.kind}${read.pointer.cue ? '+cue' : ''}`, read.pointer.destination, { relative: read.pointer.kind === 'presses' });
  else {
    const clock = production.parseClock(text);
    if (clock) add(`shipped-rejected:${clock.kind}${read?.arrival ? ':thanks' : ''}`, clock.seconds);
    const alone = text.match(/^\D{0,3}?(\d{1,2})([0-5]\d)\D{0,3}$/);
    if (!clock && alone) add('bare-number-alone', alone[1] * 60 + +alone[2]);
    if (!clock && !alone) for (const m of text.matchAll(/(?<![\d.:：])(\d{1,2})([0-5]\d)(?![\d.:：])/g)) {
      add('bare-number-in-text', m[1] * 60 + +m[2], { before: text.slice(Math.max(0, m.index - 2), m.index), after: text.slice(m.index + m[0].length, m.index + m[0].length + 3) });
    }
    if (!/(?<!左)(?:向右|右方向键?|右键|右边|右|→|方向键右|按右)/.test(text)) {
      for (const m of text.matchAll(/(?<!\d)(\d{1,2})\s*(下|次|个)/g)) if (+m[1] >= 3) add(`bare-presses:${m[2]}`, m[1] * 5, { relative: true, before: text.slice(Math.max(0, m.index - 3), m.index) });
    }
    for (const m of text.matchAll(/(?:快进|跳过?|往后|向后|前进|拖|等|后)\D{0,4}?(\d{1,3})\s*(?:秒|s)/gi)) add('relative-seconds', +m[1], { relative: true });
  }
  return found;
}

function mineTimes(records, production) {
  const stats = new Map(), contexts = new Map(), examples = new Map();
  const bump = (map, key, hit) => { const entry = map.get(key) || { n: 0, hits: 0, videos: new Set() }; entry.n++; entry.hits += hit ? 1 : 0; map.set(key, entry); return entry; };
  for (const { record, seed } of records) {
    for (const comment of record.danmaku) {
      const text = tidy(comment.textContent);
      if (!text || text.length > 40) continue;
      for (const found of families(text, production)) {
        const destination = found.relative ? comment.time + found.seconds : found.seconds;
        const ahead = destination - comment.time;
        if (ahead < FORWARD.min || ahead > FORWARD.max || destination > record.duration + 2) continue;
        const slack = found.relative ? 15 : 5;
        const hit = seed.references.some(ref => Math.abs(destination - ref.end) <= slack && comment.time >= ref.start - 30 && comment.time < ref.end);
        bump(stats, found.family, hit).videos.add(record.bvid);
        if (found.family === 'bare-number-in-text') {
          bump(contexts, `after:${found.after.slice(0, 2)}`, hit).videos.add(record.bvid);
          bump(contexts, `before:${found.before}`, hit).videos.add(record.bvid);
        }
        if (found.family.startsWith('bare-presses')) bump(contexts, `press-before:${found.before.slice(-2)}`, hit).videos.add(record.bvid);
        const list = examples.get(`${found.family}:${hit ? 'hit' : 'miss'}`) || [];
        if (list.length < 400) list.push(`${record.bvid} @${comment.time.toFixed(0)}→${destination.toFixed(0)} ${text}`);
        examples.set(`${found.family}:${hit ? 'hit' : 'miss'}`, list);
      }
    }
  }
  const table = map => [...map].map(([key, entry]) => ({ key, n: entry.n, hits: entry.hits, share: entry.hits / entry.n, videos: entry.videos.size }));
  return { families: table(stats).sort((a, b) => b.n - a.n), contexts: table(contexts).filter(row => row.n >= 4).sort((a, b) => b.hits - a.hits || b.share - a.share),
    examples: Object.fromEntries(examples) };
}

function grams(text) {
  const out = new Set();
  for (const run of text.toLowerCase().replace(/[^一-鿿a-z0-9]+/g, ' ').split(' ')) {
    for (const size of [2, 3, 4]) for (let i = 0; i + size <= run.length; i++) out.add(run.slice(i, i + size));
  }
  return out;
}

function minePhrases(records) {
  const zones = ['start', 'end', 'inside', 'outside'], totals = Object.fromEntries(zones.map(zone => [zone, 0])), counts = new Map();
  for (const { record, seed } of records) {
    for (const comment of record.danmaku) {
      const text = tidy(comment.textContent);
      if (!text || text.length > 40) continue;
      const t = comment.time, refs = seed.references;
      const zone = refs.some(ref => t >= ref.start - 3 && t <= Math.min(ref.end, ref.start + 25)) ? 'start'
        : refs.some(ref => t >= ref.end - 2 && t <= ref.end + 10) ? 'end'
          : refs.some(ref => t > ref.start && t < ref.end) ? 'inside' : 'outside';
      totals[zone]++;
      for (const gram of grams(text)) {
        let entry = counts.get(gram);
        if (!entry) counts.set(gram, entry = { start: 0, end: 0, inside: 0, outside: 0, videos: new Set() });
        entry[zone]++; entry.videos.add(record.bvid);
      }
    }
  }
  const all = zones.reduce((sum, zone) => sum + totals[zone], 0);
  const rank = zone => [...counts].map(([gram, entry]) => {
    const n = zones.reduce((sum, name) => sum + entry[name], 0);
    return { gram, n, [zone]: entry[zone], share: entry[zone] / n, inAd: (entry.start + entry.inside) / n, videos: entry.videos.size };
  }).filter(row => row.videos >= 6 && row[zone] >= 8 && row.share >= 6 * totals[zone] / all)
    .sort((a, b) => b[zone] * b.share - a[zone] * a.share).slice(0, 400);
  return { totals, baseline: Object.fromEntries(zones.map(zone => [zone, totals[zone] / all])), start: rank('start'), end: rank('end') };
}

if (require.main === module) {
  const [sourceDir, seedFile, directory, output] = process.argv.slice(2);
  if (!output) { console.error('Usage: node mine.cjs <scr directory> <seeds.json> <videos directory> <output.json>'); process.exit(1); }
  const production = require(path.resolve(sourceDir, 'ad-signals.js'));
  const records = [];
  for (const seed of JSON.parse(fs.readFileSync(seedFile, 'utf8')).videos) {
    const filename = path.join(directory, `${seed.bvid}-${seed.cid}.json`);
    if (!fs.existsSync(filename)) continue;
    const record = JSON.parse(fs.readFileSync(filename, 'utf8'));
    if (record.acquisition.metadata !== 'available' || record.acquisition.danmaku !== 'available') continue;
    if (Math.abs(record.duration - seed.videoDuration) > 2 || splitOf(record) !== 'development') continue;
    records.push({ record, seed });
  }
  const times = mineTimes(records, production), phrases = minePhrases(records.filter(item => item.seed.stratum === 'reliable'));
  fs.writeFileSync(output, JSON.stringify({ kind: 'bsb-archive-mining', videos: records.length, times, phrases }) + '\n');
  console.log(`development videos: ${records.length}`);
  console.log('way of writing | forward comments | name a labelled ad end | share | videos');
  for (const row of times.families) console.log(`${row.key} | ${row.n} | ${row.hits} | ${(100 * row.share).toFixed(1)}% | ${row.videos}`);
}
module.exports = { families, mineTimes, minePhrases, grams };
