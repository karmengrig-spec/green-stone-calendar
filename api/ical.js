// GET /api/ical?room=Double&for=booking&token=ICAL_TOKEN  -> iCal feed of busy dates for one room (dates only, no guest names).
// Paste this URL into Booking.com (Calendar → Sync) or into the website so dates booked here close there.
import { fbAdmin, buildICS, shiftISO } from './_lib.js';

export default async function handler(req, res) {
  try {
    const { room, token } = req.query; const target = req.query.for || '';
    // Links made by v7.x had no token and must keep working; a wrong token is refused.
    if (token && token !== process.env.ICAL_TOKEN) return res.status(403).send('Forbidden');
    if (!room) return res.status(400).send('room is required');
    const since = shiftISO(new Date().toISOString().slice(0, 10), -30);
    const snap = await fbAdmin().firestore().collection('bookings').where('room', '==', room).get();
    const list = [];
    snap.forEach(d => {
      const b = { id: d.id, ...d.data() };
      if (!b.start || !b.end || b.end < since) return;
      if (target && b.feed === target) return;   // don't echo Booking.com's own bookings back to Booking.com
      list.push(b);
    });
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).send(buildICS(`Green Stone — ${room}`, list));
  } catch (e) {
    console.error(e); res.status(e.status || 500).send(e.message || 'Error');
  }
}
