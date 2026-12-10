// GET  /api/settings  -> { feeds, exportToken, lastSync }   (admins only)
// POST /api/settings  { feeds: { Double: { booking: url, site: url }, ... } }
import { fbAdmin, requireAdmin, fail, allowedFeed } from './_lib.js';

export default async function handler(req, res) {
  try {
    await requireAdmin(req);
    const ref = fbAdmin().firestore().doc('settings/sync');
    if (req.method === 'POST') {
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      const feeds = {};
      for (const [room, f] of Object.entries(body.feeds || {})) {
        for (const k of ['booking', 'site']) {
          if (!f || !f[k]) continue;
          if (!allowedFeed(f[k])) { const e = new Error(`${room}: ссылка должна начинаться с https:// и вести на booking.com или greenstone.am`); e.status = 400; throw e; }
          (feeds[room] ||= {})[k] = f[k];
        }
      }
      await ref.set({ feeds }, { merge: false });
      return res.status(200).json({ ok: true });
    }
    const snap = await ref.get(); const d = snap.exists ? snap.data() : {};
    const lastSnap = await fbAdmin().firestore().doc('settings/lastSync').get();
    res.status(200).json({ feeds: d.feeds || {}, exportToken: process.env.ICAL_TOKEN || '', lastSync: lastSnap.exists ? lastSnap.data() : null });
  } catch (e) { fail(res, e); }
}
