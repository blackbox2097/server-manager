// src/pages/schedules/ScheduleCalendar.jsx -- SCHED_CAL_V1 (3.12.2026)
// Kalendarski prikaz zakazivanja: Mesec (tačkice u boji kategorije, rollover = detalji dana) i
// Nedelja (blokovi po satima; patching blok dug koliko traje; preklapanje skripte i patchinga na
// istom serveru = crveni okvir). Prošli termini pokazuju ishod. Klik otvara bočni panel dana.
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { ChevronLeft, ChevronRight, X, Play, Edit, CheckCircle2, XCircle, Loader2, AlertTriangle } from 'lucide-react';
import clsx from 'clsx';
import api from '../../services/api';
import { Spinner } from '../../components/ui';
import { describeSchedule, DAYS, dayShort } from '../../utils/scheduleText';
import { useTranslation } from 'react-i18next';   // I18N_V1
import i18n, { dateLocale, nameLocale } from '../../i18n';
import msgT from '../../utils/msgText';   // I18N_V1

// I18N_V1: label je kljuc prevoda
const CAT = {
  script: { label: 'schedule.cat.script', dot: 'bg-blue-500',   block: 'bg-blue-900/60 border-blue-700 text-blue-100' },
  patch:  { label: 'schedule.cat.patch',  dot: 'bg-orange-500', block: 'bg-orange-900/50 border-orange-700 text-orange-100' },
};
const STATE = {
  done:      { label: 'schedule.cal.successful', ring: 'ring-green-500', icon: CheckCircle2, cls: 'text-green-400' },
  failed:    { label: 'schedule.cal.error',   ring: 'ring-red-500',   icon: XCircle,      cls: 'text-red-400' },
  running:   { label: 'schedule.last.running',   ring: 'ring-yellow-400', icon: Loader2,     cls: 'text-yellow-300' },
  cancelled: { label: 'schedule.last.cancelled', ring: 'ring-gray-500',  icon: XCircle,      cls: 'text-gray-400' },
  planned:   { label: 'schedule.cal.planned', ring: '',               icon: null,         cls: 'text-gray-400' },
};
// I18N_V1: kratki nazivi dana (Pon..Ned) i meseca po jeziku interfejsa
const wd = (i) => dayShort(DAYS[i]);
const monthName = (d) => d.toLocaleDateString(nameLocale(), { month: 'long' });
const HOUR_PX = 32;
const SCRIPT_MIN = 30;   // skripta nema trajanje -- u nedeljnom prikazu blok od 30 min

const pad = (n) => String(n).padStart(2, '0');
const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
function mondayOf(d) { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; }

function rangeFor(view, anchor) {
  if (view === 'week') { const s = mondayOf(anchor); return [s, addDays(s, 7)]; }
  const s = mondayOf(new Date(anchor.getFullYear(), anchor.getMonth(), 1));
  return [s, addDays(s, 42)];
}

// mesecni prikaz: jedna tackica po rasporedu i ishodu (npr. "na svakih 6 sati" = jedna tackica)
function groupDay(list) {
  const g = [];
  list.forEach(it => {
    const k = `${it.cat}|${it.name}|${it.state}`;
    const ex = g.find(x => x.k === k);
    if (ex) ex.times.push(it.at); else g.push({ k, ...it, times: [it.at] });
  });
  return g;
}

function Dot({ it }) {
  return <span className={clsx('inline-block w-2 h-2 rounded-full', CAT[it.cat]?.dot,
    it.state !== 'planned' && `ring-2 ring-offset-1 ring-offset-gray-900 ${STATE[it.state]?.ring}`)} />;
}

export default function ScheduleCalendar({ tenantId, category, reloadKey, onEdit, onRunNow, canManage, canRun }) {
  const { t } = useTranslation();   // I18N_V1
  const [view, setView] = useState(() => { try { return localStorage.getItem('sm-cal-view') || 'month'; } catch { return 'month'; } });
  const [anchor, setAnchor] = useState(() => new Date());
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [hover, setHover] = useState(null);       // { key, x, y }
  const [panelDay, setPanelDay] = useState(null); // Date
  const [focusId, setFocusId] = useState(null);
  const weekRef = useRef(null);
  const [start, end] = useMemo(() => rangeFor(view, anchor), [view, anchor]);

  const load = useCallback(async () => {
    if (!tenantId) return;
    setLoading(true);
    try {
      const { data } = await api.get(`/tenants/${tenantId}/schedules/occurrences`, {
        params: { start: start.toISOString(), end: end.toISOString(), ...(category ? { category } : {}) } });
      setData(data);
    } catch { setData({ schedules: {}, items: [] }); }
    setLoading(false);
  }, [tenantId, start, end, category]);
  useEffect(() => { load(); }, [load, reloadKey]);
  useEffect(() => { try { localStorage.setItem('sm-cal-view', view); } catch {} }, [view]);
  useEffect(() => {
    if (view === 'week' && weekRef.current) weekRef.current.scrollTop = Math.max(0, (new Date().getHours() - 2) * HOUR_PX);
  }, [view, data]);

  // normalizovani termini po danu
  const byDay = useMemo(() => {
    const m = {};
    if (!data) return m;
    data.items.forEach((x, i) => {
      const s = x.scheduleId ? data.schedules[x.scheduleId] : null;
      const cat = s?.category || x.category;
      if (!cat || (category && cat !== category)) return;
      const at = new Date(x.at);
      let ends = x.endsAt ? new Date(x.endsAt) : null;
      // zakazana skripta nema trajanje; prosli termini imaju stvarni kraj (min. 15 min za prikaz)
      if (!ends || ends <= at || (cat === 'script' && x.state === 'planned')) ends = new Date(at.getTime() + SCRIPT_MIN * 60000);
      else if (ends - at < 15 * 60000) ends = new Date(at.getTime() + 15 * 60000);
      const it = { id: `${x.runId || x.scheduleId}-${i}`, at, ends, cat, state: x.state, sched: s,
        name: s?.name || x.name, target: s?.target || x.serverName || '', targets: s?.target_ids || [],
        runId: x.runId, executionId: x.executionId, summary: x.summary, manual: x.manual };
      (m[dayKey(at)] ||= []).push(it);
    });
    Object.values(m).forEach(list => {
      list.sort((a, b) => a.at - b.at);
      // preklapanje skripte i patchinga na istom serveru
      list.forEach(a => {
        a.conflict = list.some(b => b !== a && b.cat !== a.cat && a.at < b.ends && b.at < a.ends
          && a.targets.some(t => b.targets.includes(t)));
      });
    });
    return m;
  }, [data, category]);

  const move = (n) => setAnchor(a => view === 'week' ? addDays(a, 7 * n) : new Date(a.getFullYear(), a.getMonth() + n, 1));
  const today = dayKey(new Date());
  const title = view === 'week'
    ? `${start.getDate()}.${pad(start.getMonth() + 1)}. – ${addDays(end, -1).getDate()}.${pad(addDays(end, -1).getMonth() + 1)}.${addDays(end, -1).getFullYear()}.`
    : `${monthName(anchor)} ${anchor.getFullYear()}${i18n.language === 'sr' ? '.' : ''}`;
  const openDay = (d, id = null) => { setPanelDay(d); setFocusId(id); setHover(null); };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <button className="btn-ghost py-1 px-2" onClick={() => move(-1)}><ChevronLeft size={16} /></button>
          <button className="btn-ghost py-1 px-2" onClick={() => move(1)}><ChevronRight size={16} /></button>
          <button className="btn-secondary py-1 px-3 text-xs" onClick={() => setAnchor(new Date())}>{t('schedule.cal.today')}</button>
          <span className="text-gray-200 font-medium ml-2 first-letter:uppercase">{title}</span>
          {loading && <Spinner size={14} className="text-brand-500" />}
        </div>
        <div className="flex items-center gap-4">
          <div className="hidden md:flex items-center gap-3 text-xs text-gray-500">
            <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-blue-500" /> {t('schedule.cat.script')}</span>
            <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-orange-500" /> {t('schedule.cat.patch')}</span>
            <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-gray-500 ring-2 ring-green-500 ring-offset-1 ring-offset-gray-900" /> {t('schedule.cal.successful')}</span>
            <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-gray-500 ring-2 ring-red-500 ring-offset-1 ring-offset-gray-900" /> {t('schedule.cal.error')}</span>
            {view === 'week' && <span className="flex items-center gap-1"><span className="w-3 h-2 border-2 border-red-500 rounded-sm" /> {t('schedule.cal.overlap')}</span>}
          </div>
          <div className="flex rounded-lg border border-gray-800 overflow-hidden text-sm">
            {[['month', t('schedule.cal.month')], ['week', t('schedule.cal.week')]].map(([k, l]) => (
              <button key={k} onClick={() => setView(k)}
                className={clsx('px-3 py-1', view === k ? 'bg-gray-800 text-gray-100' : 'text-gray-500 hover:text-gray-300')}>{l}</button>
            ))}
          </div>
        </div>
      </div>

      {view === 'month' ? (
        <div className="card p-0 overflow-visible">
          <div className="grid grid-cols-7 border-b border-gray-800">
            {Array.from({ length: 7 }, (_, i) => <div key={i} className="px-2 py-1.5 text-xs text-gray-500 uppercase">{wd(i)}</div>)}
          </div>
          <div className="grid grid-cols-7">
            {Array.from({ length: 42 }, (_, i) => {
              const d = addDays(start, i);
              const k = dayKey(d);
              const list = groupDay(byDay[k] || []);
              const other = d.getMonth() !== anchor.getMonth();
              return (
                <div key={k} onClick={() => openDay(d)}
                  onMouseEnter={(e) => list.length && setHover({ key: k, rect: e.currentTarget.getBoundingClientRect() })}
                  onMouseLeave={() => setHover(null)}
                  className={clsx('relative h-20 border-b border-r border-gray-800/70 p-1.5 cursor-pointer hover:bg-gray-800/40',
                    other && 'bg-gray-950/40', i % 7 === 6 && 'border-r-0')}>
                  <div className={clsx('text-xs mb-1.5', k === today
                    ? 'inline-flex w-5 h-5 items-center justify-center rounded-full bg-brand-600 text-white'
                    : other ? 'text-gray-700' : 'text-gray-400')}>{d.getDate()}</div>
                  <div className="flex flex-wrap gap-1.5 items-center">
                    {list.slice(0, 4).map(it => <Dot key={it.id} it={it} />)}
                    {list.length > 4 && <span className="text-[10px] text-gray-500">+{list.length - 4}</span>}
                  </div>
                </div>
              );
            })}
          </div>
          {hover && byDay[hover.key] && (() => {
            const g = groupDay(byDay[hover.key]);
            return (
              <div className="fixed z-40 w-80 rounded-lg border border-gray-700 bg-gray-900 shadow-xl p-2 text-xs pointer-events-none"
                style={{ left: Math.min(hover.rect.left, window.innerWidth - 330), top: Math.min(hover.rect.bottom + 4, window.innerHeight - 260) }}>
                {g.slice(0, 8).map(it => (
                  <div key={it.k} className="flex items-start gap-2 py-1">
                    <span className="mt-1"><Dot it={it} /></span>
                    <div className="min-w-0">
                      <div className="text-gray-200 truncate"><span className="text-gray-400">{it.times.map(hm).join(', ')}</span> {it.name}</div>
                      <div className="text-gray-500 truncate">{t(CAT[it.cat].label)} · {it.target}
                        {it.state !== 'planned' && <span className={STATE[it.state]?.cls}> · {STATE[it.state] && t(STATE[it.state].label)}</span>}</div>
                    </div>
                  </div>
                ))}
                {g.length > 8 && <div className="text-gray-500 pt-1">{t('schedule.cal.more', { count: g.length - 8 })}</div>}
              </div>
            );
          })()}
        </div>
      ) : (
        <div className="card p-0 overflow-hidden">
          <div className="grid border-b border-gray-800" style={{ gridTemplateColumns: '48px repeat(7, 1fr)' }}>
            <div />
            {Array.from({ length: 7 }, (_, i) => {
              const d = addDays(start, i);
              return (
                <div key={i} className={clsx('px-2 py-1.5 text-xs border-l border-gray-800', dayKey(d) === today ? 'text-brand-400' : 'text-gray-500')}>
                  {wd(i)} {d.getDate()}.{pad(d.getMonth() + 1)}.
                </div>
              );
            })}
          </div>
          <div ref={weekRef} className="overflow-y-auto" style={{ maxHeight: 600 }}>
            <div className="grid relative" style={{ gridTemplateColumns: '48px repeat(7, 1fr)', height: 24 * HOUR_PX }}>
              <div className="relative">
                {Array.from({ length: 24 }, (_, h) => (
                  <div key={h} className="absolute right-1 text-[10px] text-gray-600" style={{ top: h * HOUR_PX - 6 }}>{h ? `${pad(h)}:00` : ''}</div>
                ))}
              </div>
              {Array.from({ length: 7 }, (_, i) => {
                const d = addDays(start, i);
                const list = byDay[dayKey(d)] || [];
                // trake samo unutar grupe blokova koji se preklapaju (ostali ostaju pune sirine)
                const placed = [];
                let cluster = [], lanes = [], clusterEnd = null;
                const flush = () => { cluster.forEach(p => { p.n = lanes.length; placed.push(p); }); cluster = []; lanes = []; };
                list.forEach(it => {
                  if (clusterEnd && it.at >= clusterEnd) { flush(); clusterEnd = null; }
                  let l = lanes.findIndex(endT => endT <= it.at);
                  if (l === -1) { l = lanes.length; lanes.push(it.ends); } else lanes[l] = it.ends;
                  cluster.push({ it, lane: l });
                  clusterEnd = clusterEnd && clusterEnd > it.ends ? clusterEnd : it.ends;
                });
                flush();
                const dayEnd = addDays(d, 1);
                return (
                  <div key={i} className="relative border-l border-gray-800" onClick={() => openDay(d)}>
                    {Array.from({ length: 24 }, (_, h) => (
                      <div key={h} className="absolute left-0 right-0 border-t border-gray-800/50" style={{ top: h * HOUR_PX }} />
                    ))}
                    {placed.map(({ it, lane, n }) => {
                      const top = (it.at.getHours() + it.at.getMinutes() / 60) * HOUR_PX;
                      const endT = it.ends > dayEnd ? dayEnd : it.ends;
                      const h = Math.max(18, ((endT - it.at) / 3600000) * HOUR_PX);
                      const S = STATE[it.state];
                      return (
                        <div key={it.id} onClick={(e) => { e.stopPropagation(); openDay(d, it.id); }}
                          title={`${hm(it.at)} ${it.name} · ${t(CAT[it.cat].label)} · ${it.target}${it.conflict ? t('schedule.cal.overlapTitle') : ''}`}
                          className={clsx('absolute rounded border px-1 py-0.5 text-[10px] leading-tight overflow-hidden cursor-pointer hover:brightness-125',
                            CAT[it.cat].block, it.conflict && 'border-2 border-red-500', it.state !== 'planned' && 'opacity-80')}
                          style={{ top, height: h, left: `calc(${(lane / n) * 100}% + 2px)`, width: `calc(${100 / n}% - 4px)` }}>
                          <div className="flex items-center gap-1">
                            {S?.icon && <S.icon size={10} className={S.cls} />}
                            <span className="font-medium truncate">{hm(it.at)} {it.name}</span>
                          </div>
                          {h > 30 && <div className="truncate opacity-75">{it.target}</div>}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {panelDay && (
        <DayPanel tenantId={tenantId} day={panelDay} items={byDay[dayKey(panelDay)] || []} focusId={focusId}
          onClose={() => setPanelDay(null)} onEdit={onEdit} onRunNow={async (s) => { await onRunNow(s); load(); }}
          canManage={canManage} canRun={canRun} />
      )}
    </div>
  );
}

// I18N_V1: tekst u patching.result.*
const RESULT = {
  updated: 'text-green-400', rebooted: 'text-green-400', up_to_date: 'text-green-400',
  checked: 'text-yellow-300', failed: 'text-red-400', skipped: 'text-gray-400',
};

function RunDetail({ tenantId, it }) {
  const { t } = useTranslation();   // I18N_V1
  const [exec, setExec] = useState(null);
  useEffect(() => {
    if (it.executionId) api.get(`/tenants/${tenantId}/executions/${it.executionId}`).then(r => setExec(r.data)).catch(() => setExec(false));
  }, [tenantId, it.executionId]);
  if (it.cat === 'patch') {
    const sum = it.summary || [];
    if (!sum.length) return <p className="text-xs text-gray-500">{t('schedule.cal.noServer')}</p>;
    return (
      <table className="w-full text-xs mt-1">
        <tbody>
          {sum.map((x, i) => (
            <tr key={i} className="border-t border-gray-800/60">
              <td className="py-1 pr-2 text-gray-300">{x.server}</td>
              <td className={clsx('py-1 pr-2', RESULT[x.result])}>{RESULT[x.result] ? t(`patching.result.${x.result}`) : x.result}</td>
              <td className="py-1 text-gray-500">{msgT(x.note)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  if (!it.executionId) return null;
  if (exec === null) return <Spinner size={14} className="text-brand-500" />;
  if (!exec) return <p className="text-xs text-gray-500">{t('schedule.cal.execNotFound')}</p>;
  return (
    <table className="w-full text-xs mt-1">
      <tbody>
        {(exec.results || []).map(r => (
          <tr key={r.id} className="border-t border-gray-800/60">
            <td className="py-1 pr-2 text-gray-300">{r.server_name}</td>
            <td className={clsx('py-1 pr-2', r.status === 'success' ? 'text-green-400' : r.status === 'running' ? 'text-yellow-300' : 'text-red-400')}>{r.status}</td>
            <td className="py-1 text-gray-500 truncate max-w-[10rem]" title={(r.stderr || '').slice(0, 300)}>
              {r.exit_code !== null && r.exit_code !== undefined ? `exit ${r.exit_code}` : ''}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function DayPanel({ tenantId, day, items, focusId, onClose, onEdit, onRunNow, canManage, canRun }) {
  const { t } = useTranslation();   // I18N_V1
  const [open, setOpen] = useState(focusId);
  const [busy, setBusy] = useState(null);
  useEffect(() => setOpen(focusId), [focusId, day]);
  return (
    <div className="fixed inset-0 z-40" onClick={onClose}>
      <div className="absolute right-0 top-0 h-full w-full max-w-md bg-gray-900 border-l border-gray-700 shadow-2xl flex flex-col"
        onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between p-4 border-b border-gray-800">
          <h3 className="font-semibold text-gray-100">
            {i18n.language === 'sr'
              ? `${wd((day.getDay() + 6) % 7)}, ${day.getDate()}. ${monthName(day)} ${day.getFullYear()}.`
              : day.toLocaleDateString(nameLocale(), { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' })}
          </h3>
          <button onClick={onClose} className="text-gray-500 hover:text-gray-300"><X size={18} /></button>
        </div>
        <div className="flex-1 overflow-y-auto p-3 space-y-2">
          {items.length === 0 && <p className="text-sm text-gray-500 p-2">{t('schedule.cal.noItems')}</p>}
          {items.map(it => {
            const S = STATE[it.state];
            const isOpen = open === it.id;
            return (
              <div key={it.id} className={clsx('rounded-lg border p-3', it.conflict ? 'border-red-600' : 'border-gray-800', isOpen && 'bg-gray-800/30')}>
                <div className="flex items-start gap-2 cursor-pointer" onClick={() => setOpen(isOpen ? null : it.id)}>
                  <span className="mt-1.5"><Dot it={it} /></span>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm text-gray-200 font-medium">{hm(it.at)}</span>
                      <span className="text-sm text-gray-200 truncate">{it.name}</span>
                    </div>
                    <div className="text-xs text-gray-500">
                      {t(CAT[it.cat].label)} · {it.target}
                      {it.cat === 'patch' && t('schedule.cal.upTo', { time: hm(it.ends) })}
                      {it.manual && ` · ${t('common.manual')}`}
                    </div>
                    <div className={clsx('text-xs flex items-center gap-1 mt-0.5', S?.cls)}>
                      {S?.icon && <S.icon size={12} />} {S && t(S.label)}
                      {it.sched && it.state === 'planned' && <span className="text-gray-600"> · {describeSchedule(it.sched.cron_expression, it.sched.run_once_at)}</span>}
                    </div>
                    {it.conflict && (
                      <div className="text-xs text-red-400 flex items-center gap-1 mt-1">
                        <AlertTriangle size={12} /> {it.cat === 'patch' ? t('schedule.cal.overlapPatch') : t('schedule.cal.overlapScript')}
                      </div>
                    )}
                  </div>
                </div>
                {isOpen && (
                  <div className="mt-2 pl-4 space-y-2">
                    {it.state !== 'planned' && <RunDetail tenantId={tenantId} it={it} />}
                    {it.sched && (
                      <div className="flex gap-2">
                        {canRun(it.cat) && (
                          <button className="btn-secondary py-1 px-2 text-xs" disabled={busy === it.id}
                            onClick={async () => { setBusy(it.id); try { await onRunNow(it.sched); } finally { setBusy(null); } }}>
                            {busy === it.id ? <Spinner size={12} /> : <Play size={12} />} {t('schedule.runNow')}
                          </button>
                        )}
                        {canManage(it.cat) && (
                          <button className="btn-secondary py-1 px-2 text-xs" onClick={() => { onClose(); onEdit(it.sched); }}>
                            <Edit size={12} /> {t('schedule.cal.editSchedule')}
                          </button>
                        )}
                      </div>
                    )}
                    {!it.sched && <p className="text-xs text-gray-600">{t('schedule.cal.deleted')}</p>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
