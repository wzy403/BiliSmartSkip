const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

// Sponsor passages read out of the transcript by the line table: how line
// scores become passages, when a passage is offered or taken, and how it
// meets a jump the viewers named. A small hand-made table stands in for the
// shipped one, so these rules are tested apart from whatever was fitted.
const signals = require(path.join(require('./source-directory.cjs'), 'ad-signals.js'));
const plain = value => JSON.parse(JSON.stringify(value));

// Rule as the detector decodes it from a table (table units).
const RULE = { shift: -1, clip: 6, switchCost: 12, minScore: 20, plainScore: 30, tailFloor: 0, ownLevel: -2, within: 1, trustScore: 40 };
const scored = (logits, { from = 100, length = 2, gaps = {} } = {}) => {
  let time = from;
  return logits.map((logit, index) => {
    time += gaps[index] || 0;
    const row = { from: time, to: time + length, logit };
    time += length;
    return row;
  });
};
const spans = (lines, rule = RULE, support) => signals.passages(lines, rule, support).map(({ first, last }) => [first, last]);
// Twenty lines of the video itself on either side: line 20 is the first one given.
const STORY = Array(20).fill(-3);
const within = (logits, options) => scored([...STORY, ...logits, ...STORY], options);

test('a run of pitch-like lines is one passage; one odd line opens nothing and closes nothing', () => {
  assert.deepEqual(spans(within(Array(6).fill(3))), [[20, 25]]);
  assert.deepEqual(spans(within([6])), [], 'a single line, however loud, is clipped');
  assert.deepEqual(spans(within([3, 3, 3, -3, 3, 3, 3])), [[20, 26]], 'one aside inside a read stays inside');
  assert.deepEqual(spans(scored([])), []);
  assert.deepEqual(spans(within(Array(6).fill(3)), null), [], 'no rule, no reading');
});

test('a passage reports the evidence it gathered, which is what its thresholds are measured against', () => {
  const [passage] = signals.passages(within([3, 3, 3, 3]), RULE);
  assert.deepEqual([passage.first, passage.last], [20, 23]);
  assert.ok(Math.abs(passage.score - 4 * (3 - RULE.shift)) < 1e-9);
});

test('the passages chosen are worth as much as any choice could be', () => {
  // Exhaustive search on small random transcripts: evidence inside, minus the
  // cost of each passage, with no passage spanning a silence.
  const rule = { ...RULE, tailFloor: -Infinity, ownLevel: Infinity }, silence = signals.LIMITS.silenceSeconds;
  let seed = 20261210;
  const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  for (let trial = 0; trial < 400; trial++) {
    const count = 1 + Math.floor(random() * 9), lines = [];
    let time = 10;
    for (let index = 0; index < count; index++) {
      time += random() < 0.15 ? silence + 1 + random() * 10 : random() * 3;
      lines.push({ from: time, to: time + 2, logit: (random() - 0.45) * 14 });
      time += 2;
    }
    const evidence = lines.map(row => Math.max(-rule.clip, Math.min(rule.clip, row.logit)) - rule.shift);
    const opens = (mask, index) => index === 0 || !(mask >> (index - 1) & 1) || lines[index].from - lines[index - 1].to > silence;
    let best = 0;
    for (let mask = 0; mask < 1 << count; mask++) {
      let total = 0;
      for (let index = 0; index < count; index++) if (mask >> index & 1) total += evidence[index] - (opens(mask, index) ? rule.switchCost : 0);
      best = Math.max(best, total);
    }
    const found = signals.passages(lines, rule);
    const worth = found.reduce((total, passage) => total + passage.score - rule.switchCost, 0);
    assert.ok(Math.abs(worth - best) < 1e-9, `trial ${trial}: ${worth} against ${best}`);
    for (const passage of found) {
      const inside = evidence.slice(passage.first, passage.last + 1).reduce((total, value) => total + value, 0);
      assert.ok(Math.abs(inside - passage.score) < 1e-9, 'a passage reports the evidence inside it');
      for (let index = passage.first + 1; index <= passage.last; index++) assert.ok(lines[index].from - lines[index - 1].to <= silence);
    }
  }
});

test('a long silence ends a passage even when the lines on both sides read alike', () => {
  const silence = { gaps: { 24: signals.LIMITS.silenceSeconds + 1 } };
  assert.deepEqual(spans(within(Array(8).fill(3), silence)), [[20, 23], [24, 27]]);
  assert.deepEqual(spans(within(Array(8).fill(3), { gaps: { 24: 5 } })), [[20, 27]]);
});

test('lines the table does not take for a pitch are not carried along at the end, unless they make the offer', () => {
  // Above the level that pays for staying inside, below the floor for ending a read.
  assert.deepEqual(spans(within([3, 3, 3, 3, -0.5, -0.5])), [[20, 23]]);
  assert.deepEqual(spans(within([3, 3, 3, 3, -0.5, -0.5]), { ...RULE, tailFloor: -Infinity }), [[20, 25]]);
  const lines = within([3, 3, 3, 3, -0.5, -0.5]);
  lines[24].decisive = 1;
  assert.deepEqual(spans(lines), [[20, 24]], 'a read ends on its call to action');
});

test('a read has to stand out from its own video: a transcript that is a pitch throughout has no passage', () => {
  // Four minutes of nothing but product talk: the subject of the video, not a read inside it.
  assert.deepEqual(spans(scored(Array(120).fill(3))), []);
  assert.deepEqual(spans(scored(Array(120).fill(3)), { ...RULE, ownLevel: Infinity }), [[0, 119]], 'without the rule the whole video would be one');
  // The same lines inside an ordinary video are a passage.
  assert.deepEqual(spans(within(Array(8).fill(3))), [[20, 27]]);
});

test('a short clip has no typical line to stand out from: a read that is most of its speech is still read', () => {
  // Half a minute of speech in all, as when a clip without narration ends on a sponsor read.
  assert.ok(15 * 2 < signals.LIMITS.typicalSpeechSeconds);
  assert.deepEqual(spans(scored(Array(15).fill(3))), [[0, 14]]);
  assert.deepEqual(spans(scored([-3, -3, ...Array(12).fill(3)])), [[2, 13]]);
});

test('evidence from outside the transcript is added line by line', () => {
  const lines = within([0.5, 0.5, 0.5, 0.5, 0.5]);
  assert.deepEqual(spans(lines), [], 'lukewarm lines do not pay for a passage');
  assert.deepEqual(spans(lines, RULE, lines.map((_, index) => (index >= 20 && index <= 24 ? 2 : 0))), [[20, 24]]);
});

// A table in which product talk reads like a pitch and history does not.
const MODEL = { bias: -2, unit: 0.1, pairs: { 40: '按摩热敷力度续航', '-30': '战役历史' }, words: {},
  passage: { shift: -1, clip: 6, switchCost: 12, minScore: 20, plainScore: 30, tailFloor: 0, ownLevel: -2, within: 1, trustScore: 40 } };
const line = (from, content, length = 2) => ({ from, to: from + length, content });
const comment = (time, textContent) => ({ time, textContent });
const story = (from, count) => Array.from({ length: count }, (_, index) => line(from + 2 * index, '说回那场战役的历史'));
const talk = (from, count) => Array.from({ length: count }, (_, index) => line(from + 2 * index, '这款按摩仪力度大还能热敷续航也长'));
const detect = (subtitles, danmaku = [], model = MODEL, duration = 900) => plain(signals.detect({ duration, subtitles, danmaku }, { model }));

test('a passage is offered from its first line to its last, never taken on the transcript alone', () => {
  const [segment, ...rest] = detect([...story(200, 20), ...talk(240, 4), line(248, '按摩仪现在下单还有专属优惠券'), ...story(250, 20)]);
  assert.deepEqual(rest, []);
  assert.deepEqual([segment.start, segment.end], [240, 250]);
  assert.equal(segment.source, 'subtitles');
  assert.equal(segment.reason, 'sponsor-passage');
  assert.equal(segment.requiresConfirmation, true);
  assert.equal(segment.boundaryEvidence.start.kind, 'first-passage-line');
  assert.equal(segment.boundaryEvidence.end.kind, 'last-passage-line');
});

test('a passage in which no link, price or sponsor is ever named needs more evidence', () => {
  // Four lines of product talk: enough with an offer among them, not without.
  assert.deepEqual(detect([...story(200, 20), ...talk(240, 4), ...story(248, 20)]), []);
  assert.equal(detect([...story(200, 20), ...talk(240, 3), line(246, '按摩仪现在下单还有专属优惠券'), ...story(248, 20)]).length, 1);
  // Six lines read like a pitch strongly enough on their own.
  const [segment] = detect([...story(200, 20), ...talk(240, 6), ...story(252, 20)]);
  assert.deepEqual([segment.start, segment.end, segment.decisiveCount + segment.strongCount], [240, 252, 0]);
});

test('a table that carries no passage rule reads no passage', () => {
  const { passage, ...bare } = MODEL;
  assert.deepEqual(detect([...story(200, 20), ...talk(240, 8), ...story(256, 20)], [], bare), []);
  assert.deepEqual(detect([...story(200, 20), ...talk(240, 8), ...story(256, 20)], [], null), []);
});

const read = from => [...talk(from, 4), line(from + 8, '按摩仪现在下单还有专属优惠券'), line(from + 10, '点击评论区链接领取优惠券'), ...talk(from + 12, 2)];

test('a passage that repeats its offer and that viewers called an ad is skipped unprompted', () => {
  const subtitles = [...story(200, 20), ...read(240), ...story(256, 20)];
  const [alone] = detect(subtitles);
  assert.equal(alone.requiresConfirmation, true, 'the transcript alone is offered');
  assert.ok(alone.decisiveCount >= 2 && alone.passageScore >= MODEL.passage.trustScore);
  const [trusted] = detect(subtitles, [comment(243, '恰饭了')]);
  assert.deepEqual([trusted.start, trusted.end, trusted.requiresConfirmation, trusted.confidence], [240, 256, false, 'high']);
  // A reaction far from where the passage begins is about something else.
  assert.equal(detect(subtitles, [comment(300, '恰饭了')])[0].requiresConfirmation, true);
  // One offer is not a repeated one.
  const once = [...story(200, 20), ...talk(240, 6), line(252, '按摩仪现在下单还有专属优惠券'), ...talk(254, 2), ...story(258, 20)];
  assert.equal(detect(once, [comment(243, '恰饭了')])[0].requiresConfirmation, true);
  // Nothing in the opening seconds is taken unprompted.
  const opening = detect([...read(4), ...story(20, 40)], [comment(6, '恰饭了')]);
  assert.equal(opening[0].requiresConfirmation, true);
});

test('a jump the viewers named is placed by the passage it agrees with', () => {
  const subtitles = [...story(200, 20), ...read(240), ...story(256, 20)];
  // The comment comes ten seconds into the read and names a second past its end.
  const [segment, ...rest] = detect(subtitles, [comment(250, '空降 4:20')]);
  assert.deepEqual(rest, [], 'one marking, not a jump and a passage');
  assert.equal(segment.source, 'danmaku-time');
  assert.deepEqual([segment.start, segment.end], [240, 256]);
  assert.equal(segment.boundaryEvidence.start.kind, 'first-passage-line');
  assert.equal(segment.boundaryEvidence.end.kind, 'last-passage-line');
  assert.equal(segment.boundaryEvidence.end.destination, 260, 'what the viewer typed is kept on record');
});

test('a passage that begins a little after the comment puts the start on the line midway between them', () => {
  // Four lines of lead-in that the table takes for the video itself, the comment on the first of them.
  const leadIn = [line(232, '说到那段历史里士兵的肩膀'), line(234, '打完战役个个疼得不行'), line(236, '要是那段历史里有这样东西'), line(238, '战役也许是另一个结果')];
  const subtitles = [...story(190, 21), ...leadIn, ...read(240), ...story(256, 20)];
  const [segment] = detect(subtitles, [comment(233, '空降 4:16')]);
  assert.equal(segment.source, 'danmaku-time');
  assert.equal(segment.start, 236, 'between the line being spoken at the comment (232) and the first line of the passage (240)');
  assert.equal(segment.boundaryEvidence.start.kind, 'between-comment-and-passage');
  assert.equal(segment.end, 256);
  // One line of lead-in: nothing lies nearer the middle than the comment's own line.
  const short = [...story(198, 20), line(238, '要是那段历史里有这样东西'), ...read(240), ...story(256, 20)];
  assert.equal(detect(short, [comment(239, '空降 4:16')])[0].start, 238);
});

test('a passage that only begins long after the first comment missed the lead-in: the comment keeps the start', () => {
  // Twenty seconds of soft lead-in the table does not recognise, then the read.
  const leadIn = Array.from({ length: 10 }, (_, index) => line(220 + 2 * index, '说起来最近我的肩膀一直不太舒服'));
  const subtitles = [...story(180, 20), ...leadIn, ...read(240), ...story(256, 20)];
  const [segment] = detect(subtitles, [comment(221, '空降 4:16')]);
  assert.equal(segment.source, 'danmaku-time');
  assert.equal(segment.start, 220, 'the line being spoken when the viewer commented');
  assert.equal(segment.end, 256);
});

test('a destination one viewer named yields to the passage; one that several named stands', () => {
  const subtitles = [...story(200, 20), ...read(240), ...story(256, 20)];
  const [single] = detect(subtitles, [comment(242, '空降 4:28')]);
  assert.equal(single.end, 256);
  const [several] = detect(subtitles, [comment(242, '空降 4:28'), comment(244, '空降4:28')]);
  assert.equal(several.end, 268);
  assert.equal(several.boundaryEvidence.end.kind, 'danmaku-destination');
  assert.equal(several.start, 240, 'the start is still the passage\'s');
});

test('a jump with no passage under it is left as the viewers gave it', () => {
  const [segment] = detect([], [comment(240, '空降 4:40'), comment(242, '空降4:40')]);
  assert.deepEqual([segment.start, segment.end], [240, 280]);
  assert.equal(segment.boundaryEvidence.end.kind, 'danmaku-destination');
  assert.equal(segment.boundaryEvidence.start.kind, 'time-instruction');
});
