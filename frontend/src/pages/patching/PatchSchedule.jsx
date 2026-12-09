// src/pages/patching/PatchSchedule.jsx -- PATCHING_SCHED_V2 (2.12.2026)
// SCHED_UNIFIED_V1 (3.12.2026): politike se prave u Operacije -> Zakazivanje (pages/schedules/Schedules.jsx).
// Ovde ostaju istorija izvrsavanja politika (RunsTab) i tab "Politika" u prozoru servera.
import React, { useState, useEffect, useCallback } from 'react';
import { CalendarClock, ChevronDown, ChevronRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import api from '../../services/api';
import { Alert, Spinner, Empty } from '../../components/ui';
import HelpBox from '../../components/HelpBox';
import { useTranslation } from 'react-i18next';   // I18N_V1
import i18n, { dateLocale } from '../../i18n';
import { relTime as schedRelTime } from '../../utils/scheduleText';
import msgT from '../../utils/msgText';   // I18N_V1

// I18N_V1: ACTION_LABEL je kljuc -> tekst (prevod), relTime iz utils/scheduleText (jedna implementacija)
export const ACTION_LABEL = new Proxy({}, { get: (_, a) => i18n.t(`schedule.action.${String(a)}`) });
export const relTime = schedRelTime;

const RESULT = {
  updated: 'text-green-400', rebooted: 'text-green-400', up_to_date: 'text-green-400',
  checked: 'text-yellow-300', failed: 'text-red-400', skipped: 'text-gray-400',
};

export function RunsTab({ tenantId }) {
  const { t } = useTranslation();   // I18N_V1
  const [runs, setRuns] = useState(null);
  const [open, setOpen] = useState(null);
  const load = useCallback(() => api.get(`/tenants/${tenantId}/patching/schedule-runs`).then(r => setRuns(r.data)).catch(() => setRuns([])), [tenantId]);
  useEffect(() => { load(); const t = setInterval(load, 15000); return () => clearInterval(t); }, [load]);
  if (!runs) return <div className="flex justify-center py-12"><Spinner size={28} className="text-brand-500" /></div>;
  if (runs.length === 0) return <Empty icon={CalendarClock} title={t('patching.runsTab.emptyTitle')} subtitle={t('patching.runsTab.emptySubtitle')} />;
  return (
    <div className="card p-0 overflow-hidden">
      {runs.map(r => {
        const sum = r.summary || [];
        const c = k => sum.filter(x => x.result === k).length;
        const isOpen = open === r.id;
        return (
          <div key={r.id} className="border-b border-gray-800/60">
            <button className="w-full flex items-center gap-3 px-3 py-2.5 text-sm hover:bg-gray-800/40 text-left" onClick={() => setOpen(isOpen ? null : r.id)}>
              {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              <span className="text-gray-200 w-40">{new Date(r.started_at || r.occurrence).toLocaleString(dateLocale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
              <span className="text-gray-300 flex-1">{r.schedule_name}{r.server_name ? <span className="text-gray-500"> · {r.server_name}</span> : ''}{r.manual ? <span className="text-gray-500"> · {t('common.manual')}</span> : ''}</span>
              <span className="text-xs text-gray-400">
                {r.status === 'running' ? <span className="text-blue-300">{t('patching.runsTab.running')}</span> : r.status === 'queued' ? <span className="text-blue-300">{t('patching.runsTab.queued')}</span>
                  : r.status === 'interrupted' ? <span className="text-red-400">{t('patching.runsTab.interrupted')}</span> : r.status === 'skipped' ? <span className="text-gray-400">{t('patching.runsTab.skipped')}</span> : null}
                {t('patching.runsTab.servers', { count: sum.length })}
                {c('updated') + c('rebooted') ? <span className="text-green-400">{t('patching.runsTab.updated', { count: c('updated') + c('rebooted') })}</span> : null}
                {c('checked') ? <span className="text-yellow-300">{t('patching.runsTab.hasUpdates', { count: c('checked') })}</span> : null}
                {c('failed') ? <span className="text-red-400">{t('patching.runsTab.errors', { count: c('failed') })}</span> : null}
                {c('skipped') ? <span className="text-gray-400">{t('patching.runsTab.skippedN', { count: c('skipped') })}</span> : null}
                {sum.some(x => x.rebootRequired) ? <span className="text-yellow-400">{t('patching.runsTab.needReboot')}</span> : null}
              </span>
            </button>
            {isOpen && (
              <table className="w-full text-xs mb-2">
                <tbody>
                  {sum.map((x, i) => (
                    <tr key={i} className="border-t border-gray-800/40">
                      <td className="py-1.5 pl-10 pr-3 text-gray-300 w-56">{x.server}</td>
                      <td className={`py-1.5 px-3 w-28 ${RESULT[x.result] || ''}`}>{RESULT[x.result] ? t(`patching.result.${x.result}`) : x.result}</td>
                      <td className="py-1.5 px-3 text-gray-400">{msgT(x.note)}</td>
                    </tr>
                  ))}
                  {sum.length === 0 && <tr><td className="py-2 pl-10 text-gray-500">{t('schedule.cal.noServer')}</td></tr>}
                </tbody>
              </table>
            )}
          </div>
        );
      })}
    </div>
  );
}

// Tab "Politika" u prozoru servera: koje politike vaze + prekidac "bez automatskog patchinga"
export function ServerPolicyTab({ tenantId, eff, onSaved, canManage }) {
  const { t } = useTranslation();   // I18N_V1
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const setOff = async (off) => {
    setSaving(true); setErr('');
    try { await api.put(`/tenants/${tenantId}/patching/servers/${eff.server_id}/automation`, { off }); onSaved?.(); }
    catch (e) { setErr(e.response?.data?.detail || t('common.error')); }
    setSaving(false);
  };
  return (
    <div className="space-y-4">
      {err && <Alert type="error" message={err} />}
      <div className="text-sm text-gray-300">
        {eff.scope === 'off' ? t('patching.pol.off') : eff.scope === 'own' ? t('patching.pol.own') : t('patching.pol.tenant')}
      </div>
      {eff.scope !== 'off' && (
        eff.schedules.length === 0
          ? <p className="text-sm text-gray-500">{t('patching.pol.none')}</p>
          : (
            <div className="border border-gray-800 rounded-lg divide-y divide-gray-800">
              {eff.schedules.map(p => (
                <div key={p.id} className="flex items-center justify-between px-3 py-2 text-sm">
                  <div>
                    <div className="text-gray-200">{p.name}</div>
                    <div className="text-xs text-gray-500">{ACTION_LABEL[p.action]}{p.auto_reboot ? ' + restart' : ''}
                      {p.blocked && <span className="text-purple-300">{t('patching.pol.blocked')}</span>}
                    </div>
                  </div>
                  <div className="text-xs text-gray-400">{relTime(p.next) || '—'}</div>
                </div>
              ))}
            </div>
          )
      )}
      <HelpBox topic="patchScope" />
      <p className="text-xs text-gray-500">{t('patching.pol.where1')} <Link to="/schedules?category=patch" className="text-brand-400 hover:underline">{t('nav.operations')} → {t('nav.scheduling')}</Link> {t('patching.pol.where2')}</p>
      {canManage && (
        <label className="flex items-center gap-2 cursor-pointer">
          <input type="checkbox" className="accent-brand-500" disabled={saving} checked={eff.scope === 'off'} onChange={e => setOff(e.target.checked)} />
          <span className="text-sm text-gray-300">{t('patching.pol.noAuto')}</span>
        </label>
      )}
    </div>
  );
}
