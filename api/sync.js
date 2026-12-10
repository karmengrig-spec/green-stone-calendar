// POST /api/sync (admin)  or  GET /api/sync (Vercel Cron, daily)
// Pulls every configured iCal feed and mirrors it into the "bookings" collection:
//  - new reservations are added (source = booking / site),
//  - changed dates are updated (prices, names, notes typed in the app are kept),
//  - future reservations that vanished from the feed (cancellations) are removed.
import crypto from 'node:crypto';
import { fbAdmin, requireAdmin, fail, parseICS, allowedFeed } from './_lib.js';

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

    let added = 0, updated = 0, removed = 0; const errors = [];
    for (const [room, f] of Object.entries(feeds)) {
      for (const feed of ['booking', 'site']) {
        const url = f && f[feed]; if (!url) continue;
        if (!allowedFeed(url)) { errors.push(`${room}/${feed}: недопустимая ссылка`); continue; }
        let events;
        try {
          const r = await fetch(url, { headers: { 'User-Agent': 'GreenStoneCalendar/8.0' } });
          if (!r.ok) throw new Error('HTTP ' + r.status);
          events = parseICS(await r.text());
        } catch (e) { errors.push(`${room}/${feed}: ${e.message}`); continue; }   // never delete on a failed fetch

        const seen = new Set(); const batch = db.batch(); let ops = 0;
        for (const ev of events) {
          const id = idFor(feed, room, ev.uid); seen.add(id);
          const prev = existing.get(id);
          if (!prev) {
            batch.set(db.doc('bookings/' + id), {
              room, start: ev.start, end: ev.end, source: feed, feed, externalUid: ev.uid,
              name: feed === 'booking' ? 'Booking.com' : 'greenstone.am', note: ev.summary || '',
              createdBy: 'sync', createdAt: new Date(), updatedAt: new Date()
            }); added++; ops++;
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
    const result = { at: new Date().toISOString(), added, updated, removed, errors };
    await db.doc('settings/lastSync').set(result);
    res.status(200).json(result);
  } catch (e) { fail(res, e); }
}
