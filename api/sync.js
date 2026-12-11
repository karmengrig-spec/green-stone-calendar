// POST /api/sync (admin)  or  GET /api/sync (Vercel Cron, daily)
// Pulls every configured iCal feed and mirrors it into the "bookings" collection:
//  - new reservations are added (source = booking / site),
//  - changed dates are updated (prices, names, notes typed in the app are kept),
//  - future reservations that vanished from the feed (cancellations) are removed.
import crypto from 'node:crypto';
import { fbAdmin, requireAdmin, fail, parseICS, allowedFeed } from './_lib.js';

// Days a booking occupies (end = last night, inclusive)
function days(b) { const out = []; let d = new Date(b.start + 'T00:00:00Z'); const e = new Date(b.end + 'T00:00:00Z');
  while (d <= e) { out.push(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() + 1); } return out; }
// Booking.com's iCal mixes real reservations with "closed" dates (whole-hotel closures, seasonal closures),
// all titled "CLOSED - Not available". Closures are not stays, so they are dropped:
//  - a day closed in CLOSURE_ROOMS or more rooms at once is treated as a hotel-wide closure;
//  - what is left of an event is split around those days; pieces longer than MAX_NIGHTS are seasonal closures.
const CLOSURE_ROOMS = 4, MAX_NIGHTS = 14;
function stripClosures(byRoom) {
  const count = new Map();
  for (const evs of Object.values(byRoom)) {
    const roomDays = new Set(); evs.forEach(ev => days(ev).forEach(d => roomDays.add(d)));
    roomDays.forEach(d => count.set(d, (count.get(d) || 0) + 1));
  }
  const out = {};
  for (const [room, evs] of Object.entries(byRoom)) {
    out[room] = [];
    for (const ev of evs) {
      let seg = [];
      const flush = () => { if (seg.length && seg.length <= MAX_NIGHTS) out[room].push({ uid: ev.uid + '#' + seg[0], start: seg[0], end: seg[seg.length - 1], summary: ev.summary }); seg = []; };
      for (const d of days(ev)) { if ((count.get(d) || 0) >= CLOSURE_ROOMS) flush(); else seg.push(d); }
      flush();
    }
  }
  return out;
}
const idFor = (feed, room, uid) => 'ext_' + crypto.createHash('sha1').update(`${feed}|${room}|${uid}`).digest('hex').slice(0, 24);

export default async function handler(req, res) {
  try {
    await requireAdmin(req, { allowCron: true });
    const db = fbAdmin().firestore();
    const cfg = (await db.doc('settings/sync').get()).data() || {};
    const feeds = cfg.feeds || {};
    const today = new Date().toISOString().slice(0, 10);
    const existing = new Map();
    (await db.collection('bookings').get()).forEach(d => existing.set(d.id, d.data()));

    let added = 0, updated = 0, removed = 0, skipped = 0; const errors = [];
    const fetched = { booking: {}, site: {} };
    for (const [room, f] of Object.entries(feeds)) {
      for (const feed of ['booking', 'site']) {
        const url = f && f[feed]; if (!url) continue;
        if (!allowedFeed(url)) { errors.push(`${room}/${feed}: недопустимая ссылка`); continue; }
        try {
          const r = await fetch(url, { headers: { 'User-Agent': 'GreenStoneCalendar/8.0' } });
          if (!r.ok) throw new Error('HTTP ' + r.status);
          fetched[feed][room] = parseICS(await r.text());
        } catch (e) { errors.push(`${room}/${feed}: ${e.message}`); }   // a failed feed is skipped: nothing is deleted for it
      }
    }
    // Closure filter switched off at the owner's request: every Booking.com event (bookings and closed dates) is imported.
    for (const feed of ['booking', 'site']) {
      for (const [room, events] of Object.entries(fetched[feed])) {

        const seen = new Set(); const batch = db.batch(); let ops = 0;
        // Days in this room already taken by bookings that did NOT come from this feed
        // (typed in the app, or imported from the other channel). An event fully inside them is the same stay
        // echoed back (our own export, or Booking.com <-> site), so it is not added twice.
        const taken = new Set();
        for (const [, b] of existing) if (b.room === room && b.feed !== feed) days(b).forEach(d => taken.add(d));
        for (const ev of events) {
          const id = idFor(feed, room, ev.uid);
          const prev = existing.get(id);
          if (!prev && days(ev).every(d => taken.has(d))) { skipped++; continue; }
          seen.add(id);
          if (!prev) {
            batch.set(db.doc('bookings/' + id), {
              room, start: ev.start, end: ev.end, source: feed, feed, externalUid: ev.uid,
              name: feed === 'booking' ? 'Booking.com' : 'greenstone.am', note: ev.summary || '',
              createdBy: 'sync', createdAt: new Date(), updatedAt: new Date()
            }); added++; ops++;
            existing.set(id, { room, start: ev.start, end: ev.end, feed });
          } else if (prev.start !== ev.start || prev.end !== ev.end) {
            batch.update(db.doc('bookings/' + id), { start: ev.start, end: ev.end, updatedAt: new Date() }); updated++; ops++;
          }
        }
        for (const [id, b] of existing) {
          if (b.feed === feed && b.room === room && !seen.has(id) && b.end >= today) { batch.delete(db.doc('bookings/' + id)); removed++; ops++; }
        }
        if (ops) await batch.commit();
      }
    }
    const result = { at: new Date().toISOString(), added, updated, removed, skipped, errors };
    await db.doc('settings/lastSync').set(result);
    res.status(200).json(result);
  } catch (e) { fail(res, e); }
}
