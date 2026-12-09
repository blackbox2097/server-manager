// src/components/ScheduleBuilder.jsx -- SCHED_UNIFIED_V1 (3.12.2026)
// Izbor rasporeda bez pisanja crona: Jednom / Dnevno / Nedeljno / Mesecno / Na svakih N / Napredno.
// Ispod: rečenica + sledeća 3 pokretanja (racuna backend -- isti parser i vremenska zona kao zakazivanje).
import React, { useEffect, useState } from 'react';
import clsx from 'clsx';
import api from '../services/api';
import { DAYS, NTH, MODES, toSchedule, describeSchedule, fmtWhen, dayShort, dayName, nthLabel } from '../utils/scheduleText';
import { useTranslation } from 'react-i18next';   // I18N_V1
import { Select } from './ui';   // SELECT_V1

const chip = (on) => clsx('text-xs px-2.5 py-1 rounded-md border transition-colors',
  on ? 'bg-brand-900/50 border-brand-700 text-brand-300' : 'bg-gray-800 border-gray-700 text-gray-400 hover:bg-gray-700');

export default function ScheduleBuilder({ tenantId, value, onChange }) {
  const s = value;
  const { t } = useTranslation();   // I18N_V1
  const set = (k, v) => onChange({ ...s, [k]: v });
  const [preview, setPreview] = useState({ next: [], error: null });
  const res = toSchedule(s);

  useEffect(() => {
    if (res.error) { setPreview({ next: [], error: res.error }); return; }
    const t = setTimeout(() => {
      api.post(`/tenants/${tenantId}/schedules/preview`, { cronExpression: res.cron, runOnceAt: res.runOnceAt })
        .then(({ data }) => setPreview(data))
        .catch(() => setPreview({ next: [], error: null }));
    }, 300);
    return () => clearTimeout(t);
  }, [tenantId, res.cron, res.runOnceAt, res.error]);

  const timeInput = (
    <input type="time" className="input w-32" value={s.time} onChange={e => set('time', e.target.value || '00:00')} />
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1.5">
        {MODES.map(m => (
          <button key={m.k} type="button" className={chip(s.mode === m.k)} onClick={() => set('mode', m.k)}>{t(m.label)}</button>
        ))}
      </div>

      {s.mode === 'once' && (
        <div className="flex items-center gap-2">
          <input type="datetime-local" className="input w-56" value={s.onceAt} onChange={e => set('onceAt', e.target.value)} />
          <span className="text-xs text-gray-500">{t('schedule.b.onceHint')}</span>
        </div>
      )}

      {s.mode === 'daily' && <div className="flex items-center gap-2"><span className="text-sm text-gray-400">{t('schedule.b.at')}</span>{timeInput}</div>}

      {s.mode === 'weekly' && (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-1.5">
            {DAYS.map(d => {
              const on = s.days.includes(d.n);
              return (
                <button key={d.n} type="button" className={chip(on)}
                  onClick={() => set('days', on ? s.days.filter(x => x !== d.n) : [...s.days, d.n])}>{dayShort(d)}</button>
              );
            })}
            <span className="w-2" />
            <button type="button" className="text-xs text-gray-500 hover:text-gray-300" onClick={() => set('days', [1, 2, 3, 4, 5])}>{t('schedule.b.weekdays')}</button>
            <button type="button" className="text-xs text-gray-500 hover:text-gray-300" onClick={() => set('days', [6, 0])}>{t('schedule.b.weekend')}</button>
          </div>
          <div className="flex items-center gap-2"><span className="text-sm text-gray-400">{t('schedule.b.at')}</span>{timeInput}</div>
        </div>
      )}

      {s.mode === 'monthly' && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-sm text-gray-300 cursor-pointer">
              <input type="radio" className="accent-brand-500" checked={s.monthKind === 'day'} onChange={() => set('monthKind', 'day')} />
              {t('schedule.b.day')}
            </label>
            <input type="number" min={1} max={31} className="input w-20" value={s.monthDay} disabled={s.monthKind !== 'day'}
              onChange={e => set('monthDay', parseInt(e.target.value, 10) || '')} />
            <span className="text-xs text-gray-600">{t('schedule.b.skipMonths')}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-sm text-gray-300 cursor-pointer">
              <input type="radio" className="accent-brand-500" checked={s.monthKind === 'nth'} onChange={() => set('monthKind', 'nth')} />
            </label>
            <Select className="input w-32" value={s.nth} disabled={s.monthKind !== 'nth'} onChange={e => set('nth', e.target.value)}>
              {NTH.map(n => <option key={n.k} value={n.k}>{nthLabel(n, s.nthDow)}</option>)}
            </Select>
            <Select className="input w-36" value={s.nthDow} disabled={s.monthKind !== 'nth'} onChange={e => set('nthDow', parseInt(e.target.value, 10))}>
              {DAYS.map(d => <option key={d.n} value={d.n}>{dayName(d)}</option>)}
            </Select>
            <span className="text-sm text-gray-400">{t('schedule.b.ofMonth')}</span>
          </div>
          <div className="flex items-center gap-2"><span className="text-sm text-gray-400">{t('schedule.b.at')}</span>{timeInput}</div>
        </div>
      )}

      {s.mode === 'interval' && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-gray-400">{t('schedule.b.every')}</span>
          {s.everyUnit === 'm' ? (
            <Select className="input w-20" value={s.every} onChange={e => set('every', parseInt(e.target.value, 10))}>
              {[5, 10, 15, 20, 30].map(n => <option key={n} value={n}>{n}</option>)}
            </Select>
          ) : (
            <input type="number" min={1} max={12} className="input w-20" value={s.every} onChange={e => set('every', parseInt(e.target.value, 10) || '')} />
          )}
          <Select className="input w-24" value={s.everyUnit}
            onChange={e => onChange({ ...s, everyUnit: e.target.value, every: e.target.value === 'm' ? 15 : 6 })}>
            <option value="m">{t('schedule.b.minutes')}</option>
            <option value="h">{t('schedule.b.hours')}</option>
          </Select>
          {s.everyUnit === 'h' && (
            <>
              <span className="text-sm text-gray-400">{t('schedule.b.atMinute')}</span>
              <input type="number" min={0} max={59} className="input w-20" value={parseInt(s.time.split(':')[1], 10) || 0}
                onChange={e => set('time', `00:${String(Math.min(59, Math.max(0, parseInt(e.target.value, 10) || 0))).padStart(2, '0')}`)} />
            </>
          )}
        </div>
      )}

      {s.mode === 'cron' && (
        <div>
          <input className="input font-mono text-sm" value={s.cron} onChange={e => set('cron', e.target.value)} placeholder="0 2 * * 6" />
          <p className="text-xs text-gray-600 mt-1">
            {t('schedule.b.cronHint')} <span className="font-mono">2nd-wed</span>, <span className="font-mono">last-sat</span>.
          </p>
        </div>
      )}

      <div className="rounded-lg bg-gray-800/40 border border-gray-800 px-3 py-2 text-xs">
        {preview.error ? (
          <span className="text-red-400">{preview.error}</span>
        ) : (
          <>
            <div className="text-gray-300">{describeSchedule(res.cron, res.runOnceAt)}</div>
            {preview.next.length > 0 && (
              <div className="text-gray-500 mt-0.5">{t('schedule.b.next', { list: preview.next.map(fmtWhen).join(' · ') })}</div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
