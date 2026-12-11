// Guesthouse Calendar v8.0 — prices (room / dinner), monthly & yearly analytics, iCal sync, full backup.
// Same Firestore "bookings" collection as v7.5, so every existing booking shows up unchanged.

const ROOMS = ['Double','Twin','Deluxe','Standard','Family','Cottage','Sauna'];
const NOT_A_ROOM = new Set(['Sauna']);           // shown & counted in revenue, left out of total occupancy %
const SOURCES = { direct:'Напрямую', booking:'Booking.com', site:'greenstone.am', other:'Другое' };
const MONTHS = ['Янв','Фев','Мар','Апр','Май','Июн','Июл','Авг','Сен','Окт','Ноя','Дек'];

// ---------- dates (end = last occupied night, inclusive — same rule as v7.5) ----------
const pad = n => String(n).padStart(2,'0');
const isoLocal = d => `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
function parseISO(s){ const [y,m,dd]=s.split('-').map(Number); return new Date(y,m-1,dd); }
function addDays(d,n){ const x=new Date(d); x.setDate(x.getDate()+n); return x; }
const dayDiff = (a,b) => Math.round((parseISO(b)-parseISO(a))/864e5);
const nightsOf = b => Math.max(1, dayDiff(b.start,b.end)+1);
function overlapNights(b,s,e){ const a=b.start>s?b.start:s, z=b.end<e?b.end:e; return a>z?0:dayDiff(a,z)+1; }
function monthRange(y,m){ return [isoLocal(new Date(y,m,1)), isoLocal(new Date(y,m+1,0))]; }
const money = n => Math.round(n||0).toLocaleString('ru-RU') + ' ֏';
const pct = x => (x*100).toFixed(x>0 && x<0.1 ? 1 : 0) + '%';
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num = v => { const n=Number(v); return Number.isFinite(n) && n>0 ? n : 0; };

// ---------- state ----------
// The month last looked at is remembered on this device, so the calendar reopens there.
const VIEW_KEY = 'gs-calendar-view';
function savedView(){ try { const v = localStorage.getItem(VIEW_KEY); return /^\d{4}-\d{2}-\d{2}$/.test(v||'') ? v : null; } catch { return null; } }
function rememberView(v){ try { localStorage.setItem(VIEW_KEY, v); } catch {} }
let state = { view: savedView() || isoLocal(new Date()), all: [], tab: 'calendar', period: 'month' };
let isAdmin = false, unsub = null, fb = null;

const $ = id => document.getElementById(id);
function toast(msg, ms=3200){ const t=$('toast'); t.textContent=msg; t.classList.add('show'); clearTimeout(toast._t); toast._t=setTimeout(()=>t.classList.remove('show'), ms); }
function banner(html){ const b=$('banner'); b.innerHTML=html; b.hidden=!html; }

// ---------- backend: Firebase, or a clearly labelled demo when Firebase can't load (preview pages) ----------
try { fb = await import('./firebase.js'); } catch (e) { console.warn('Firebase unavailable', e); }
const REAL_HOST = /vercel\.app$|greenstone|^localhost$|^127\./.test(location.hostname);
const DEMO = !fb && !REAL_HOST;

if (DEMO) {
  isAdmin = true; state.all = demoBookings();
  ['emailInput','passwordInput','signinBtn','signupBtn'].forEach(id => $(id).style.display='none');
  $('roleBadge').textContent = 'Демо';
  banner('<b>Демо-просмотр.</b> Здесь примеры броней, а не ваши данные, и ничего не сохраняется. Настоящие брони появятся, когда эта версия будет опубликована на Vercel (инструкция в архиве).');
} else if (!fb) {
  banner('<b>Нет связи с базой.</b> Проверьте интернет и обновите страницу.');
} else {
  $('signinBtn').onclick = async () => { try { await fb.signIn($('emailInput').value.trim(), $('passwordInput').value.trim()); } catch(e){ toast(e.message||'Не удалось войти'); } };
  $('signupBtn').onclick = async () => { try { await fb.createAccount($('emailInput').value.trim(), $('passwordInput').value.trim()); toast('Аккаунт создан'); } catch(e){ toast(e.message||'Ошибка'); } };
  $('signoutBtn').onclick = () => fb.signOutNow();
  fb.onAuthStateChanged(fb.auth, async u => {
    const show = (id, on) => $(id).style.display = on ? 'inline-block' : 'none';
    show('signoutBtn', !!u); ['signinBtn','signupBtn','emailInput','passwordInput'].forEach(id => show(id, !u));
    $('roleBadge').textContent = 'Только просмотр'; isAdmin = false;
    if (u) {
      startListener();
      try { isAdmin = await fb.userIsAdmin(u.uid); } catch { isAdmin = false; }
      $('roleBadge').textContent = isAdmin ? 'Админ (редактирование)' : 'Только просмотр';
      if (isAdmin) autoSync();
    } else { stopListener(); state.all = []; }
    banner(u ? '' : '<b>Войдите, чтобы увидеть брони.</b> Введите почту и пароль вверху страницы и нажмите «Войти». Пока вы не вошли, все дни показаны свободными.');
    paint();
  });
}

function startListener(){
  stopListener();
  unsub = fb.onSnapshot(fb.bookingsCol, snap => {
    const all=[]; snap.forEach(ds => all.push({ id: ds.id, ...ds.data() }));
    state.all = all.filter(b => b.start && b.end && b.room); paint();
  }, err => { console.error(err); toast('Ошибка обновления: '+(err.message||err)); });
}
function stopListener(){ if (unsub){ try{unsub();}catch{} unsub=null; } }

// ---------- navigation & tabs ----------
function shiftView(dir){
  const d=parseISO(state.view);
  if (state.tab==='stats' && state.period==='year') d.setFullYear(d.getFullYear()+dir); else { d.setDate(1); d.setMonth(d.getMonth()+dir); }
  state.view=isoLocal(d); rememberView(state.view); paint();
}
$('prev').onclick = () => shiftView(-1);
$('next').onclick = () => shiftView(1);
$('todayBtn').onclick = () => { state.view=isoLocal(new Date()); rememberView(state.view); paint(); };
document.querySelectorAll('.tab').forEach(b => b.onclick = () => {
  state.tab=b.dataset.tab;
  document.querySelectorAll('.tab').forEach(x => x.classList.toggle('active', x===b));
  document.querySelectorAll('.tabpane').forEach(p => p.hidden = p.id !== 'tab-'+state.tab);
  paint();
});
document.querySelectorAll('.seg-btn').forEach(b => b.onclick = () => {
  state.period=b.dataset.period;
  document.querySelectorAll('.seg-btn').forEach(x => x.classList.toggle('active', x===b));
  paint();
});

// ---------- exports ----------
const CSV_HEAD = ['room','start_date','last_night','nights','guest_name','guests','source','room_rate_per_night','room_total','dinner_total','grand_total','note','createdBy'];
function csvRow(b){
  const n=nightsOf(b), rt=num(b.roomRate)*n, dn=num(b.dinner);
  return [b.room,b.start,b.end,n,b.name||'',b.guests||'',SOURCES[b.source]||'',num(b.roomRate),rt,dn,rt+dn,b.note||'',b.createdBy||''];
}
function download(filename, text, type){
  try {
    const blob=new Blob([text],{type}); const url=URL.createObjectURL(blob);
    const a=document.createElement('a'); a.href=url; a.download=filename; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(()=>URL.revokeObjectURL(url), 2000);
  } catch { toast('Скачивание недоступно на этой странице'); }
}
function downloadCSV(filename, rows){
  const q = v => `"${String(v).replace(/"/g,'""')}"`;
  download(filename, '﻿'+[CSV_HEAD.join(',')].concat(rows.map(r => csvRow(r).map(q).join(','))).join('\n'), 'text/csv;charset=utf-8');
}
const sorted = list => [...list].sort((a,b)=> a.start.localeCompare(b.start) || ROOMS.indexOf(a.room)-ROOMS.indexOf(b.room));
const exportAll = () => downloadCSV('bookings-all.csv', sorted(state.all));   // v7.5 exported only the open month here
const exportMonth = () => {
  const d=parseISO(state.view), [s,e]=monthRange(d.getFullYear(), d.getMonth());
  downloadCSV(`bookings-${s.slice(0,7)}.csv`, sorted(state.all.filter(b => !(b.end<s || b.start>e))));
};
const exportBackup = () => {
  const clean = state.all.map(({updatedAt,createdAt,...b}) => b);
  download(`guesthouse-backup-${isoLocal(new Date())}.json`, JSON.stringify({ exportedAt:new Date().toISOString(), version:'8.0', bookings:clean }, null, 2), 'application/json');
};

// ---------- calendar ----------
function bookingsOn(room, dISO){ return state.all.filter(b => b.room===room && dISO>=b.start && dISO<=b.end); }
function paint(){
  const d=parseISO(state.view);
  $('monthLabel').textContent = (state.tab==='stats' && state.period==='year') ? String(d.getFullYear())
    : d.toLocaleDateString('ru-RU',{month:'long',year:'numeric'});
  if (state.tab==='calendar') paintCalendar(d);
  if (state.tab==='stats') paintStats(d);
  if (state.tab==='sync') paintSync();
}
function paintCalendar(d){
  const grid=$('roomsGrid'); grid.innerHTML='';
  const first=new Date(d.getFullYear(), d.getMonth(), 1), lead=(first.getDay()+6)%7, today=isoLocal(new Date());
  const [ms,me]=monthRange(d.getFullYear(), d.getMonth());
  for (const room of ROOMS){
    const card=document.createElement('section'); card.className='room-card';
    const nights=state.all.filter(b=>b.room===room).reduce((s,b)=>s+overlapNights(b,ms,me),0);
    const days=Number(me.slice(8));
    card.innerHTML = `<div class="room-title"><span>${esc(room)}</span><small>${Math.min(nights,days)}/${days} · ${pct(Math.min(nights,days)/days)}</small></div>
      <div class="month-head">${['П','В','С','Ч','П','С','В'].map(w=>`<div class="wk">${w}</div>`).join('')}</div>`;
    const g=document.createElement('div'); g.className='month-grid';
    for (let i=0;i<42;i++){
      const day=addDays(first, i-lead), el=document.createElement('div');
      if (day.getMonth()!==d.getMonth()){ el.className='day empty'; g.appendChild(el); continue; }
      const dISO=isoLocal(day), hits=bookingsOn(room,dISO), b=hits[0];
      el.className='day '+(b?'busy':'free');
      if (b && b.source==='booking') el.classList.add('bcom');
      if (b && b.source==='site') el.classList.add('site');
      if (b && b.start===dISO) el.classList.add('in');
      if (dISO===today) el.classList.add('today');
      el.textContent=day.getDate();
      if (b) el.title=[b.name, SOURCES[b.source]].filter(Boolean).join(' · ');
      el.onclick=()=> b ? openSheet('edit', room, b) : openSheet('create', room, {start:dISO,end:dISO,source:'direct'});
      g.appendChild(el);
    }
    card.appendChild(g); grid.appendChild(card);
  }
}

// ---------- analytics ----------
function periodStats(s, e){
  const days=dayDiff(s,e)+1, rows={};
  for (const room of ROOMS) rows[room]={ room, nights:0, bookings:0, roomRev:0, dinnerRev:0, days };
  for (const room of ROOMS){
    // occupied nights: count each calendar day once even if two bookings overlap
    const list=state.all.filter(b=>b.room===room && !(b.end<s || b.start>e));
    const occ=new Set();
    for (const b of list){
      const n=overlapNights(b,s,e); if (!n) continue;
      const from=b.start>s?b.start:s; for (let i=0;i<n;i++) occ.add(isoLocal(addDays(parseISO(from),i)));
      rows[room].bookings++;
      rows[room].roomRev += num(b.roomRate)*n;
      rows[room].dinnerRev += num(b.dinner)*n/nightsOf(b);       // dinner spread over the stay's nights
    }
    rows[room].nights=occ.size;
  }
  const real=ROOMS.filter(r=>!NOT_A_ROOM.has(r));
  const tot={ room:'Все номера', nights:0, bookings:0, roomRev:0, dinnerRev:0, days:days*real.length };
  for (const r of ROOMS){ tot.roomRev+=rows[r].roomRev; tot.dinnerRev+=rows[r].dinnerRev; tot.bookings+=rows[r].bookings; if(!NOT_A_ROOM.has(r)) tot.nights+=rows[r].nights; }
  const src={}; for (const b of state.all) if (!(b.end<s||b.start>e) && !NOT_A_ROOM.has(b.room)){ const k=b.source||'direct'; src[k]=(src[k]||0)+overlapNights(b,s,e); }
  return { rows, tot, src, days };
}
function statTable(st){
  const line = (r, cls='') => { const occ=r.nights/r.days, adr=r.nights?r.roomRev/r.nights:0;
    return `<tr class="${cls}"><td>${esc(r.room)}${NOT_A_ROOM.has(r.room)?' <small>(не в общей загрузке)</small>':''}</td>
      <td class="bar-cell"><div class="meter"><i style="width:${Math.min(100,occ*100)}%"></i></div><span>${pct(occ)}</span></td>
      <td class="n">${r.nights}</td><td class="n">${r.bookings}</td><td class="n">${money(adr)}</td>
      <td class="n">${money(r.roomRev)}</td><td class="n">${money(r.dinnerRev)}</td><td class="n b">${money(r.roomRev+r.dinnerRev)}</td></tr>`; };
  return `<div class="scroll"><table class="stats"><thead><tr><th>Номер</th><th>Загрузка</th><th class="n">Ночей</th><th class="n">Броней</th><th class="n">Ср. цена ночи</th><th class="n">Номера</th><th class="n">Ужины</th><th class="n">Итого</th></tr></thead>
    <tbody>${ROOMS.map(r=>line(st.rows[r])).join('')}${line(st.tot,'total-row')}</tbody></table></div>`;
}
function kpis(st, label){
  const t=st.tot, occ=t.nights/t.days;
  return `<div class="kpis">
    <div class="kpi"><span>Загрузка ${label}</span><b>${pct(occ)}</b><small>${t.nights} из ${t.days} ночей</small></div>
    <div class="kpi"><span>Выручка, номера</span><b>${money(t.roomRev)}</b><small>${t.bookings} броней</small></div>
    <div class="kpi"><span>Выручка, ужины</span><b>${money(t.dinnerRev)}</b><small>${t.roomRev+t.dinnerRev?pct(t.dinnerRev/(t.roomRev+t.dinnerRev)):'0%'} от общей</small></div>
    <div class="kpi"><span>Всего</span><b>${money(t.roomRev+t.dinnerRev)}</b><small>${t.nights?money((t.roomRev)/t.nights)+' за ночь':'—'}</small></div></div>`;
}
function sourcesBlock(src){
  const total=Object.values(src).reduce((a,b)=>a+b,0); if(!total) return '';
  return `<h3>Откуда брони (ночи)</h3><div class="srcs">${Object.entries(src).sort((a,b)=>b[1]-a[1]).map(([k,v])=>
    `<div class="src"><span>${esc(SOURCES[k]||k)}</span><div class="meter"><i class="s-${esc(k)}" style="width:${v/total*100}%"></i></div><b>${v} · ${pct(v/total)}</b></div>`).join('')}</div>`;
}
function missingPrices(s,e){
  const n=state.all.filter(b=>!(b.end<s||b.start>e) && !num(b.roomRate)).length;
  return n ? `<p class="hint">${n} ${n===1?'бронь':'броней'} в этом периоде без цены номера — в выручку они пока не попадают. Откройте бронь в календаре, чтобы добавить цену.</p>` : '';
}
function paintStats(d){
  const y=d.getFullYear(), body=$('statsBody');
  if (state.period==='month'){
    const [s,e]=monthRange(y,d.getMonth()), st=periodStats(s,e);
    body.innerHTML = kpis(st,'за месяц') + missingPrices(s,e) + `<h3>По номерам</h3>` + statTable(st) + sourcesBlock(st.src);
    return;
  }
  const s=`${y}-01-01`, e=`${y}-12-31`, st=periodStats(s,e);
  const months=MONTHS.map((_,m)=>{ const [ms,me]=monthRange(y,m); return periodStats(ms,me); });
  const maxRev=Math.max(1,...months.map(m=>m.tot.roomRev+m.tot.dinnerRev));
  const chart = `<div class="ychart">${months.map((m,i)=>{ const occ=m.tot.nights/m.tot.days, rv=m.tot.roomRev/maxRev*100, dv=m.tot.dinnerRev/maxRev*100;
      return `<div class="ycol" title="${MONTHS[i]}: ${pct(occ)}, ${money(m.tot.roomRev+m.tot.dinnerRev)}"><div class="yocc">${pct(occ)}</div>
        <div class="ystack"><i class="yd" style="height:${dv}%"></i><i class="yr" style="height:${rv}%"></i></div><div class="ym">${MONTHS[i]}</div></div>`; }).join('')}</div>
      <div class="ylegend"><span><i class="sw yr"></i> номера</span><span><i class="sw yd"></i> ужины</span><span>сверху — загрузка всех номеров</span></div>`;
  const heat = `<div class="scroll"><table class="heat"><thead><tr><th>Номер</th>${MONTHS.map(m=>`<th>${m}</th>`).join('')}<th>Год</th></tr></thead><tbody>
    ${[...ROOMS,'Все номера'].map(r=>{ const cells=months.map(m=>{ const x=r==='Все номера'?m.tot:m.rows[r]; return x.nights/x.days; });
      const yr=r==='Все номера'?st.tot:st.rows[r];
      return `<tr class="${r==='Все номера'?'total-row':''}"><td>${esc(r)}</td>${cells.map(o=>`<td style="--o:${o.toFixed(3)}">${Math.round(o*100)}</td>`).join('')}<td class="b">${Math.round(yr.nights/yr.days*100)}</td></tr>`; }).join('')}
    </tbody></table></div><p class="hint">Загрузка в % по месяцам: чем темнее ячейка, тем больше занятых ночей.</p>`;
  const monthTable = `<div class="scroll"><table class="stats"><thead><tr><th>Месяц</th><th>Загрузка</th><th class="n">Ночей</th><th class="n">Броней</th><th class="n">Номера</th><th class="n">Ужины</th><th class="n">Итого</th></tr></thead><tbody>
    ${months.map((m,i)=>{ const t=m.tot, o=t.nights/t.days; return `<tr><td>${MONTHS[i]}</td><td class="bar-cell"><div class="meter"><i style="width:${o*100}%"></i></div><span>${pct(o)}</span></td><td class="n">${t.nights}</td><td class="n">${t.bookings}</td><td class="n">${money(t.roomRev)}</td><td class="n">${money(t.dinnerRev)}</td><td class="n b">${money(t.roomRev+t.dinnerRev)}</td></tr>`; }).join('')}
    </tbody></table></div>`;
  body.innerHTML = kpis(st,'за год') + missingPrices(s,e) + `<h3>Выручка и загрузка по месяцам</h3>` + chart + monthTable
    + `<h3>Загрузка каждого номера по месяцам</h3>` + heat + `<h3>Итоги года по номерам</h3>` + statTable(st) + sourcesBlock(st.src);
}

// ---------- sync (server-side functions in /api, see README) ----------
let syncCfg = null, syncBusy = false;
async function api(path, opts={}){
  const token = await fb.idToken();
  const r = await fetch(path, { ...opts, headers: { 'Content-Type':'application/json', Authorization:'Bearer '+token, ...(opts.headers||{}) } });
  const j = await r.json().catch(()=>({}));
  if (!r.ok) throw new Error(j.error || ('HTTP '+r.status));
  return j;
}
async function autoSync(){
  try { syncCfg = await api('/api/settings'); } catch { syncCfg = { error:true }; return; }
  const last = syncCfg.lastSync ? Date.parse(syncCfg.lastSync.at) : 0;
  if (Date.now()-last > 60*60*1000 && Object.keys(syncCfg.feeds||{}).length) runSync(true);
}
async function runSync(silent){
  if (syncBusy) return; syncBusy=true; if(!silent) toast('Синхронизация…');
  try { const r = await api('/api/sync', { method:'POST' }); syncCfg = { ...(syncCfg||{}), lastSync:r };
    if(!silent || r.added || r.removed) toast(`Синхронизация: +${r.added} новых, ${r.updated} обновлено, ${r.removed} снято`);
  } catch(e){ if(!silent) toast('Синхронизация не удалась: '+e.message); }
  finally { syncBusy=false; if (state.tab==='sync') paintSync(); }
}
const BACKUP_HTML = `<h3>Резервные копии и выгрузка</h3><div class="buttons-row">
  <button class="pill-btn" data-exp="month">CSV за месяц</button><button class="pill-btn" data-exp="all">CSV — все брони</button>
  <button class="pill-btn" data-exp="json">Резервная копия (JSON)</button></div>`;
function bindBackup(){
  const fns={month:exportMonth, all:exportAll, json:exportBackup};
  $('syncBody').querySelectorAll('[data-exp]').forEach(b => b.onclick = fns[b.dataset.exp]);
}
async function paintSync(){ await paintSyncInner(); bindBackup(); }
async function paintSyncInner(){
  const body=$('syncBody');
  const intro = `<h3>Синхронизация с Booking.com и greenstone.am</h3>
    <p class="hint">Работает через календари iCal, как у большинства гостевых домов. <b>Импорт</b>: брони из Booking.com и с сайта сами появляются здесь (при входе админа и раз в сутки автоматически). <b>Экспорт</b>: ссылки ниже вставляются в Booking.com и на сайт, чтобы занятые здесь даты закрывались там.</p>`;
  if (DEMO){ body.innerHTML = (intro + `<p class="hint warn">В демо-просмотре синхронизация отключена: она заработает после публикации на Vercel и настройки по инструкции из архива.</p>`) + BACKUP_HTML; return; }
  if (!isAdmin){ body.innerHTML = (intro + `<p class="hint">Настройки синхронизации доступны только админу.</p>`) + BACKUP_HTML; return; }
  if (!syncCfg || syncCfg.error){ body.innerHTML = (intro + `<p class="hint">Загружаю настройки…</p>`) + BACKUP_HTML;
    try { syncCfg = await api('/api/settings'); } catch(e){ body.innerHTML = (intro + `<p class="hint warn">Сервер синхронизации ещё не настроен (${esc(e.message)}). Шаг 3 в инструкции README: добавьте в Vercel переменные FIREBASE_SERVICE_ACCOUNT и ICAL_TOKEN.</p>`) + BACKUP_HTML; return; } }
  const f=syncCfg.feeds||{}, base=location.origin, tok=encodeURIComponent(syncCfg.exportToken||'');
  const last=syncCfg.lastSync;
  body.innerHTML = intro + `<div class="sync-actions"><button id="syncNow" class="pill-btn primary-pill">Синхронизировать сейчас</button>
      <span class="hint">${last?`Последняя: ${new Date(last.at).toLocaleString('ru-RU')} · +${last.added}/${last.updated}/−${last.removed}${last.errors&&last.errors.length?' · ошибки: '+esc(last.errors.join('; ')):''}`:'Ещё не запускалась'}</span></div>
    <div class="feeds">${ROOMS.map(r=>`<div class="feed">
      <h4>${esc(r)}</h4>
      <label><span>Импорт из Booking.com (ссылка iCal из экстранета)</span><input data-room="${esc(r)}" data-k="booking" value="${esc(f[r]?.booking||'')}" placeholder="https://admin.booking.com/hotel/hoteladmin/ical.html?t=…"></label>
      <label><span>Импорт с greenstone.am (ссылка iCal номера)</span><input data-room="${esc(r)}" data-k="site" value="${esc(f[r]?.site||'')}" placeholder="https://greenstone.am/…ics"></label>
      <div class="exp"><span>Экспорт → вставить в Booking.com:</span><code>${esc(`${base}/ical/${encodeURIComponent(r)}/booking/${tok}.ics`)}</code>
      <button type="button" class="copy" data-copy="${esc(`${base}/ical/${encodeURIComponent(r)}/booking/${tok}.ics`)}">Копировать</button></div>
      <div class="exp"><span>Экспорт → вставить на сайт:</span><code>${esc(`${base}/ical/${encodeURIComponent(r)}/site/${tok}.ics`)}</code>
      <button type="button" class="copy" data-copy="${esc(`${base}/ical/${encodeURIComponent(r)}/site/${tok}.ics`)}">Копировать</button></div>
    </div>`).join('')}</div>
    <button id="saveFeeds" class="pill-btn primary-pill">Сохранить ссылки</button>` + BACKUP_HTML;
  $('syncNow').onclick = () => runSync(false);
  body.querySelectorAll('.copy').forEach(b => b.onclick = async () => { try { await navigator.clipboard.writeText(b.dataset.copy); toast('Ссылка скопирована'); } catch { toast('Выделите и скопируйте ссылку вручную'); } });
  $('saveFeeds').onclick = async () => {
    const feeds={}; body.querySelectorAll('input[data-room]').forEach(i => { const v=i.value.trim(); if(v){ (feeds[i.dataset.room] ||= {})[i.dataset.k]=v; } });
    try { await api('/api/settings', { method:'POST', body: JSON.stringify({ feeds }) }); syncCfg.feeds=feeds; toast('Ссылки сохранены'); runSync(false); }
    catch(e){ toast('Не сохранилось: '+e.message); }
  };
}

// ---------- booking sheet ----------
const form=$('sheetForm'), sheet=$('sheet'), backdrop=$('sheetBackdrop');
const F = { start:$('startInput'), end:$('endInput'), name:$('nameInput'), guests:$('guestsInput'), source:$('sourceInput'),
  rate:$('rateInput'), dinner:$('dinnerInput'), dinnerNote:$('dinnerNoteInput'), note:$('noteInput') };
let currentEdit=null;
document.querySelectorAll('.mtab').forEach(t => t.onclick = () => {
  document.querySelectorAll('.mtab').forEach(x => x.classList.toggle('active', x===t));
  document.querySelectorAll('.mpane').forEach(p => p.hidden = p.dataset.m !== t.dataset.m);
});
function recalc(){
  const [s,e] = F.start.value<=F.end.value ? [F.start.value,F.end.value] : [F.end.value,F.start.value];
  const n = s&&e ? dayDiff(s,e)+1 : 1, rt=num(F.rate.value)*n, dn=num(F.dinner.value);
  $('nightsOut').textContent = n;
  $('roomCalc').textContent = `× ${n} ноч. = ${money(rt)}`;
  $('totalOut').innerHTML = `<span>Номер ${money(rt)}</span><span>Ужин ${money(dn)}</span><b>Итого ${money(rt+dn)}</b>`;
}
[F.start,F.end,F.rate,F.dinner].forEach(i => i.oninput = recalc);
function autosize(el){ el.style.height='auto'; el.style.height=el.scrollHeight+'px'; }
F.note.oninput = () => autosize(F.note);

function openSheet(mode, room, b){
  currentEdit={mode, room, booking:b};
  $('sheetTitle').textContent = `${room} — ${mode==='edit'?'бронь':'новая бронь'}`;
  F.start.value=b.start; F.end.value=b.end; F.name.value=b.name||''; F.guests.value=b.guests||'';
  F.source.value=b.source||'direct'; F.rate.value=b.roomRate||''; F.dinner.value=b.dinner||''; F.dinnerNote.value=b.dinnerNote||'';
  F.note.value=b.note||'';
  const ext=$('extNote'); ext.hidden=!b.externalUid;
  ext.textContent = b.externalUid ? `Пришла из ${SOURCES[b.source]||'внешнего календаря'}: даты обновляются синхронизацией. Цены, имя и заметки можно дополнять здесь.` : '';
  document.querySelector('.mtab[data-m="room"]').click();
  for (const k in F) F[k].disabled=!isAdmin;
  $('deleteBtn').style.display = (mode==='edit' && isAdmin) ? 'inline-block' : 'none';
  $('saveBtn').disabled=!isAdmin; $('saveBtn').textContent=isAdmin?'Сохранить':'Только просмотр';
  recalc();
  sheet.classList.add('open'); backdrop.classList.add('open'); sheet.setAttribute('aria-hidden','false'); document.body.style.overflow='hidden';
  setTimeout(()=>autosize(F.note), 0);
}
function closeSheet(){ sheet.classList.remove('open'); backdrop.classList.remove('open'); sheet.setAttribute('aria-hidden','true'); document.body.style.overflow=''; currentEdit=null; }
$('closeBtn').onclick=closeSheet; backdrop.onclick=closeSheet;
document.addEventListener('keydown', e => { if (e.key==='Escape' && currentEdit) closeSheet(); });

$('deleteBtn').onclick = async () => {
  if (!currentEdit || !isAdmin) return;
  if ($('deleteBtn').dataset.armed!=='1'){ $('deleteBtn').dataset.armed='1'; $('deleteBtn').textContent='Точно отменить?'; setTimeout(()=>{ $('deleteBtn').dataset.armed=''; $('deleteBtn').textContent='Отменить бронь'; }, 3000); return; }
  $('deleteBtn').dataset.armed=''; $('deleteBtn').textContent='Отменить бронь';
  const id=currentEdit.booking.id;
  try { if (DEMO) state.all=state.all.filter(b=>b.id!==id); else await fb.deleteDoc(fb.doc(fb.db,'bookings',id)); toast('Бронь отменена'); }
  catch(e){ toast('Не удалось: '+(e.message||e)); }
  closeSheet(); paint();
};

form.onsubmit = async e => {
  e.preventDefault(); if (!currentEdit || !isAdmin) return;
  const [s,en] = F.start.value<=F.end.value ? [F.start.value,F.end.value] : [F.end.value,F.start.value];
  const clash = state.all.find(b => b.room===currentEdit.room && b.id!==currentEdit.booking.id && !(b.end<s || b.start>en));
  const payload = { room:currentEdit.room, start:s, end:en, name:F.name.value.trim(), guests:num(F.guests.value)||null,
    source:F.source.value, roomRate:num(F.rate.value), dinner:num(F.dinner.value), dinnerNote:F.dinnerNote.value.trim(),
    note:F.note.value };
  try {
    if (DEMO){
      if (currentEdit.mode==='edit') Object.assign(state.all.find(b=>b.id===currentEdit.booking.id), payload);
      else state.all.push({ id:'demo'+Date.now(), ...payload });
    } else {
      payload.updatedAt=fb.serverTimestamp();
      payload.createdBy=(fb.auth.currentUser && (fb.auth.currentUser.email||fb.auth.currentUser.uid)) || '';
      if (currentEdit.mode==='edit') await fb.updateDoc(fb.doc(fb.db,'bookings',currentEdit.booking.id), payload);
      else { payload.createdAt=fb.serverTimestamp(); await fb.addDoc(fb.bookingsCol, payload); }
    }
    toast(clash ? `Сохранено. Внимание: пересекается с бронью ${clash.name||''} (${clash.start} – ${clash.end})` : 'Сохранено', clash?6000:3000);
  } catch(err){ toast('Не сохранилось: '+(err.message||err)); }
  closeSheet(); paint();
};

// ---------- demo data (preview only; never written anywhere) ----------
function demoBookings(){
  let seed=7; const rnd=()=> (seed=(seed*16807)%2147483647)/2147483647;
  const names=['Анна К.','Davit M.','Lena S.','Арам Г.','Tom B.','Мария П.','Nare H.','Sofie L.','Игорь В.','Hayk A.'];
  const rates={Double:28000,Twin:26000,Deluxe:35000,Standard:22000,Family:42000,Cottage:45000,Sauna:15000};
  const out=[], y=new Date().getFullYear(); let id=0;
  for (const room of ROOMS){
    let d=new Date(y,0,2+Math.floor(rnd()*5));
    while (d.getFullYear()===y){
      const m=d.getMonth(), season=(m>=5&&m<=8)?0.75:(m>=3&&m<=9?0.5:0.3);
      const len = room==='Sauna'?1:1+Math.floor(rnd()*4);
      if (rnd()<season){
        const start=isoLocal(d), end=isoLocal(addDays(d,len-1)), src=rnd(), g=room==='Family'||room==='Cottage'?4:2;
        out.push({ id:'demo'+(id++), room, start, end, name:names[Math.floor(rnd()*names.length)], guests:g,
          source: src<0.45?'booking':src<0.65?'site':'direct', roomRate:rates[room], dinner: rnd()<0.5 ? 6000*g*len : 0,
          note:'' });
      }
      d=addDays(d, len+Math.floor(rnd()*3));
    }
  }
  return out;
}

paint();
