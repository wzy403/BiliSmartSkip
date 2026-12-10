#!/usr/bin/env node
'use strict';
// What did viewers leave around each community-labelled ad, and how much of it
// does the detector read? For every reference segment this lists the danmaku
// evidence near it, independently of the detector's own parser, so that missed
// ads can be split into "nothing to go on", "evidence in a format the parser
// does not read" and "evidence read but not acted on".
//
//   node evidence.cjs <scr directory> <replay report.json> <seeds.json> <videos directory> <output.json>
const fs = require('node:fs');
const path = require('node:path');

// Deliberately liberal: any way of writing a playback time. Matches only count
// when they land on the labelled end, so stray numbers rarely qualify by chance.
const ZH = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
function zhNumber(text) {
  if (/^\d+$/.test(text)) return Number(text);
  if (text === '十') return 10;
  if (text.includes('十')) { const [a, b] = text.split('十'); return (a ? ZH[a] : 1) * 10 + (b ? ZH[b] : 0); }
  if (text.length === 2 && text[0] === '零') return ZH[text[1]];
  return text.length === 1 ? ZH[text] : NaN;
}
function looseTimes(text) {
  const times = [], add = (seconds, form) => { if (Number.isFinite(seconds) && seconds > 0) times.push({ seconds, form }); };
  for (const m of text.matchAll(/(\d{1,2})\s*[:：∶;；]\s*(\d{1,2})\s*[:：∶;；]\s*(\d{2})/g)) add(m[1] * 3600 + m[2] * 60 + +m[3], 'h:mm:ss');
  for (const m of text.matchAll(/(\d{1,3})\s*[:：∶;；]\s*(\d{2})/g)) add(m[1] * 60 + +m[2], 'm:ss');
  for (const m of text.matchAll(/(\d{1,3})\s*[.．,，·、。'′’`"“”\-—_~～/\\|\s]\s*(\d{2})(?!\d)/g)) add(m[1] * 60 + +m[2], 'm?ss');
  for (const m of text.matchAll(/([\d零一二两三四五六七八九十]{1,3})\s*分\s*钟?\s*半/g)) add(zhNumber(m[1]) * 60 + 30, 'N分半');
  for (const m of text.matchAll(/([\d零一二两三四五六七八九十]{1,3})\s*分\s*钟?\s*([\d零一二两三四五六七八九十]{1,3})\s*秒?/g)) add(zhNumber(m[1]) * 60 + zhNumber(m[2]), 'N分N秒');
  for (const m of text.matchAll(/([\d零一二两三四五六七八九十]{1,3})\s*分\s*钟?(?![\d零一二两三四五六七八九十半])/g)) add(zhNumber(m[1]) * 60, 'N分');
  for (const m of text.matchAll(/(?<![\d.:：])(\d{1,2})([0-5]\d)(?![\d.:：])/g)) add(m[1] * 60 + +m[2], 'mss');
  for (const m of text.matchAll(/(\d{1,2})\s*[mM分]\s*(\d{1,2})\s*[sS]?/g)) add(m[1] * 60 + +m[2], 'NmNs');
  for (const m of text.matchAll(/(\d{2,4})\s*(?:秒|s\b)/gi)) add(+m[1], 'N秒');
  return times;
}
// Relative jumps: "N presses of the right arrow" (5 s each) or "N seconds later".
function looseRelative(text) {
  const jumps = [];
  for (const m of text.matchAll(/(\d{1,3})\s*(?:下|次|个)/g)) jumps.push({ seconds: m[1] * 5, form: 'N下' });
  for (const m of text.matchAll(/([零一二两三四五六七八九十]{1,3})\s*(?:下|次)/g)) jumps.push({ seconds: zhNumber(m[1]) * 5, form: '中文N下' });
  for (const m of text.matchAll(/(?:快进|后|跳|往后|向后|前进)\D{0,4}(\d{1,3})\s*(?:秒|s)/gi)) jumps.push({ seconds: +m[1], form: '快进N秒' });
  return jumps.filter(jump => Number.isFinite(jump.seconds) && jump.seconds > 0);
}
const AD_TALK = /广告|广子|恰饭|接广|商单|金主|甲方|赞助|硬广|软广|带货|植入|推广|恰|饭|猝不及防|防不胜防|丝滑|转场|来了来了|开始了|图穷匕见|开始带货|卖货|乙方|爸爸|商务|充值|又来|典|绷/;
const RETURN_TALK = /回来|着陆|降落|落地|空降成功|跳伞成功|正片|结束|完了|跳过|感谢|谢谢|多谢|工程|认证|指路|课代表|君|侠/;

function evidenceFor(ref, record, signals) {
  const near = (time, from, to) => time >= from && time <= to;
  const length = ref.end - ref.start;
  // Comments that could send a viewer to the end of this ad are posted from a
  // little before it starts until shortly before it ends.
  const window = record.danmaku.filter(comment => near(comment.time, ref.start - 20, ref.end - 5));
  const absolute = [], relative = [];
  for (const comment of window) {
    const text = String(comment.textContent);
    if (text.length > 40) continue;
    for (const time of looseTimes(text)) if (Math.abs(time.seconds - ref.end) <= 6) absolute.push({ time: comment.time, text, form: time.form, value: time.seconds });
    for (const jump of looseRelative(text)) if (Math.abs(comment.time + jump.seconds - ref.end) <= 15) relative.push({ time: comment.time, text, form: jump.form, value: comment.time + jump.seconds });
  }
  const uniqueBy = list => [...new Map(list.map(item => [`${item.time}:${item.text}`, item])).values()];
  const parsed = signals.pointers.filter(pointer => near(pointer.time, ref.start - 20, ref.end - 5)
    && Math.abs(pointer.destination - ref.end) <= (pointer.kind === 'presses' ? 20 : 6));
  const adTalk = record.danmaku.filter(comment => near(comment.time, ref.start - 5, Math.min(ref.end, ref.start + 45)) && AD_TALK.test(comment.textContent));
  const parsedReactions = signals.adReactions.filter(reaction => near(reaction.time, ref.start - 5, Math.min(ref.end, ref.start + 45)));
  const returns = record.danmaku.filter(comment => near(comment.time, ref.end - 3, ref.end + 12) && RETURN_TALK.test(comment.textContent));
  const parsedArrivals = signals.arrivals.filter(arrival => near(arrival.time, ref.end - 3, ref.end + 12));
  return { length, comments: record.danmaku.filter(comment => near(comment.time, ref.start, ref.end)).length,
    looseAbsolute: uniqueBy(absolute), looseRelative: uniqueBy(relative),
    parsedPointers: parsed.map(pointer => ({ time: pointer.time, text: pointer.text, kind: pointer.kind, cue: pointer.cue, destination: pointer.destination })),
    adTalk: adTalk.map(comment => ({ time: comment.time, text: comment.textContent })).slice(0, 30), parsedReactions: parsedReactions.length,
    returns: returns.map(comment => ({ time: comment.time, text: comment.textContent })).slice(0, 20), parsedArrivals: parsedArrivals.length };
}

function run(sourceDir, report, seeds, directory) {
  const signalsModule = require(path.resolve(sourceDir, 'ad-signals.js'));
  const seedOf = new Map(seeds.map(seed => [`${seed.bvid}:${seed.cid}`, seed]));
  const rows = [];
  for (const row of report.rows) {
    const record = JSON.parse(fs.readFileSync(path.join(directory, `${row.bvid}-${row.cid}.json`), 'utf8'));
    const signals = signalsModule.collectSignals(record.danmaku);
    rows.push({ bvid: row.bvid, cid: row.cid, stratum: row.stratum, duration: row.duration, title: row.title, danmaku: row.danmaku,
      danmakuTotal: row.danmakuTotal, markings: row.markings,
      references: row.references.map(ref => ({ ...ref, evidence: evidenceFor(ref, record, signals) })) });
  }
  return rows;
}

function classify(ref) {
  const e = ref.evidence;
  if (e.parsedPointers.length) return 'pointer-read';
  if (e.looseAbsolute.length || e.looseRelative.length) return 'time-not-read';
  if (e.parsedReactions) return 'reaction-only';
  if (e.adTalk.length) return 'ad-talk-not-read';
  return e.comments ? 'no-evidence' : 'no-comments';
}

function tabulate(rows) {
  const table = {};
  for (const row of rows) for (const ref of row.references) {
    const key = `${row.stratum}/${ref.outcome}`, kind = classify(ref);
    table[key] = table[key] || {};
    table[key][kind] = (table[key][kind] || 0) + 1;
  }
  return table;
}

if (require.main === module) {
  const [sourceDir, reportFile, seedFile, directory, output] = process.argv.slice(2);
  if (!output) { console.error('Usage: node evidence.cjs <scr directory> <replay report.json> <seeds.json> <videos directory> <output.json>'); process.exit(1); }
  const rows = run(sourceDir, JSON.parse(fs.readFileSync(reportFile, 'utf8')), JSON.parse(fs.readFileSync(seedFile, 'utf8')).videos, directory);
  fs.writeFileSync(output, JSON.stringify({ kind: 'bsb-archive-evidence', table: tabulate(rows), rows }) + '\n');
  console.log(JSON.stringify(tabulate(rows), null, 2));
}
module.exports = { looseTimes, looseRelative, evidenceFor, classify, tabulate, run };
