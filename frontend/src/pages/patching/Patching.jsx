// src/pages/patching/Patching.jsx -- PATCHING_V1 (2.12.2026)
// Rucni patching: provera -> izbor paketa -> primena (ili zahtev za odobrenje superadmina),
// ziv izlaz preko WS-a, dijagnoza greske, "treba restart", istorija po serveru.
import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  PackageCheck, RefreshCw, ShieldAlert, RotateCcw, Lock, Search, CheckCircle2, XCircle, Clock, Loader2, CalendarClock,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import api from '../../services/api';
import ws from '../../services/ws';
import useAuthStore from '../../store/authStore';
import { Modal, Alert, Spinner, Empty, ConfirmDialog, useColumnWidths, ResizeTh, ColumnsResetButton, COL_SPACER } from '../../components/ui';
import { RunsTab, ServerPolicyTab, ACTION_LABEL, relTime } from './PatchSchedule';
import { useTranslation } from 'react-i18next';   // I18N_V1
import { dateLocale } from '../../i18n';
import msgT from '../../utils/msgText';   // I18N_V1

const OS_LABEL = { debian: 'Debian/Ubuntu', rhel: 'RHEL/Fedora', alpine: 'Alpine', windows: 'Windows' };

function fmtTime(v) {
  if (!v) return '—';
  const d = new Date(v);
  return d.toLocaleString(dateLocale(), { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

// \r u apt izlazu ("Reading database ... 35%") -- prikazi samo poslednji deo linije
function cleanOutput(text) {
  // CRLF (dpkg) prvo skini, pa od preostalih \r zadrzi poslednji segment (progres)
  return (text || '').split('\n').map(l => { l = l.replace(/\r+$/, ''); const i = l.lastIndexOf('\r'); return i >= 0 ? l.slice(i + 1) : l; }).join('\n');
}

function StatusCell({ s }) {
  const { t } = useTranslation();   // I18N_V1
  const st = s.run_status;
  if (!st || st === 'cancelled') return <span className="text-gray-500 text-xs">{t('patching.st.notChecked')}</span>;
  if (st === 'checking') return <span className="flex items-center gap-1.5 text-blue-300 text-xs"><Loader2 size={12} className="animate-spin" />{t('patching.st.checking')}</span>;
  if (st === 'running') return <span className="flex items-center gap-1.5 text-blue-300 text-xs"><Loader2 size={12} className="animate-spin" />{t('patching.st.running')}</span>;
  if (st === 'up_to_date') return <span className="flex items-center gap-1.5 text-green-400 text-xs"><CheckCircle2 size={12} />{t('patching.st.upToDate')}</span>;
  if (st === 'available') return (
    <span className="text-xs">
      <span className="text-yellow-300 font-medium">{t('patching.st.updates', { count: s.update_count })}</span>
      {s.security_count > 0 && <span className="ml-1.5 px-1.5 py-0.5 rounded bg-red-900/50 text-red-300">{t('patching.st.sec', { count: s.security_count })}</span>}
    </span>
  );
  if (st === 'pending_approval') return <span className="flex items-center gap-1.5 text-purple-300 text-xs"><Clock size={12} />{t('patching.st.pending')}{s.requested_by_name ? ` (${s.requested_by_name})` : ''}</span>;
  if (st === 'completed') return <span className="flex items-center gap-1.5 text-green-400 text-xs"><CheckCircle2 size={12} />{t('patching.st.completed')}</span>;
  if (st === 'failed' || st === 'check_failed') return (
    <span className="flex items-center gap-1.5 text-red-400 text-xs" title={msgT(s.error) || ''}>
      <XCircle size={12} />{st === 'failed' ? t('patching.st.failed') : t('patching.st.checkFailed')}
    </span>
  );
  return <span className="text-xs text-gray-400">{st}</span>;
}

// I18N_V1: nazivi su u patching.run.*
const RUN_STATES = ['checking', 'check_failed', 'up_to_date', 'available', 'pending_approval', 'running', 'completed', 'failed', 'cancelled'];
const runLabel = (t, st) => (RUN_STATES.includes(st) ? t(`patching.run.${st}`) : st);

function Diagnosis({ run }) {
  const fr = run.failure_reason;
  if (!fr && !run.error) return null;
  return (
    <div className="border border-red-900 bg-red-950/40 rounded-lg p-3 text-sm space-y-1">
      <div className="text-red-300 font-medium">{msgT(fr?.title || run.error)}</div>
      {fr?.detail && <div className="text-red-200/80 text-xs">{msgT(fr.detail)}</div>}
      {fr?.hint && <div className="text-gray-300 text-xs">{msgT(fr.hint)}</div>}
      {fr && run.error && fr.title !== run.error && <div className="text-gray-500 text-xs">{msgT(run.error)}</div>}
    </div>
  );
}

// PATCHING_REBOOT_V1: restart posle primene (dugme / zahtev / odobrenje / status)
function RebootBox({ run, server, onAction, busy, canManage, isSuperadmin }) {
  const { t } = useTranslation();   // I18N_V1
  const [confirm, setConfirm] = useState(false);
  const rs = run.reboot_status;
  const canReboot = !['checking', 'running'].includes(run.status);
  const needsApproval = server.patch_require_approval && !isSuperadmin;
  if (rs === 'rebooting') return (
    <div className="flex items-center gap-2 border border-blue-800 bg-blue-950/40 rounded-lg p-3 text-sm text-blue-200">
      <Loader2 size={15} className="animate-spin" /> {t('patching.rb.rebooting')}{run.reboot_approved_by_name ? t('patching.rb.startedBy', { name: run.reboot_approved_by_name }) : ''}
    </div>
  );
  if (rs === 'pending_approval') return (
    <div className="flex flex-wrap items-center justify-between gap-2 border border-purple-800 bg-purple-950/40 rounded-lg p-3 text-sm text-purple-200">
      <span className="flex items-center gap-2"><Clock size={15} /> {t('patching.rb.pending')}{run.reboot_requested_by_name ? t('patching.rb.requestedBy', { name: run.reboot_requested_by_name }) : ''}</span>
      <span className="flex gap-2">
        {canManage && <button className="btn btn-secondary py-1" disabled={busy} onClick={() => onAction('reboot-cancel', run)}>{isSuperadmin ? t('patching.rb.reject') : t('common.cancel')}</button>}
        {isSuperadmin && <button className="btn btn-primary py-1" disabled={busy} onClick={() => onAction('reboot-approve', run)}>{t('patching.rb.approve')}</button>}
      </span>
    </div>
  );
  const doneLine = rs === 'done' && (
    <div className="flex items-center gap-2 text-xs text-green-400">
      <CheckCircle2 size={13} /> {t('patching.rb.done', { at: fmtTime(run.reboot_done_at), sec: run.reboot_downtime_sec })}
    </div>
  );
  const failLine = rs === 'failed' && (
    <div className="border border-red-900 bg-red-950/40 rounded-lg p-3 text-sm text-red-300">{t('patching.rb.failed', { err: msgT(run.reboot_error) })}</div>
  );
  if (!run.reboot_required) return <>{doneLine}{failLine}</>;
  return (
    <>
      {doneLine}{failLine}
      <div className="flex flex-wrap items-center justify-between gap-2 border border-yellow-800 bg-yellow-950/40 rounded-lg p-3 text-sm text-yellow-200">
        <div className="flex items-start gap-2">
          <RotateCcw size={15} className="mt-0.5 flex-shrink-0" />
          <div>{t('patching.rb.needed')}
            {(run.reboot_packages || []).length > 0 && <div className="text-xs text-yellow-300/70 mt-0.5">{run.reboot_packages.slice(0, 6).join(', ')}</div>}
          </div>
        </div>
        {canReboot && canManage && (
          <button className="btn btn-secondary py-1.5 whitespace-nowrap" disabled={busy} onClick={() => setConfirm(true)}>
            {needsApproval ? <><Lock size={13} /> {t('patching.rb.request')}</> : <><RotateCcw size={13} /> {t('patching.rb.restart')}</>}
          </button>
        )}
      </div>
      <ConfirmDialog open={confirm} danger title={t('patching.rb.confirmTitle')}
        message={needsApproval
          ? t('patching.rb.confirmRequest', { name: server.name })
          : t('patching.rb.confirmRestart', { name: server.name })}
        onCancel={() => setConfirm(false)}
        onConfirm={() => { setConfirm(false); onAction('reboot', run); }} />
    </>
  );
}

function Console({ text, live }) {
  const ref = useRef(null);
  useEffect(() => { if (ref.current && live) ref.current.scrollTop = ref.current.scrollHeight; }, [text, live]);
  if (!text) return null;
  return (
    <pre ref={ref} className="text-xs text-green-300 bg-black/60 border border-gray-800 rounded-lg p-3 whitespace-pre-wrap font-mono max-h-80 overflow-y-auto">
      {cleanOutput(text)}
    </pre>
  );
}

function PackageTable({ run, selected, setSelected, canEdit }) {
  const { t } = useTranslation();   // I18N_V1
  const [q, setQ] = useState('');
  const [secOnly, setSecOnly] = useState(false);
  const isWin = run.os_family === 'windows';
  const keyOf = p => (isWin ? p.id : p.name);
  const pkgs = run.packages || [];
  const shown = pkgs.filter(p => (!secOnly || p.security) && (!q || (p.name + ' ' + (p.kb || '')).toLowerCase().includes(q.toLowerCase())));
  const allShownSel = shown.length > 0 && shown.every(p => selected.has(keyOf(p)));
  const toggleAll = () => setSelected(prev => {
    const n = new Set(prev);
    if (allShownSel) shown.forEach(p => n.delete(keyOf(p))); else shown.forEach(p => n.add(keyOf(p)));
    return n;
  });
  const toggle = k => setSelected(prev => { const n = new Set(prev); n.has(k) ? n.delete(k) : n.add(k); return n; });
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-3">
        <div className="relative flex-1">
          <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-500" />
          <input className="input pl-8 py-1.5 text-sm glass" placeholder={t('patching.pkg.search')} value={q} onChange={e => setQ(e.target.value)} />
        </div>
        <label className="flex items-center gap-1.5 text-xs text-gray-300 cursor-pointer whitespace-nowrap">
          <input type="checkbox" checked={secOnly} onChange={e => setSecOnly(e.target.checked)} /> {t('patching.pkg.secOnly')}
        </label>
      </div>
      <div className="border border-gray-800 rounded-lg max-h-72 overflow-y-auto">
        <table className="w-full text-xs">
          <thead className="sticky top-0 bg-gray-900">
            <tr className="text-gray-500 text-left">
              <th className="p-2 w-8">{canEdit && <input type="checkbox" checked={allShownSel} onChange={toggleAll} />}</th>
              <th className="p-2">{isWin ? t('patching.pkg.update') : t('patching.pkg.package')}</th>
              <th className="p-2">{isWin ? 'KB' : t('patching.pkg.current')}</th>
              <th className="p-2">{isWin ? t('patching.pkg.size') : t('patching.pkg.new')}</th>
              <th className="p-2"></th>
            </tr>
          </thead>
          <tbody>
            {shown.map(p => (
              <tr key={keyOf(p)} className="border-t border-gray-800/60 hover:bg-gray-800/40 cursor-pointer" onClick={() => canEdit && toggle(keyOf(p))}>
                <td className="p-2">{canEdit && <input type="checkbox" checked={selected.has(keyOf(p))} onChange={() => toggle(keyOf(p))} onClick={e => e.stopPropagation()} />}</td>
                <td className="p-2 text-gray-200 break-all">{p.name}</td>
                <td className="p-2 text-gray-500 font-mono">{isWin ? (p.kb || '—') : (p.current || <span className="text-blue-400">{t('patching.pkg.newPkg')}</span>)}</td>
                <td className="p-2 text-gray-300 font-mono">{isWin ? (p.sizeMb != null ? `${p.sizeMb} MB` : '—') : p.new}</td>
                <td className="p-2 whitespace-nowrap">
                  {p.security && <span className="px-1.5 py-0.5 rounded bg-red-900/50 text-red-300">{t('patching.pkg.sec')}</span>}
                  {isWin && p.reboot && <span className="ml-1 px-1.5 py-0.5 rounded bg-yellow-900/50 text-yellow-300">{t('patching.pkg.restart')}</span>}
                </td>
              </tr>
            ))}
            {shown.length === 0 && <tr><td colSpan={5} className="p-3 text-center text-gray-500">{t('common.noResults')}</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function RunView({ run, server, liveText, onAction, busy, canManage, isSuperadmin }) {
  const { t } = useTranslation();   // I18N_V1
  const isWin = run.os_family === 'windows';
  const keyOf = p => (isWin ? p.id : p.name);
  const [selected, setSelected] = useState(() => new Set((run.packages || []).map(keyOf)));
  const [pause, setPause] = useState(false);
  const [autoReboot, setAutoReboot] = useState(false);
  useEffect(() => { setSelected(new Set((run.packages || []).map(keyOf))); }, [run.id]); // eslint-disable-line
  const needsApproval = server.patch_require_approval && !isSuperadmin;
  const total = (run.packages || []).length;
  const output = (run.status === 'running' || run.reboot_status === 'rebooting') ? liveText : (run.apply_output || liveText);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-400">
        <span className="text-gray-200 font-medium text-sm">{runLabel(t, run.status)}</span>
        {run.os_family && <span>{OS_LABEL[run.os_family] || run.os_family}</span>}
        <span>{t('patching.rv.check', { at: fmtTime(run.check_done_at || run.created_at) })}{run.checked_by_name ? ` (${run.checked_by_name})` : ''}</span>
        {run.requested_by_name && <span>{t('patching.rv.requested', { name: run.requested_by_name })}</span>}
        {run.approved_by_name && <span>{t('patching.rv.approved', { name: run.approved_by_name })}</span>}
        {run.completed_at && ['completed', 'failed'].includes(run.status) && <span>{t('patching.rv.finished', { at: fmtTime(run.completed_at) })}</span>}
      </div>

      <RebootBox run={run} server={server} onAction={onAction} busy={busy} canManage={canManage} isSuperadmin={isSuperadmin} />
      {['failed', 'check_failed'].includes(run.status) && <Diagnosis run={run} />}
      {run.status === 'available' && run.blockers?.locks?.length > 0 && (
        <Alert type="warning" message={t('patching.rv.locks', { list: run.blockers.locks.map(l => `${l.name} (PID ${l.pid})`).join(', ') })} />
      )}
      {(run.held_back || []).length > 0 && ['available', 'up_to_date'].includes(run.status) && (
        <div className="text-xs text-gray-500">{t('patching.rv.heldBack', { list: run.held_back.join(', ') })}</div>
      )}

      {run.status === 'available' && (
        <>
          <PackageTable run={run} selected={selected} setSelected={setSelected} canEdit={canManage} />
          {canManage && (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1.5">
                <label className="flex items-center gap-2 text-xs text-gray-300 cursor-pointer" title={t('patching.rv.autoRebootTitle')}>
                  <input type="checkbox" checked={autoReboot} onChange={e => setAutoReboot(e.target.checked)} /> {t('patching.rv.autoReboot')}
                </label>
                {run.os_family === 'debian' && (
                  <label className="flex items-center gap-2 text-xs text-gray-300 cursor-pointer" title={t('patching.rv.pauseTitle')}>
                    <input type="checkbox" checked={pause} onChange={e => setPause(e.target.checked)} /> {t('patching.rv.pause')}
                  </label>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button className="btn btn-secondary" disabled={busy} onClick={() => onAction('cancel', run)}>{t('patching.rv.discard')}</button>
                <button className="btn btn-primary" disabled={busy || selected.size === 0}
                  onClick={() => onAction('apply', run, { packages: selected.size === total ? null : [...selected], pauseUpdaters: pause, autoReboot })}>
                  {busy ? <Spinner size={14} /> : needsApproval
                    ? <><Lock size={14} /> {t('patching.rv.requestApproval', { sel: selected.size, total })}</>
                    : <>{t(selected.size === total ? 'patching.rv.applyAll' : 'patching.rv.applySelected', { sel: selected.size, total })}</>}
                </button>
              </div>
            </div>
          )}
          {needsApproval && canManage && <p className="text-xs text-gray-500 text-right">{t('patching.rv.saApproves')}</p>}
        </>
      )}

      {run.status === 'pending_approval' && (
        <div className="space-y-2">
          <div className="text-sm text-purple-200">
            {run.selected
              ? t('patching.rv.reqSome', { name: run.requested_by_name || t('patching.rv.operator'), sel: run.selected.length, total })
              : t('patching.rv.reqAll', { name: run.requested_by_name || t('patching.rv.operator'), total })}
            {run.pause_updaters ? t('patching.rv.pausedNote') : ''}
            {run.auto_reboot && <span className="text-yellow-300">{t('patching.rv.withReboot')}</span>}
          </div>
          {run.selected && (
            <div className="text-xs text-gray-400 max-h-24 overflow-y-auto">
              {(run.packages || []).filter(p => run.selected.includes(keyOf(p))).map(p => p.name).join(', ')}
            </div>
          )}
          <div className="flex justify-end gap-2">
            {canManage && <button className="btn btn-secondary" disabled={busy} onClick={() => onAction('cancel', run)}>{isSuperadmin ? t('patching.rb.reject') : t('patching.rv.cancelRequest')}</button>}
            {isSuperadmin && <button className="btn btn-primary" disabled={busy} onClick={() => onAction('approve', run)}>{busy ? <Spinner size={14} /> : t('patching.rv.approveRun')}</button>}
          </div>
        </div>
      )}

      {run.status === 'running' && (
        <div className="text-xs text-gray-400">{t('patching.rv.runningNote')}{run.auto_reboot ? t('patching.rv.runningReboot') : ''}</div>
      )}
      {['running', 'completed', 'failed'].includes(run.status) && <Console text={output} live={run.status === 'running' || run.reboot_status === 'rebooting'} />}
      {['check_failed'].includes(run.status) && run.check_output && <Console text={run.check_output} />}
    </div>
  );
}

function ServerPanel({ server, eff, tenantId, onClose, canManage, isSuperadmin, onPolicySaved }) {
  const { t: tr } = useTranslation();   // I18N_V1 (tr: 't' se ovde koristi kao ime promenljive)
  const [tab, setTab] = useState('current');
  const [run, setRun] = useState(null);
  const [history, setHistory] = useState([]);
  const [viewRun, setViewRun] = useState(null);
  const [liveText, setLiveText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const runIdRef = useRef(null);

  const loadRun = useCallback(async (rid) => {
    if (!rid) { setRun(null); return; }
    try {
      const { data } = await api.get(`/tenants/${tenantId}/patching/runs/${rid}`);
      runIdRef.current = data.id;
      setRun(data);
      if (data.status !== 'running' && data.reboot_status !== 'rebooting') setLiveText(data.apply_output || '');
      else setLiveText(t => (t && t.length > (data.apply_output || '').length ? t : (data.apply_output || '')));
    } catch {}
  }, [tenantId]);

  const loadHistory = useCallback(async () => {
    try {
      const { data } = await api.get(`/tenants/${tenantId}/patching/runs`, { params: { serverId: server.id, limit: 30 } });
      setHistory(data);
    } catch {}
  }, [tenantId, server.id]);

  useEffect(() => { loadRun(server.run_id); loadHistory(); }, [server.id]); // eslint-disable-line

  useEffect(() => {
    const u1 = ws.on('patch_run', d => {
      if (d.server_id !== server.id) return;
      if (d.id === runIdRef.current || ['checking', 'running'].includes(d.status) || d.reboot_status === 'rebooting' || runIdRef.current == null) loadRun(d.id);
      loadHistory();
    });
    const u2 = ws.on('patch_output', d => {
      if (d.runId === runIdRef.current) setLiveText(t => t + d.chunk);
    });
    return () => { u1(); u2(); };
  }, [server.id, loadRun, loadHistory]);

  const act = async (kind, r, body) => {
    setBusy(true); setErr('');
    try {
      if (kind === 'check') {
        const { data } = await api.post(`/tenants/${tenantId}/patching/servers/${server.id}/check`);
        setLiveText(''); await loadRun(data.runId);
      } else if (kind === 'apply') {
        setLiveText('');
        await api.post(`/tenants/${tenantId}/patching/runs/${r.id}/apply`, body);
        await loadRun(r.id);
      } else {
        await api.post(`/tenants/${tenantId}/patching/runs/${r.id}/${kind}`);
        await loadRun(r.id);
      }
      loadHistory();
    } catch (e) {
      setErr(e.response?.data?.detail || tr('common.error'));
    } finally { setBusy(false); }
  };

  const active = run && ['checking', 'running'].includes(run.status);
  return (
    <Modal open onClose={onClose} size="xl" title={tr('patching.panel.title', { name: server.name })}>
      <div className="space-y-4">
        {err && <Alert type="error" message={err} onClose={() => setErr('')} />}
        <div className="flex items-center justify-between border-b border-gray-800">
          <div className="flex gap-1">
            {[['current', tr('patching.panel.current')], ['history', tr('patching.panel.history', { count: history.length })], ...(eff ? [['policy', tr('patching.panel.policy')]] : [])].map(([k, l]) => (
              <button key={k} onClick={() => { setTab(k); setViewRun(null); }}
                className={`px-3 py-2 text-sm border-b-2 -mb-px ${tab === k ? 'border-brand-500 text-gray-100' : 'border-transparent text-gray-500 hover:text-gray-300'}`}>{l}</button>
            ))}
          </div>
          {canManage && (
            <button className="btn btn-secondary py-1.5 mb-1.5" disabled={busy || active} onClick={() => act('check')}>
              <RefreshCw size={14} className={run?.status === 'checking' ? 'animate-spin' : ''} /> {run ? tr('patching.panel.recheck') : tr('patching.panel.check')}
            </button>
          )}
        </div>

        {tab === 'current' && (
          !run ? <div className="text-sm text-gray-500 py-6 text-center">{tr('patching.panel.notChecked')} {canManage && tr('patching.panel.clickCheck')}</div>
            : run.status === 'checking' ? <div className="flex items-center justify-center gap-2 text-sm text-blue-300 py-8"><Loader2 size={16} className="animate-spin" /> {tr('patching.panel.checking')}</div>
            : run.status === 'cancelled' ? <div className="text-sm text-gray-500 py-6 text-center">{tr('patching.panel.discarded')} {canManage && tr('patching.panel.startNew')}</div>
            : <RunView key={run.id} run={run} server={server} liveText={liveText} onAction={act} busy={busy} canManage={canManage} isSuperadmin={isSuperadmin} />
        )}

        {tab === 'policy' && eff && (
          <ServerPolicyTab tenantId={tenantId} eff={eff} canManage={canManage} onSaved={onPolicySaved} />
        )}

        {tab === 'history' && !viewRun && (
          <div className="border border-gray-800 rounded-lg overflow-hidden">
            <table className="w-full text-xs">
              <thead className="bg-gray-900 text-gray-500 text-left">
                <tr><th className="p-2">{tr('patching.panel.hTime')}</th><th className="p-2">{tr('patching.panel.hStatus')}</th><th className="p-2">{tr('patching.panel.hPackages')}</th><th className="p-2">{tr('patching.panel.hWho')}</th><th className="p-2">{tr('patching.panel.hReboot')}</th></tr>
              </thead>
              <tbody>
                {history.map(h => (
                  <tr key={h.id} className="border-t border-gray-800/60 hover:bg-gray-800/40 cursor-pointer"
                    onClick={async () => { const { data } = await api.get(`/tenants/${tenantId}/patching/runs/${h.id}`); setViewRun(data); }}>
                    <td className="p-2 text-gray-300">{fmtTime(h.started_at || h.created_at)}</td>
                    <td className="p-2">{runLabel(tr, h.status)}</td>
                    <td className="p-2 text-gray-400">{h.selected ? `${h.selected.length}/${(h.packages || []).length}` : (h.packages || []).length}</td>
                    <td className="p-2 text-gray-400">{h.approved_by_name || h.requested_by_name || h.checked_by_name || '—'}</td>
                    <td className="p-2">{h.reboot_required ? <RotateCcw size={12} className="text-yellow-400" /> : ''}</td>
                  </tr>
                ))}
                {history.length === 0 && <tr><td colSpan={5} className="p-3 text-center text-gray-500">{tr('patching.panel.noHistory')}</td></tr>}
              </tbody>
            </table>
          </div>
        )}
        {tab === 'history' && viewRun && (
          <div className="space-y-3">
            <button className="text-xs text-blue-400 hover:underline" onClick={() => setViewRun(null)}>{tr('patching.panel.backToHistory')}</button>
            <RunView key={viewRun.id} run={{ ...viewRun, status: ['available', 'pending_approval'].includes(viewRun.status) && viewRun.id !== run?.id ? 'cancelled' : viewRun.status }}
              server={server} liveText={viewRun.apply_output || ''} onAction={act} busy={busy} canManage={false} isSuperadmin={false} />
          </div>
        )}
      </div>
    </Modal>
  );
}

// COLRESIZE_V3: podrazumevane sirine glavne liste; 'sched' se prelama (granica = naslov)
const PATCH_COL_ORDER = ['name', 'state', 'reboot', 'sched', 'checked', 'patched', COL_SPACER, 'actions'];
const PATCH_COL_WIDTHS = { name: 260, state: 180, reboot: 130, sched: 220, checked: 150, patched: 170, actions: 70 };

export default function Patching() {
  const { activeTenant, hasPerm, user } = useAuthStore();
  const tenantId = activeTenant?.id;
  const canManage = hasPerm('perm_servers_manage');
  const isSuperadmin = user?.role === 'superadmin';
  const { t } = useTranslation();   // I18N_V1
  const [servers, setServers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [openId, setOpenId] = useState(null);
  const [msg, setMsg] = useState(null);
  const [checkingAll, setCheckingAll] = useState(false);
  const [pageTab, setPageTab] = useState('servers');   // PATCHING_SCHED_V1
  const [eff, setEff] = useState({});
  const timer = useRef(null);

  const load = useCallback(async () => {
    if (!tenantId) return;
    try {
      const [{ data }, e] = await Promise.all([
        api.get(`/tenants/${tenantId}/patching/servers`),
        api.get(`/tenants/${tenantId}/patching/effective`).catch(() => ({ data: [] })),
      ]);
      setServers(data);
      setEff(Object.fromEntries(e.data.map(x => [x.server_id, x])));
    } catch {}
    setLoading(false);
  }, [tenantId]);

  useEffect(() => { setLoading(true); load(); }, [load]);
  useEffect(() => {
    const u = ws.on('patch_run', () => { clearTimeout(timer.current); timer.current = setTimeout(load, 400); });
    return () => { u(); clearTimeout(timer.current); };
  }, [load]);

  const checkAll = async () => {
    setCheckingAll(true); setMsg(null);
    try {
      const { data } = await api.post(`/tenants/${tenantId}/patching/check-all`, {});
      setMsg({ type: 'info', text: t('patching.checkStarted', { count: data.started }) });
      load();
    } catch (e) { setMsg({ type: 'error', text: e.response?.data?.detail || t('common.error') }); }
    setCheckingAll(false);
  };
  const checkOne = async (s) => {
    try { await api.post(`/tenants/${tenantId}/patching/servers/${s.id}/check`); load(); }
    catch (e) { setMsg({ type: 'error', text: e.response?.data?.detail || t('common.error') }); }
  };

  const filtered = useMemo(() => servers.filter(s => !q || [s.name, s.ip_address, s.os_name].filter(Boolean)
    .some(v => v.toLowerCase().includes(q.toLowerCase()))), [servers, q]);
  const pending = servers.filter(s => s.run_status === 'pending_approval' || s.reboot_status === 'pending_approval');
  const totals = useMemo(() => ({
    updates: servers.filter(s => s.run_status === 'available').length,
    security: servers.filter(s => s.run_status === 'available' && s.security_count > 0).length,
    reboot: servers.filter(s => s.reboot_required).length,
  }), [servers]);
  const openServer = servers.find(s => s.id === openId);

  if (!tenantId) return <div className="text-gray-500 text-sm p-4">{t('common.selectTenant')}</div>;
  // COLRESIZE_V3: rucno podesavanje kolona (ostatak uzima prazna kolona ispred akcija)
  const colw = useColumnWidths('patching', PATCH_COL_WIDTHS, { filler: COL_SPACER, fixed: ['actions'], deps: [filtered, eff] });
  if (loading) return <Spinner />;

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center sticky top-0 z-10 py-2 page-bar">
        <div>
          <h1 className="text-xl font-semibold">Patching</h1>
          <p className="text-sm text-gray-500">
            {t('patching.summary', { count: totals.updates })}{totals.security ? t('patching.withSecurity', { count: totals.security }) : ''}{totals.reboot ? t('patching.needReboot', { count: totals.reboot }) : ''}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-500" />
            <input className="input pl-8 py-1.5 text-sm w-48 glass" placeholder={t('common.search')} value={q} onChange={e => setQ(e.target.value)} />
          </div>
          <ColumnsResetButton colw={colw} />
          {canManage && servers.length > 0 && (
            <button className="btn btn-primary whitespace-nowrap" onClick={checkAll} disabled={checkingAll}>
              {checkingAll ? <Spinner size={14} /> : <RefreshCw size={15} />} {t('patching.checkAll')}
            </button>
          )}
        </div>
      </div>

      <div className="flex gap-1 border-b border-gray-800">
        {[['servers', t('patching.servers')], ['runs', t('patching.runs')]].map(([k, l]) => (
          <button key={k} onClick={() => setPageTab(k)}
            className={`px-3 py-2 text-sm border-b-2 -mb-px ${pageTab === k ? 'border-brand-500 text-gray-100' : 'border-transparent text-gray-500 hover:text-gray-300'}`}>{l}</button>
        ))}
        {/* SCHED_UNIFIED_V1: politike se prave u Operacije -> Zakazivanje */}
        <Link to="/schedules?category=patch" className="ml-auto self-center text-xs text-brand-400 hover:underline flex items-center gap-1">
          <CalendarClock size={13} /> {t('patching.schedLink')}
        </Link>
      </div>
      {pageTab === 'runs' && <RunsTab tenantId={tenantId} />}
      {pageTab === 'servers' && <>
      {msg && <Alert type={msg.type} message={msg.text} onClose={() => setMsg(null)} />}
      {isSuperadmin && pending.length > 0 && (
        <div className="flex items-center gap-2 border border-purple-800 bg-purple-950/40 rounded-lg p-3 text-sm text-purple-200">
          <ShieldAlert size={16} /> {t('patching.awaitingYou')} {pending.map((s, i) => (
            <button key={s.id} className="underline hover:text-white" onClick={() => setOpenId(s.id)}>{s.name}{i < pending.length - 1 ? ',' : ''}</button>
          ))}
        </div>
      )}

      {servers.length === 0 ? (
        <Empty icon={PackageCheck} title={t('patching.emptyTitle')} subtitle={t('patching.emptySubtitle')} />
      ) : (
        <div className="card p-0 overflow-hidden"><div className="overflow-x-auto" ref={colw.rootRef}>
          <table className="w-full text-sm table-fixed" style={{ minWidth: colw.tableMinWidth }}>
            <colgroup>{PATCH_COL_ORDER.map(k => <col key={k} style={{ width: colw.width(k) }} />)}</colgroup>
            <thead>
              <tr className="border-b border-gray-800">
                <ResizeTh colw={colw} k="name">{t('patching.col.server')}</ResizeTh><ResizeTh colw={colw} k="state">{t('patching.col.state')}</ResizeTh><ResizeTh colw={colw} k="reboot">{t('patching.col.reboot')}</ResizeTh>
                <ResizeTh colw={colw} k="sched">{t('patching.col.sched')}</ResizeTh>
                <ResizeTh colw={colw} k="checked">{t('patching.col.checked')}</ResizeTh><ResizeTh colw={colw} k="patched">{t('patching.col.patched')}</ResizeTh><th /><ResizeTh colw={colw} k="actions" />
              </tr>
            </thead>
            <tbody>
              {filtered.map(s => (
                <tr key={s.id} className="border-b border-gray-800/50 hover:bg-gray-800/50 cursor-pointer" onClick={() => setOpenId(s.id)}>
                  <td className="py-2.5 px-3">
                    <div data-cw="name" className="flex items-center gap-1.5 text-gray-200 w-max">{s.name}
                      {s.patch_require_approval && <Lock size={11} className="text-purple-400" title={t('patching.approvalLock')} />}
                    </div>
                    <div className="text-xs text-gray-500">{s.ip_address} · {s.os_family ? OS_LABEL[s.os_family] : (s.os_name || s.os_type)}</div>
                  </td>
                  <td className="py-2.5 px-3"><div data-cw="state" className="w-max"><StatusCell s={s} /></div></td>
                  <td className="py-2.5 px-3"><div data-cw="reboot" className="w-max">{
                    s.reboot_status === 'rebooting' ? <span className="flex items-center gap-1 text-blue-300 text-xs"><Loader2 size={12} className="animate-spin" />{t('patching.reboot.rebooting')}</span>
                    : s.reboot_status === 'pending_approval' ? <span className="flex items-center gap-1 text-purple-300 text-xs"><Clock size={12} />{t('patching.reboot.pending')}</span>
                    : s.reboot_required ? <span className="flex items-center gap-1 text-yellow-400 text-xs"><RotateCcw size={12} />{t('patching.reboot.needed')}</span>
                    : s.reboot_status === 'failed' ? <span className="text-red-400 text-xs">{t('patching.reboot.failed')}</span>
                    : <span className="text-gray-600 text-xs">—</span>}</div></td>
                  <td className="py-2.5 px-3 text-xs">{(() => {
                    const e = eff[s.id];
                    if (!e) return <span className="text-gray-600">—</span>;
                    if (e.scope === 'off') return <span className="text-gray-500">{t('patching.sched.off')}</span>;
                    const n = e.schedules[0];
                    if (!n) return <span className="text-gray-600">{e.scope === 'own' ? t('patching.sched.ownNone') : t('patching.sched.none')}</span>;
                    return (
                      <div title={e.schedules.map(x => `${x.name}: ${ACTION_LABEL[x.action]}`).join('\n')}>
                        <span className={n.blocked ? 'text-purple-300' : n.action === 'check_only' ? 'text-gray-300' : 'text-green-400'}>
                          {n.name}{n.blocked ? t('patching.sched.checkOnly') : ''}{e.scope === 'own' ? ' *' : ''}
                        </span>
                        <div className="text-gray-500">{relTime(n.next)}{e.schedules.length > 1 ? ` · +${e.schedules.length - 1}` : ''}</div>
                      </div>
                    );
                  })()}</td>
                  <td className="py-2.5 px-3 text-xs text-gray-400"><div data-cw="checked" className="w-max">{fmtTime(s.check_done_at)}</div></td>
                  <td className="py-2.5 px-3 text-xs text-gray-400"><div data-cw="patched" className="w-max">{fmtTime(s.last_patched_at)}</div></td>
                  <td />
                  <td className="py-2.5 px-3 text-right" onClick={e => e.stopPropagation()}>
                    {canManage && (
                      <button className="btn-ghost py-1 px-2 text-xs" title={t('patching.checkUpdates')}
                        disabled={['checking', 'running'].includes(s.run_status)} onClick={() => checkOne(s)}>
                        <RefreshCw size={13} className={s.run_status === 'checking' ? 'animate-spin' : ''} />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div></div>
      )}

      </>}

      {openServer && <ServerPanel server={openServer} eff={eff[openServer.id]} tenantId={tenantId} onClose={() => { setOpenId(null); load(); }}
        canManage={canManage} isSuperadmin={isSuperadmin} onPolicySaved={load} />}
    </div>
  );
}
