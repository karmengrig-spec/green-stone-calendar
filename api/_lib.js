// Shared helpers for the Vercel serverless functions (files starting with "_" are not routes).
import admin from 'firebase-admin';

export function fbAdmin() {
  if (!admin.apps.length) {
    const sa = process.env.FIREBASE_SERVICE_ACCOUNT;
    if (!sa) { const e = new Error('FIREBASE_SERVICE_ACCOUNT is not set in Vercel'); e.status = 503; throw e; }
    admin.initializeApp({ credential: admin.credential.cert(JSON.parse(sa)) });
  }
  return admin;
}

// Caller must be a signed-in user listed in the "admins" collection (same rule as the app),
// or Vercel Cron (Authorization: Bearer CRON_SECRET).
export async function requireAdmin(req, { allowCron = false } = {}) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (allowCron && process.env.CRON_SECRET && token === process.env.CRON_SECRET) return { cron: true };
  if (!token) { const e = new Error('Not signed in'); e.status = 401; throw e; }
  const a = fbAdmin();
  const dec = await a.auth().verifyIdToken(token);
  const snap = await a.firestore().doc('admins/' + dec.uid).get();
  if (!snap.exists) { const e = new Error('Admins only'); e.status = 403; throw e; }
  return dec;
}

export function fail(res, e) {
  console.error(e);
  res.status(e.status || 500).json({ error: e.message || String(e) });
}

// ---- iCal ----
// App rule: booking.end = last occupied night (inclusive). iCal DTEND = check-out day (exclusive).
const ymd = s => s.replace(/-/g, '');
const iso = s => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
export function shiftISO(isoDate, days) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return t.toISOString().slice(0, 10);
}

export function parseICS(text) {
  const lines = text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);   // unfold
  const events = []; let ev = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') { ev = {}; continue; }
    if (line === 'END:VEVENT') { if (ev && ev.start) events.push(ev); ev = null; continue; }
    if (!ev) continue;
    const i = line.indexOf(':'); if (i < 0) continue;
    const key = line.slice(0, i).split(';')[0].toUpperCase(), val = line.slice(i + 1).trim();
    if (key === 'DTSTART') ev.start = iso(val.slice(0, 8));
    else if (key === 'DTEND') ev.endExcl = iso(val.slice(0, 8));
    else if (key === 'UID') ev.uid = val;
    else if (key === 'SUMMARY') ev.summary = val.replace(/\\,/g, ',').replace(/\\n/gi, ' ');
  }
  return events.map(e => {
    const end = e.endExcl && e.endExcl > e.start ? shiftISO(e.endExcl, -1) : e.start;
    return { uid: e.uid || `${e.start}_${end}`, start: e.start, end, summary: e.summary || '' };
  });
}

export function buildICS(name, bookings) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  const out = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Green Stone//Guesthouse Calendar 8.0//EN', 'CALSCALE:GREGORIAN', `X-WR-CALNAME:${name}`];
  for (const b of bookings) {
    out.push('BEGIN:VEVENT', `UID:${b.id}@greenstone`, `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${ymd(b.start)}`, `DTEND;VALUE=DATE:${ymd(shiftISO(b.end, 1))}`,
      'SUMMARY:Booked', 'END:VEVENT');                    // no guest names leave the app
  }
  out.push('END:VCALENDAR');
  return out.join('\r\n') + '\r\n';
}

// Only calendar hosts we expect; stops the sync from being used to fetch arbitrary URLs.
export function allowedFeed(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && /(^|\.)(booking\.com|greenstone\.am)$/i.test(u.hostname);
  } catch { return false; }
}
