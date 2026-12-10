'use strict';
// Reader for a BilibiliSponsorBlock database export (sponsorTimes.csv) and the
// rules that turn its community rows into reference segments. Nothing here is
// given to the detector: the rows are labels for scoring and analysis only.
const fs = require('node:fs');
const { createHash } = require('node:crypto');

const COLUMNS = ['videoID', 'startTime', 'endTime', 'votes', 'locked', 'incorrectVotes', 'UUID', 'userID',
  'timeSubmitted', 'views', 'category', 'actionType', 'service', 'videoDuration', 'hidden', 'reputation',
  'shadowHidden', 'hashedVideoID', 'userAgent', 'description', 'ytbID', 'ytbSegmentUUID', 'portUUID', 'cid'];

// RFC 4180: quoted fields may hold commas, doubled quotes and line breaks.
function parseLine(line) {
  const fields = [];
  let value = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quoted) {
      if (char !== '"') value += char;
      else if (line[i + 1] === '"') { value += '"'; i++; }
      else quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === ',') { fields.push(value); value = ''; }
    else value += char;
  }
  fields.push(value);
  return fields;
}

function* csvRows(filename) {
  const descriptor = fs.openSync(filename, 'r');
  try {
    const buffer = Buffer.alloc(1 << 22), decoder = new (require('node:string_decoder').StringDecoder)('utf8');
    let rest = '', header = null, read;
    const emit = function* (text, final) {
      const lines = (rest + text).split('\n');
      rest = final ? '' : lines.pop();
      let pending = '';
      for (const raw of lines) {
        const line = pending ? `${pending}\n${raw}` : raw;
        // An odd number of quotes means the record continues on the next line.
        if ((line.match(/"/g) || []).length % 2) { pending = line; continue; }
        pending = '';
        if (!line.trim()) continue;
        const fields = parseLine(line.replace(/\r$/, ''));
        if (!header) {
          header = fields;
          if (COLUMNS.some(column => !header.includes(column))) throw new Error('Unexpected sponsorTimes.csv header');
          continue;
        }
        if (fields.length !== header.length) throw new Error(`Malformed CSV record: ${line.slice(0, 120)}`);
        yield Object.fromEntries(header.map((name, index) => [name, fields[index]]));
      }
      if (pending) { if (final) throw new Error('Unterminated quoted CSV field'); rest = `${pending}\n${rest}`; }
    };
    while ((read = fs.readSync(descriptor, buffer, 0, buffer.length, null)) > 0) yield* emit(decoder.write(buffer.subarray(0, read)), false);
    yield* emit(decoder.end(), true);
  } finally {
    fs.closeSync(descriptor);
  }
}

function normalize(raw) {
  const number = value => (value === '' ? NaN : Number(value));
  return { bvid: raw.videoID, cid: raw.cid, start: number(raw.startTime), end: number(raw.endTime),
    votes: number(raw.votes), locked: raw.locked === '1', hidden: number(raw.hidden), shadowHidden: raw.shadowHidden === '1',
    views: number(raw.views), category: raw.category, actionType: raw.actionType, videoDuration: number(raw.videoDuration),
    user: raw.userID.slice(0, 16), uuid: raw.UUID.slice(0, 16), submitted: number(raw.timeSubmitted),
    client: raw.userAgent.split('/')[0].slice(0, 40), ported: !!raw.portUUID };
}

// A row the community has not rejected.
const live = row => row.hidden === 0 && !row.shadowHidden && row.votes >= 0 && /^[1-9]\d*$/.test(row.cid)
  && Number.isFinite(row.start) && Number.isFinite(row.end);
const timed = row => row.actionType === 'skip' && row.end > row.start;
const TIERS = ['single', 'viewed10', 'viewed50', 'agreed', 'confirmed'];
// How far a row can be trusted: an upvote or a moderator lock; a second user who
// independently marked the same seconds; many showings without a downvote.
function tierOf(row, peers) {
  if (row.votes >= 1 || row.locked) return 'confirmed';
  if (peers.some(other => other !== row && other.user !== row.user
    && Math.abs(other.start - row.start) <= 3 && Math.abs(other.end - row.end) <= 3)) return 'agreed';
  return row.views >= 50 ? 'viewed50' : row.views >= 10 ? 'viewed10' : 'single';
}
const better = (a, b) => TIERS.indexOf(b.tier) - TIERS.indexOf(a.tier) || b.votes - a.votes || b.views - a.views
  || a.submitted - b.submitted;

// Reference segments for one video part. Submissions that mostly cover each
// other describe one ad: the best-attested row gives its boundaries, and the
// spread of the others says how much those boundaries are in dispute.
function references(rows) {
  const sponsors = rows.filter(row => row.category === 'sponsor' && timed(row) && live(row));
  const ranked = sponsors.map(row => ({ ...row, tier: tierOf(row, sponsors) })).sort((a, b) => a.start - b.start || a.end - b.end);
  const clusters = [];
  for (const row of ranked) {
    const home = clusters.find(cluster => {
      const shared = Math.min(cluster.end, row.end) - Math.max(cluster.start, row.start);
      return shared > 0.5 * Math.min(cluster.end - cluster.start, row.end - row.start);
    });
    if (home) { home.rows.push(row); home.start = Math.min(home.start, row.start); home.end = Math.max(home.end, row.end); }
    else clusters.push({ start: row.start, end: row.end, rows: [row] });
  }
  return clusters.map(cluster => {
    const best = cluster.rows.slice().sort(better)[0];
    return { start: best.start, end: best.end, tier: best.tier, votes: best.votes, views: best.views,
      // Copied from YouTube's SponsorBlock for a mirrored upload, votes included.
      ported: best.ported, submissions: cluster.rows.length, users: new Set(cluster.rows.map(row => row.user)).size,
      startSpread: Math.max(...cluster.rows.map(row => row.start)) - Math.min(...cluster.rows.map(row => row.start)),
      endSpread: Math.max(...cluster.rows.map(row => row.end)) - Math.min(...cluster.rows.map(row => row.end)) };
  }).sort((a, b) => a.start - b.start);
}

// Everything else the community said about this part: other categories, and
// sponsor rows that were voted down or hidden. A marking there is neither a
// confirmed ad nor known main content.
function otherZones(rows) {
  return rows.filter(row => timed(row) && Number.isFinite(row.start) && Number.isFinite(row.end)
    && !(row.category === 'sponsor' && live(row)))
    .map(row => ({ start: row.start, end: row.end, category: row.category,
      state: live(row) ? 'live' : row.votes < 0 ? 'downvoted' : 'hidden' }));
}

function loadArchive(filename) {
  const parts = new Map();
  for (const raw of csvRows(filename)) {
    const row = normalize(raw), key = `${row.bvid}:${row.cid}`;
    if (!parts.has(key)) parts.set(key, []);
    parts.get(key).push(row);
  }
  return parts;
}

const fileSha256 = filename => {
  const hash = createHash('sha256'), descriptor = fs.openSync(filename, 'r'), buffer = Buffer.alloc(1 << 22);
  try { let read; while ((read = fs.readSync(descriptor, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, read)); }
  finally { fs.closeSync(descriptor); }
  return hash.digest('hex');
};

module.exports = { COLUMNS, parseLine, csvRows, normalize, live, timed, TIERS, tierOf, references, otherZones, loadArchive, fileSha256 };
