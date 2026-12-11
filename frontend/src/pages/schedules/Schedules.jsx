// src/pages/schedules/Schedules.jsx -- SCHED_UNIFIED_V1 (3.12.2026)
// Objedinjeno zakazivanje (Operacije -> Zakazivanje): jedna lista i jedna forma za sve kategorije.
// Zamenjuje "Zakazano" za skripte i tab "Zakazano" na stranici Patching.
import React, { useState, useEffect, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Plus, Trash2, Edit, Copy, Play, CalendarClock, Search, ShieldAlert, List, CalendarDays } from 'lucide-react';   // RULE_COPY_V1
import clsx from 'clsx';
import api from '../../services/api';
import useAuthStore from '../../store/authStore';
import { Modal, ConfirmDialog, Alert, Spinner, Empty, Table, Select, copyName, Switch, OrderedPicker } from '../../components/ui';   // SWITCH_V1, ORDER_PICK_V1
import ScheduleBuilder from '../../components/ScheduleBuilder';
import HelpBox from '../../components/HelpBox';
import ScheduleCalendar from './ScheduleCalendar';
import { defaultState, toSchedule, describeSchedule, relTime, fmtWhen } from '../../utils/scheduleText';
import { useTranslation } from 'react-i18next';   // I18N_V1
import i18n from '../../i18n';

// I18N_V1: label je kljuc prevoda
export const CATEGORIES = {
  script: { label: 'schedule.cat.script', badge: 'badge-blue',   manage: 'perm_scripts_manage', run: 'perm_scripts_run' },
  patch:  { label: 'schedule.cat.patch',  badge: 'badge-orange', manage: 'perm_servers_manage', run: 'perm_servers_manage' },
};
const actionLabel = (a) => i18n.t(`schedule.action.${a}`);
const LAST = {
  done: ['schedule.last.done', 'text-green-500'], failed: ['schedule.last.failed', 'text-red-500'],
  running: ['schedule.last.running', 'text-yellow-500'], cancelled: ['schedule.last.cancelled', 'text-gray-400'],
};

function toLocalInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function subline(s) {
  const t = i18n.t.bind(i18n);   // I18N_V1
  if (s.category === 'script') {
    const srv = s.server_names.length > 3 ? t('schedule.sub.servers', { count: s.server_names.length }) : s.server_names.join(', ');
    return `${s.script_name || '—'} · ${srv || t('schedule.sub.noServers')}`;
  }
  // PATCH_MULTI_V1: politika servera = lista izabranih servera
  const n = s.server_names.length;
  const scope = n === 0 ? t('schedule.sub.allServers')
    : n > 3 ? t('schedule.sub.servers', { count: n }) : t('schedule.sub.only', { name: s.server_names.join(', ') });
  return `${actionLabel(s.action)}${s.auto_reboot ? ' + restart' : ''} · ${scope} · ${t('schedule.sub.upTo', { min: s.duration_min })}`;
}

function ScheduleForm({ tenantId, schedule, presetCategory, allowed, scripts, servers, patchServers, isSuperadmin, onSave, onClose }) {
  const isEdit = !!schedule?.id;
  const { t } = useTranslation();   // I18N_V1
  const [category, setCategory] = useState(schedule?.category || presetCategory || allowed[0]);
  const [name, setName] = useState(schedule?.name || '');
  const [when, setWhen] = useState(() => schedule?.run_once_at
    ? { ...defaultState(), mode: 'once', onceAt: toLocalInput(schedule.run_once_at) }
    : defaultState(schedule?.cron_expression || (category === 'patch' ? '0 2 * * 6' : '0 2 * * *')));
  const [active, setActive] = useState(schedule?.active ?? true);
  const [notifyOnFailure, setNotifyOnFailure] = useState(schedule?.notify_on_failure ?? true);
  const [notifyAlways, setNotifyAlways] = useState(schedule?.notify_always ?? false);
  // skripte
  const [scriptId, setScriptId] = useState(schedule?.script_id || '');
  const [selected, setSelected] = useState(new Set(schedule?.server_ids || []));
  // patching
  const [action, setAction] = useState(schedule?.action || 'check_only');
  const [duration, setDuration] = useState(schedule?.duration_min ?? 180);
  const [maxParallel, setMaxParallel] = useState(schedule?.max_parallel ?? 2);
  const [patchScope, setPatchScope] = useState(schedule?.category === 'patch' && schedule?.server_ids?.length ? 'servers' : 'tenant');
  const [autoReboot, setAutoReboot] = useState(schedule?.auto_reboot ?? false);
  const [pauseUpdaters, setPauseUpdaters] = useState(schedule?.pause_updaters ?? false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const applies = action !== 'check_only';
  const patchIds = new Set(patchServers.map(s => s.id));
  const patchSelected = [...selected].filter(id => patchIds.has(id));
  const ownScope = patchScope === 'servers';
  const approvalServers = patchServers.filter(s => s.patch_require_approval && (!ownScope || selected.has(s.id)));
  const toggleServer = (id) => setSelected(prev => {
    const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n;
  });

  const handleSave = async () => {
    const w = toSchedule(when);
    if (!name.trim()) { setError(t('schedule.form.nameRequired')); return; }
    if (w.error) { setError(w.error); return; }
    if (category === 'script' && !scriptId) { setError(t('schedule.form.chooseScript2')); return; }
    if (category === 'script' && !selected.size) { setError(t('schedule.form.chooseServer')); return; }
    if (category === 'patch' && ownScope && !patchSelected.length) { setError(t('schedule.form.chooseServer')); return; }
    setSaving(true); setError('');
    const payload = {
      category, name, cronExpression: w.cron, runOnceAt: w.runOnceAt, active, notifyOnFailure, notifyAlways,
      scriptId: scriptId || null,
      serverIds: category === 'script' ? [...selected] : (ownScope ? patchSelected : []),
      action, durationMin: parseInt(duration, 10) || 0,
      maxParallel: parseInt(maxParallel, 10) || 1, autoReboot, pauseUpdaters,
    };
    try {
      if (isEdit) await api.put(`/tenants/${tenantId}/schedules/${schedule.id}`, payload);
      else        await api.post(`/tenants/${tenantId}/schedules`, payload);
      onSave();
    } catch (err) {
      const d = err.response?.data?.detail;
      setError(Array.isArray(d) ? d[0]?.msg : (d || t('schedule.form.saveError')));
    } finally { setSaving(false); }
  };

  const serverList = (list) => (
    <div className="max-h-64 overflow-y-auto space-y-1 border border-gray-800 rounded-lg p-2">
      {list.length === 0 && <p className="text-xs text-gray-600 p-2">{t('schedule.form.noServers')}</p>}
      {list.map(s => (
        <label key={s.id}
          className={clsx('flex items-center gap-2 px-2 py-1.5 rounded-md cursor-pointer transition-colors',
            selected.has(s.id) ? 'bg-brand-900/40 border border-brand-700' : 'bg-gray-800/50 border border-transparent hover:bg-gray-800')}>
          <input type="checkbox" className="accent-brand-500" checked={selected.has(s.id)} onChange={() => toggleServer(s.id)} />
          <span className="text-sm text-gray-300">{s.name}</span>
          <span className="text-xs text-gray-600">{s.ip_address}</span>
        </label>
      ))}
    </div>
  );

  const check = (on, set, label, disabled = false) => (
    <label className={clsx('flex items-center gap-2 cursor-pointer', disabled && 'opacity-40')}>
      <input type="checkbox" className="accent-brand-500" disabled={disabled} checked={on && !disabled} onChange={e => set(e.target.checked)} />
      <span className="text-sm text-gray-300">{label}</span>
    </label>
  );

  return (
    <div className="space-y-4">
      {error && <Alert type="error" message={error} />}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* levo: zajednicki deo */}
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label">{t('schedule.form.category')}</label>
              <Select className="input" value={category} disabled={isEdit} onChange={e => setCategory(e.target.value)}>
                {(isEdit ? [category] : allowed).map(c => <option key={c} value={c}>{t(CATEGORIES[c].label)}</option>)}
              </Select>
            </div>
            <div>
              <label className="label">{t('schedule.form.name')}</label>
              <input className="input" value={name} onChange={e => setName(e.target.value)}
                placeholder={category === 'patch' ? t('schedule.form.namePhPatch') : t('schedule.form.namePhScript')} />
            </div>
          </div>
          <div>
            <label className="label">{t('schedule.form.schedule')}</label>
            <ScheduleBuilder tenantId={tenantId} value={when} onChange={setWhen} />
          </div>
        </div>

        {/* desno: deo kategorije */}
        <div className="space-y-4">
          {category === 'script' ? (
            <>
              <div>
                <label className="label">{t('schedule.form.script')}</label>
                <Select className="input" value={scriptId} onChange={e => setScriptId(e.target.value)}>
                  <option value="">{t('schedule.form.chooseScript')}</option>
                  {scripts.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                </Select>
              </div>
              <div>
                <label className="label">{t('schedule.form.servers', { count: selected.size })}</label>
                {serverList(servers)}
              </div>
            </>
          ) : (
            <>
              <div>
                <label className="label">{t('schedule.form.whatItDoes')}</label>
                <Select className="input" value={action} onChange={e => setAction(e.target.value)}>
                  <option value="check_only">{t('schedule.form.checkOnly')}</option>
                  <option value="auto_security">{t('schedule.form.applySecurity')}</option>
                  <option value="auto_all">{t('schedule.form.applyAll')}</option>
                </Select>
              </div>
              <div>
                <label className="label">{t('schedule.form.scope')}</label>
                <Select className="input" value={patchScope} onChange={e => setPatchScope(e.target.value)}>
                  <option value="tenant">{t('schedule.form.scopeAll')}</option>
                  <option value="servers">{t('schedule.form.scopeSelected')}</option>
                </Select>
                {ownScope && (
                  <div className="mt-2 space-y-1">
                    <p className="text-xs text-gray-500">{t('schedule.form.scopeSelectedN', { count: patchSelected.length })}</p>
                    {/* ORDER_PICK_V1: redosled izabranih servera = red cekanja (sa "paralelno N") */}
                    <OrderedPicker items={patchServers.map(s => ({ id: s.id, name: s.name, sub: s.ip_address }))}
                      value={patchSelected} onChange={ids => setSelected(new Set(ids))} emptyText={t('schedule.form.noServers')} />
                    {patchSelected.length > 1 && <p className="text-xs text-gray-500">{t('schedule.form.orderHint')}</p>}
                    <p className="text-xs text-gray-500">{t('schedule.form.scopeHint')}</p>
                  </div>
                )}
                <HelpBox topic="patchScope" className="mt-2" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="label">{t('schedule.form.duration')}</label>
                  <input className="input" type="number" min={15} max={1440} value={duration} onChange={e => setDuration(e.target.value)} />
                </div>
                <div>
                  <label className="label">{t('schedule.form.parallel')}</label>
                  <input className="input" type="number" min={1} max={20} value={maxParallel} onChange={e => setMaxParallel(e.target.value)} disabled={ownScope && patchSelected.length < 2} />
                </div>
              </div>
              <p className="text-xs text-gray-600 -mt-2">{t('schedule.form.durationHint')}</p>
              <div className="space-y-2">
                {check(autoReboot, setAutoReboot, t('schedule.form.autoReboot'), !applies)}
                {check(pauseUpdaters, setPauseUpdaters, t('schedule.form.pauseUpdaters'), !applies)}
              </div>
              {applies && approvalServers.length > 0 && (
                <div className={clsx('flex items-start gap-2 text-xs', isSuperadmin ? 'text-gray-400' : 'text-purple-300')}>
                  <ShieldAlert size={14} className="mt-0.5 flex-shrink-0" />
                  {isSuperadmin
                    ? t('schedule.form.approveSa', { list: approvalServers.map(s => s.name).join(', ') })
                    : t('schedule.form.approveOp', { list: approvalServers.map(s => s.name).join(', ') })}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      <div className="border-t border-gray-800 pt-3 grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="space-y-2">
          {check(active, setActive, t('schedule.form.active'))}
        </div>
        <div className="space-y-2">
          <p className="text-xs font-medium text-gray-500 uppercase tracking-wider mb-1">{t('schedule.form.emailTitle')}</p>
          {check(notifyOnFailure, setNotifyOnFailure, category === 'patch' ? t('schedule.form.notifyFailPatch') : t('schedule.form.notifyFailScript'))}
          {check(notifyAlways, setNotifyAlways, t('schedule.form.notifyAlways'))}
          <p className="text-xs text-gray-600">{t('schedule.form.emailHint')}</p>
        </div>
      </div>

      <div className="flex justify-end gap-2 pt-2">
        <button className="btn-secondary" onClick={onClose}>{t('common.cancel')}</button>
        <button className="btn-primary" onClick={handleSave} disabled={saving}>
          {saving ? <Spinner size={14} /> : (isEdit ? t('common.saveChanges') : t('schedule.form.submit'))}
        </button>
      </div>
    </div>
  );
}

export default function Schedules() {
  const { activeTenant, hasPerm, user } = useAuthStore();
  const tenantId = activeTenant?.id;
  const isSuperadmin = user?.role === 'superadmin';
  const { t } = useTranslation();   // I18N_V1
  const [params, setParams] = useSearchParams();
  const catFilter = CATEGORIES[params.get('category')] ? params.get('category') : '';
  const allowed = Object.keys(CATEGORIES).filter(c => hasPerm(CATEGORIES[c].manage));

  const [list, setList] = useState(null);
  const [scripts, setScripts] = useState([]);
  const [servers, setServers] = useState([]);
  const [patchServers, setPatchServers] = useState([]);
  const [modal, setModal] = useState(null);          // null | 'add' | schedule
  const [delConfirm, setDelConfirm] = useState(null);
  const [running, setRunning] = useState(null);
  const [msg, setMsg] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  // SCHED_CAL_V1: Lista | Kalendar
  const [mode, setMode] = useState(() => { try { return localStorage.getItem('sm-sched-mode') || 'list'; } catch { return 'list'; } });
  const [reloadKey, setReloadKey] = useState(0);
  useEffect(() => { try { localStorage.setItem('sm-sched-mode', mode); } catch {} }, [mode]);

  const load = useCallback(async () => {
    if (!tenantId) return;
    try { const { data } = await api.get(`/tenants/${tenantId}/schedules`); setList(data); } catch { setList([]); }
    setReloadKey(k => k + 1);
  }, [tenantId]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!tenantId) return;
    api.get(`/tenants/${tenantId}/scripts`).then(r => setScripts(r.data)).catch(() => {});
    api.get(`/tenants/${tenantId}/servers`).then(r => setServers(r.data)).catch(() => {});
    api.get(`/tenants/${tenantId}/patching/servers`).then(r => setPatchServers(r.data)).catch(() => {});
  }, [tenantId]);

  const err = (e, def) => setMsg({ type: 'error', text: e.response?.data?.detail || def });
  const handleToggle = async (s) => {
    try { await api.post(`/tenants/${tenantId}/schedules/${s.id}/toggle`); load(); } catch (e) { err(e, t('common.error')); }
  };
  const handleRunNow = async (s) => {
    setRunning(s.id);
    try {
      await api.post(`/tenants/${tenantId}/schedules/${s.id}/run-now`);
      setMsg({ type: 'info', text: s.category === 'patch'
        ? t('schedule.startedPatch', { name: s.name })
        : t('schedule.startedScript', { name: s.name }) });
      load();
    } catch (e) { err(e, t('schedule.startError')); }
    finally { setRunning(null); }
  };
  const handleDelete = async (s) => {
    try { await api.delete(`/tenants/${tenantId}/schedules/${s.id}`); setDelConfirm(null); load(); }
    catch (e) { setDelConfirm(null); err(e, t('common.deleteError')); }
  };
  const setCat = (c) => { const p = new URLSearchParams(params); c ? p.set('category', c) : p.delete('category'); setParams(p, { replace: true }); };

  if (!list) return <div className="flex justify-center py-12"><Spinner size={28} className="text-brand-500" /></div>;
  const q = searchQuery.trim().toLowerCase();
  const filtered = list.filter(s =>
    (!catFilter || s.category === catFilter) &&
    (!statusFilter || (statusFilter === 'active' ? s.active : !s.active)) &&
    (!q || [s.name, subline(s), describeSchedule(s.cron_expression, s.run_once_at), s.cron_expression]
      .filter(Boolean).some(v => String(v).toLowerCase().includes(q))));

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-lg font-semibold text-gray-100 flex items-center gap-2"><CalendarClock size={18} /> {t('schedule.title')}</h1>
          <p className="text-sm text-gray-500">
            {(q || statusFilter || catFilter) ? t('schedule.countFiltered', { shown: filtered.length, count: list.length }) : t('schedule.count', { count: list.length })}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex rounded-lg border border-gray-800 overflow-hidden text-sm">
            {[['list', t('schedule.list'), List], ['calendar', t('schedule.calendar'), CalendarDays]].map(([k, l, I]) => (
              <button key={k} onClick={() => setMode(k)}
                className={clsx('px-3 py-1.5 flex items-center gap-1.5', mode === k ? 'bg-gray-800 text-gray-100' : 'text-gray-500 hover:text-gray-300')}>
                <I size={14} /> {l}
              </button>
            ))}
          </div>
          <div className="flex rounded-lg border border-gray-800 overflow-hidden text-sm">
            {[['', t('schedule.all')], ...Object.entries(CATEGORIES).map(([k, v]) => [k, t(v.label)])].map(([k, l]) => (
              <button key={k || 'all'} onClick={() => setCat(k)}
                className={clsx('px-3 py-1.5', catFilter === k ? 'bg-gray-800 text-gray-100' : 'text-gray-500 hover:text-gray-300')}>{l}</button>
            ))}
          </div>
          {mode === 'list' && <>
          <Select className="input py-1.5 text-sm w-32 glass" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
            <option value="">{t('common.allStatuses')}</option><option value="active">{t('schedule.active')}</option><option value="paused">{t('schedule.paused')}</option>
          </Select>
          <div className="relative">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-500" />
            <input className="input pl-8 py-1.5 text-sm w-48 glass" placeholder={t('common.search')} value={searchQuery} onChange={e => setSearchQuery(e.target.value)} />
          </div>
          </>}
          {allowed.length > 0 && <button className="btn-primary" onClick={() => setModal('add')}><Plus size={16} /> {t('schedule.new')}</button>}
        </div>
      </div>

      <HelpBox topic="schedules" />

      {msg && <Alert type={msg.type} message={msg.text} onClose={() => setMsg(null)} />}

      {mode === 'calendar' ? (
        <ScheduleCalendar tenantId={tenantId} category={catFilter} reloadKey={reloadKey}
          onEdit={(s) => setModal(s)} onRunNow={handleRunNow}
          canManage={(c) => hasPerm(CATEGORIES[c].manage)} canRun={(c) => hasPerm(CATEGORIES[c].run)} />
      ) : list.length === 0 ? (
        <Empty icon={CalendarClock} title={t('schedule.emptyTitle')}
          subtitle={t('schedule.emptySubtitle')}
          action={allowed.length > 0 && <button className="btn-primary" onClick={() => setModal('add')}><Plus size={14} /> {t('schedule.new')}</button>} />
      ) : filtered.length === 0 ? (
        <div className="text-center text-sm text-gray-500 py-8">{t('schedule.noMatch')}</div>
      ) : (
        <div className="card p-0 overflow-hidden">
          <Table
            resizeKey="schedules"
            defaultSort={{ key: 'name' }}
            columns={[
              { key: 'name', label: t('schedule.col.name'), render: s => (
                <div className="min-w-0">
                  <div className="font-medium text-gray-200">{s.name}</div>
                  <div className="text-xs text-gray-600 truncate max-w-md">{subline(s)}</div>
                </div>
              )},
              { key: 'category', label: t('schedule.col.category'), sortValue: s => t(CATEGORIES[s.category].label), render: s => (
                <span className={CATEGORIES[s.category].badge}>{t(CATEGORIES[s.category].label)}</span>
              )},
              { key: 'cron', label: t('schedule.col.schedule'), sortable: false, render: s => (
                <span className="text-xs text-gray-300" title={s.cron_expression || ''}>{describeSchedule(s.cron_expression, s.run_once_at)}</span>
              )},
              { key: 'active', label: t('schedule.col.status'), sortValue: s => (s.active ? 0 : 1), render: s => (
                hasPerm(CATEGORIES[s.category].manage)
                  ? <Switch checked={s.active} onChange={() => handleToggle(s)}
                      title={s.active ? t('schedule.pause') : t('schedule.activate')}
                      label={s.active ? t('schedule.statusActive') : t('schedule.statusPaused')} />
                  : <span className={s.active ? 'badge-green' : 'badge-gray'}>{s.active ? t('schedule.statusActive') : t('schedule.statusPaused')}</span>
              )},
              { key: 'next_run_at', label: t('schedule.col.next'), render: s => (
                <div className="text-xs" title={s.next_run_at ? fmtWhen(s.next_run_at) : ''}>
                  <span className="text-gray-400">{s.active ? (relTime(s.next_run_at) || '—') : '—'}</span>
                </div>
              )},
              { key: 'last_run_at', label: t('schedule.col.last'), render: s => (
                <div className="text-xs">
                  {s.last_run_at ? (
                    <>
                      <div className="text-gray-500" title={fmtWhen(s.last_run_at)}>{relTime(s.last_run_at)}</div>
                      {s.last_status && <span className={LAST[s.last_status]?.[1]}>{LAST[s.last_status] ? t(LAST[s.last_status][0]) : s.last_status}</span>}
                    </>
                  ) : <span className="text-gray-600">{t('common.never')}</span>}
                </div>
              )},
              { key: 'actions', label: '', sortable: false, render: s => {
                const canManage = hasPerm(CATEGORIES[s.category].manage);
                const canRun = hasPerm(CATEGORIES[s.category].run);
                return (
                  <div className="flex items-center gap-1 justify-end">
                    {canRun && (
                      <button className="btn-ghost py-1 px-2" onClick={() => handleRunNow(s)} disabled={running === s.id} title={t('schedule.runNow')}>
                        {running === s.id ? <Spinner size={13} /> : <Play size={13} />}
                      </button>
                    )}
                    {canManage && (
                      <>
                        <button className="btn-ghost py-1 px-2" onClick={() => setModal(s)} title={t('common.edit')}><Edit size={13} /></button>
                        <button className="btn-ghost py-1 px-2" title={t('common.copy')}
                          onClick={() => setModal({ ...s, id: undefined, _copyOf: s.name, name: copyName(s.name, (list || []).map(x => x.name)) })}>
                          <Copy size={13} />
                        </button>
                        <button className="btn-ghost py-1 px-2 text-red-500 hover:text-red-400" onClick={() => setDelConfirm(s)} title={t('common.delete')}><Trash2 size={13} /></button>
                      </>
                    )}
                  </div>
                );
              }},
            ]}
            rows={filtered}
          />
        </div>
      )}

      <Modal open={!!modal} onClose={() => setModal(null)} size="xl"
        title={modal === 'add' ? t('schedule.new') : modal?._copyOf ? t('common.copyTitle', { name: modal._copyOf }) : t('common.editTitle', { name: modal?.name })}>
        {modal && (
          <ScheduleForm tenantId={tenantId} schedule={modal === 'add' ? null : modal}
            presetCategory={allowed.includes(catFilter) ? catFilter : null} allowed={allowed}
            scripts={scripts} servers={servers} patchServers={patchServers} isSuperadmin={isSuperadmin}
            onSave={() => { setModal(null); load(); }} onClose={() => setModal(null)} />
        )}
      </Modal>

      <ConfirmDialog open={!!delConfirm} title={t('schedule.deleteTitle')}
        message={t('schedule.deleteMsg', { name: delConfirm?.name })} danger
        onConfirm={() => handleDelete(delConfirm)} onCancel={() => setDelConfirm(null)} />
    </div>
  );
}
