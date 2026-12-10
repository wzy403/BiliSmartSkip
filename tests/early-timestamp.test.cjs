const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('./harness.cjs');
const { timestamp } = require('./fixtures.cjs');

test('real early advertisement: explicit ad + skip instruction survives the opening guard', async () => {
  // BV1iH4y1w7i2 public XML; video points 46.35 and 81.35 show product promotion,
  // subtitles return to lake physics at 91.1. This is not a complete gold annotation.
  const h = createHarness({
    videoInfo: { duration: 291 },
    danmaku: [timestamp('恭喜接广！跳伞01:32', 34.751)]
  });
  const segment = await h.detectAndAttach();
  assert.equal(segment.start, 34.751);
  assert.equal(segment.end, 92);
  assert.equal(segment.earlyAdEvidence, true);
  h.tick(34.75);
  assert.deepEqual(h.video.seeks, []);
  h.tick(segment.start);
  assert.deepEqual(h.video.seeks, [92.05]);
});

test('opening guard still applies to general jumps, bare times and negated ads', async () => {
  for (const text of ['空降1:32', '1:32', '不是广告，跳伞1:32', '不要跳过广告1:32', '非恰饭，空降1:32', '非赞助，空降1:32', '广告里讲的游戏，空降01:32看操作']) {
    const h = createHarness({ danmaku: [timestamp(text, 24.751)] });
    assert.equal(await h.detectAndAttach(), null, text);
    h.tick(30);
    assert.deepEqual(h.video.seeks, [], text);
  }
});

test('from thirty seconds on a jump with no sign of an ad is offered, never taken', async () => {
  // Jumps that start 30–60 s in end on an ad as often as later ones: 21 of 23 on
  // the reviewed benchmark and 33 of 37 on the BilibiliSponsorBlock archive
  // sample, against 14 of 62 for the first thirty seconds. In uploads of series
  // the same jumps skip the opening song, so the viewer decides.
  for (const danmaku of [[timestamp('空降1:32', 34.751)], [timestamp('1:32', 34.751)],
    [timestamp('空降1:32', 34.751), timestamp('跳伞01:32', 36), timestamp('感谢1分32秒侠', 93)]]) {
    const h = createHarness({ danmaku });
    const segment = await h.detectAndAttach();
    assert.deepEqual([segment.start, segment.end, segment.requiresConfirmation], [34.751, 92, true], danmaku[0].textContent);
    h.tick(40);
    assert.deepEqual(h.video.seeks, []);
  }
  // The same comments a minute in are trusted as before.
  const later = await createHarness({ danmaku: [timestamp('空降2:32', 64.751), timestamp('跳伞02:32', 66)] }).detectAndAttach();
  assert.equal(later.requiresConfirmation, false);
  // A denial is still no instruction, wherever it is posted.
  for (const text of ['不是广告，跳伞1:32', '不要跳过广告1:32']) {
    assert.equal(await createHarness({ danmaku: [timestamp(text, 34.751)] }).detectAndAttach(), null, text);
  }
});

test('explicit early ad still rejects malformed, oversized and end-of-video intervals', async () => {
  for (const [time, text] of [[-2, '跳过广告1:32'], [20, '跳过广告9:00'], [20, '跳过广告0:29'], [20, '跳过广告9:50']]) {
    const h = createHarness({ danmaku: [timestamp(text, time)] });
    assert.equal(await h.detectAndAttach(), null, text);
  }
});

test('an explicit early timestamp keeps the exact ten-second minimum', async () => {
  const h = createHarness({ danmaku: [timestamp('跳过广告0:30', 20)] });
  const segment = await h.detectAndAttach();
  assert.equal(segment.start, 20);
  assert.equal(segment.end, 30);
  assert.equal(await createHarness({ danmaku: [timestamp('跳过广告0:29', 20)] }).detectAndAttach(), null);
});

test('the first thirty seconds are offered, never skipped unprompted', async () => {
  // Jumps this early mostly skip intros. Even with a sign of an ad, the reviewed
  // videos had more intros than ads here (5 of 13), so the viewer decides.
  const h = createHarness({ danmaku: [timestamp('跳过广告0:45', 8), timestamp('空降00:45', 9), timestamp('恭喜接广', 12)] });
  const segment = await h.detectAndAttach();
  assert.deepEqual([segment.start, segment.end, segment.requiresConfirmation], [8, 45, true]);
  h.tick(10);
  assert.deepEqual(h.video.seeks, []);
  h.button.click();
  assert.deepEqual(h.video.seeks, [45.05]);
  // A long jump from the opening is navigation, not a pre-roll ad.
  assert.equal(await createHarness({ danmaku: [timestamp('跳过广告5:19', 1), timestamp('恭喜接广', 3)] }).detectAndAttach(), null);
});
