// src/pages/schedules/Schedules.jsx -- SCHED_UNIFIED_V1 (3.12.2026)
// Objedinjeno zakazivanje (Operacije -> Zakazivanje): jedna lista i jedna forma za sve kategorije.
// Zamenjuje "Zakazano" za skripte i tab "Zakazano" na stranici Patching.
import React, { useState, useEffect, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Plus, Trash2, Edit, Play, CalendarClock, PauseCircle, PlayCircle, Search, ShieldAlert, List, CalendarDays } from 'lucide-react';
import clsx from 'clsx';
import api from '../../services/api';
import useAuthStore from '../../store/authStore';
import { Modal, ConfirmDialog, Alert, Spinner, Empty, Table, Select } from '../../components/ui';
import ScheduleBuilder from '../../components/ScheduleBuilder';
import HelpBox from '../../components/HelpBox';
import ScheduleCalendar from './ScheduleCalendar';
import { defaultState, toSchedule, describeSchedule, relTime, fmtWhen } from '../../utils/scheduleText';

export const CATEGORIES = {
  script: { label: 'Skripte',  badge: 'badge-blue',   manage: 'perm_scripts_manage', run: 'perm_scripts_run' },
  patch:  { label: 'Patching', badge: 'badge-orange', manage: 'perm_servers_manage', run: 'perm_servers_manage' },
};
const ACTION_LABEL = { check_only: 'Samo provera', auto_security: 'Primeni bezbednosna', auto_all: 'Primeni sva' };
const LAST = {
  done: ['uspešno', 'text-green-500'], failed: ['greška', 'text-red-500'],
  running: ['u toku', 'text-yellow-500'], cancelled: ['otkazano', 'text-gray-400'],
};

function toLocalInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function subline(s) {
  if (s.category === 'script') {
    const srv = s.server_names.length > 3 ? `${s.server_names.length} servera` : s.server_names.join(', ');
    return `${s.script_name || '—'} · ${srv || 'nema servera'}`;
  }
  return `${ACTION_LABEL[s.action]}${s.auto_reboot ? ' + restart' : ''} · ${s.server_id ? `samo ${s.server_name}` : 'svi serveri tenanta'} · do ${s.duration_min} min`;
}

function ScheduleForm({ tenantId, schedule, presetCategory, allowed, scripts, servers, patchServers, isSuperadmin, onSave, onClose }) {
  const isEdit = !!schedule?.id;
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
  const [serverId, setServerId] = useState(schedule?.server_id || '');
  const [autoReboot, setAutoReboot] = useState(schedule?.auto_reboot ?? false);
  const [pauseUpdaters, setPauseUpdaters] = useState(schedule?.pause_updaters ?? false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const applies = action !== 'check_only';
  const approvalServers = patchServers.filter(s => s.patch_require_approval && (!serverId || s.id === serverId));
  const toggleServer = (id) => setSelected(prev => {
    const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n;
  });

  const handleSave = async () => {
    const w = toSchedule(when);
    if (!name.trim()) { setError('Naziv je obavezan'); return; }
    if (w.error) { setError(w.error); return; }
    if (category === 'script' && !scriptId) { setError('Odaberi skriptu'); return; }
    if (category === 'script' && !selected.size) { setError('Odaberi bar jedan server'); return; }
    setSaving(true); setError('');
    const payload = {
      category, name, cronExpression: w.cron, runOnceAt: w.runOnceAt, active, notifyOnFailure, notifyAlways,
      scriptId: scriptId || null, serverIds: [...selected],
      serverId: serverId || null, action, durationMin: parseInt(duration, 10) || 0,
      maxParallel: parseInt(maxParallel, 10) || 1, autoReboot, pauseUpdaters,
    };
    try {
      if (isEdit) await api.put(`/tenants/${tenantId}/schedules/${schedule.id}`, payload);
      else        await api.post(`/tenants/${tenantId}/schedules`, payload);
      onSave();
    } catch (err) {
      const d = err.response?.data?.detail;
      setError(Array.isArray(d) ? d[0]?.msg : (d || 'Greška pri čuvanju'));
    } finally { setSaving(false); }
  };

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
              <label className="label">Kategorija *</label>
              <Select className="input" value={category} disabled={isEdit} onChange={e => setCategory(e.target.value)}>
                {(isEdit ? [category] : allowed).map(c => <option key={c} value={c}>{CATEGORIES[c].label}</option>)}
              </Select>
            </div>
            <div>
              <label className="label">Naziv *</label>
              <input className="input" value={name} onChange={e => setName(e.target.value)}
                placeholder={category === 'patch' ? 'npr. Noćno ažuriranje' : 'npr. Noćni apt update'} />
            </div>
          </div>
          <div>
            <label className="label">Raspored *</label>
            <ScheduleBuilder tenantId={tenantId} value={when} onChange={setWhen} />
          </div>
        </div>

        {/* desno: deo kategorije */}
        <div className="space-y-4">
          {category === 'script' ? (
            <>
              <div>
                <label className="label">Skripta *</label>
                <Select className="input" value={scriptId} onChange={e => setScriptId(e.target.value)}>
                  <option value="">— Odaberi skriptu —</option>
                  {scripts.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                </Select>
              </div>
              <div>
                <label className="label">Serveri * ({selected.size} odabrano)</label>
                <div className="max-h-64 overflow-y-auto space-y-1 border border-gray-800 rounded-lg p-2">
                  {servers.length === 0 && <p className="text-xs text-gray-600 p-2">Nema servera u ovom tenantu</p>}
                  {servers.map(s => (
                    <label key={s.id}
                      className={clsx('flex items-center gap-2 px-2 py-1.5 rounded-md cursor-pointer transition-colors',
                        selected.has(s.id) ? 'bg-brand-900/40 border border-brand-700' : 'bg-gray-800/50 border border-transparent hover:bg-gray-800')}>
                      <input type="checkbox" className="accent-brand-500" checked={selected.has(s.id)} onChange={() => toggleServer(s.id)} />
                      <span className="text-sm text-gray-300">{s.name}</span>
                      <span className="text-xs text-gray-600">{s.ip_address}</span>
                    </label>
                  ))}
                </div>
              </div>
            </>
          ) : (
            <>
              <div>
                <label className="label">Šta radi *</label>
                <Select className="input" value={action} onChange={e => setAction(e.target.value)}>
                  <option value="check_only">Samo provera (ništa ne menja)</option>
                  <option value="auto_security">Primeni bezbednosna ažuriranja</option>
                  <option value="auto_all">Primeni sva ažuriranja</option>
                </Select>
              </div>
              <div>
                <label className="label">Obuhvat *</label>
                <Select className="input" value={serverId} onChange={e => setServerId(e.target.value)}>
                  <option value="">Svi serveri tenanta (osim onih sa sopstvenom politikom)</option>
                  {patchServers.map(s => <option key={s.id} value={s.id}>Samo: {s.name}</option>)}
                </Select>
                {serverId && <p className="text-xs text-gray-500 mt-1">Politika servera zamenjuje sve politike tenanta za taj server, dok je aktivna.</p>}
                <HelpBox topic="patchScope" className="mt-2" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="label">Trajanje (max, min) *</label>
                  <input className="input" type="number" min={15} max={1440} value={duration} onChange={e => setDuration(e.target.value)} />
                </div>
                <div>
                  <label className="label">Paralelno servera</label>
                  <input className="input" type="number" min={1} max={20} value={maxParallel} onChange={e => setMaxParallel(e.target.value)} disabled={!!serverId} />
                </div>
              </div>
              <p className="text-xs text-gray-600 -mt-2">Primena ne počinje ako do kraja trajanja ostaje manje od 30 min; restart posle isteka se ne radi. Zakazane i pokrenute skripte na serveru imaju prednost.</p>
              <div className="space-y-2">
                {check(autoReboot, setAutoReboot, 'Restartuj server ako je potrebno (u okviru trajanja)', !applies)}
                {check(pauseUpdaters, setPauseUpdaters, 'Pauziraj automatske updatere tokom ažuriranja (Debian/Ubuntu)', !applies)}
              </div>
              {applies && approvalServers.length > 0 && (
                <div className={clsx('flex items-start gap-2 text-xs', isSuperadmin ? 'text-gray-400' : 'text-purple-300')}>
                  <ShieldAlert size={14} className="mt-0.5 flex-shrink-0" />
                  {isSuperadmin
                    ? `Čuvanjem odobravaš automatsku primenu i na serverima gde je potrebno odobrenje (${approvalServers.map(s => s.name).join(', ')}).`
                    : `Na serverima gde primenu odobrava superadmin (${approvalServers.map(s => s.name).join(', ')}) ova politika će raditi samo proveru dok je ne sačuva superadmin.`}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      <div className="border-t border-gray-800 pt-3 grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="space-y-2">
          {check(active, setActive, 'Aktivno (odmah počinje da se izvršava po rasporedu)')}
        </div>
        <div className="space-y-2">
          <p className="text-xs font-medium text-gray-500 uppercase tracking-wider mb-1">Email obaveštenja za ovo zakazivanje</p>
          {check(notifyOnFailure, setNotifyOnFailure, category === 'patch' ? 'Pošalji alarm ako nešto ne uspe ili bude preskočeno' : 'Pošalji alarm ako izvršavanje ne uspe')}
          {check(notifyAlways, setNotifyAlways, 'Uvek pošalji izveštaj (i kada uspe)')}
          <p className="text-xs text-gray-600">Zahteva da su email alarmi uključeni i primaoci podešeni na stranici "Alarmi".</p>
        </div>
      </div>

      <div className="flex justify-end gap-2 pt-2">
        <button className="btn-secondary" onClick={onClose}>Otkaži</button>
        <button className="btn-primary" onClick={handleSave} disabled={saving}>
          {saving ? <Spinner size={14} /> : (isEdit ? 'Sačuvaj izmene' : 'Zakaži')}
        </button>
      </div>
    </div>
  );
}

export default function Schedules() {
  const { activeTenant, hasPerm, user } = useAuthStore();
  const tenantId = activeTenant?.id;
  const isSuperadmin = user?.role === 'superadmin';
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
    try { await api.post(`/tenants/${tenantId}/schedules/${s.id}/toggle`); load(); } catch (e) { err(e, 'Greška'); }
  };
  const handleRunNow = async (s) => {
    setRunning(s.id);
    try {
      await api.post(`/tenants/${tenantId}/schedules/${s.id}/run-now`);
      setMsg({ type: 'info', text: s.category === 'patch'
        ? `„${s.name}“ je pokrenut — rezultat u Patching → Izvršavanja.`
        : `„${s.name}“ je pokrenut — rezultat u Operacije → Izvršavanje.` });
      load();
    } catch (e) { err(e, 'Greška pri pokretanju'); }
    finally { setRunning(null); }
  };
  const handleDelete = async (s) => {
    try { await api.delete(`/tenants/${tenantId}/schedules/${s.id}`); setDelConfirm(null); load(); }
    catch (e) { setDelConfirm(null); err(e, 'Greška pri brisanju'); }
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
          <h1 className="text-lg font-semibold text-gray-100 flex items-center gap-2"><CalendarClock size={18} /> Zakazivanje</h1>
          <p className="text-sm text-gray-500">
            {(q || statusFilter || catFilter) ? `${filtered.length} od ${list.length}` : list.length} rasporeda · skripte imaju prednost pred patchingom na istom serveru
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex rounded-lg border border-gray-800 overflow-hidden text-sm">
            {[['list', 'Lista', List], ['calendar', 'Kalendar', CalendarDays]].map(([k, l, I]) => (
              <button key={k} onClick={() => setMode(k)}
                className={clsx('px-3 py-1.5 flex items-center gap-1.5', mode === k ? 'bg-gray-800 text-gray-100' : 'text-gray-500 hover:text-gray-300')}>
                <I size={14} /> {l}
              </button>
            ))}
          </div>
          <div className="flex rounded-lg border border-gray-800 overflow-hidden text-sm">
            {[['', 'Sve'], ...Object.entries(CATEGORIES).map(([k, v]) => [k, v.label])].map(([k, l]) => (
              <button key={k || 'all'} onClick={() => setCat(k)}
                className={clsx('px-3 py-1.5', catFilter === k ? 'bg-gray-800 text-gray-100' : 'text-gray-500 hover:text-gray-300')}>{l}</button>
            ))}
          </div>
          {mode === 'list' && <>
          <Select className="input py-1.5 text-sm w-32 glass" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
            <option value="">Svi statusi</option><option value="active">Aktivni</option><option value="paused">Pauzirani</option>
          </Select>
          <div className="relative">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-500" />
            <input className="input pl-8 py-1.5 text-sm w-48 glass" placeholder="Pretraga..." value={searchQuery} onChange={e => setSearchQuery(e.target.value)} />
          </div>
          </>}
          {allowed.length > 0 && <button className="btn-primary" onClick={() => setModal('add')}><Plus size={16} /> Novo zakazivanje</button>}
        </div>
      </div>

      <HelpBox topic="schedules" />

      {msg && <Alert type={msg.type} message={msg.text} onClose={() => setMsg(null)} />}

      {mode === 'calendar' ? (
        <ScheduleCalendar tenantId={tenantId} category={catFilter} reloadKey={reloadKey}
          onEdit={(s) => setModal(s)} onRunNow={handleRunNow}
          canManage={(c) => hasPerm(CATEGORIES[c].manage)} canRun={(c) => hasPerm(CATEGORIES[c].run)} />
      ) : list.length === 0 ? (
        <Empty icon={CalendarClock} title="Nema zakazivanja"
          subtitle="Zakaži izvršavanje skripte ili patching po rasporedu"
          action={allowed.length > 0 && <button className="btn-primary" onClick={() => setModal('add')}><Plus size={14} /> Novo zakazivanje</button>} />
      ) : filtered.length === 0 ? (
        <div className="text-center text-sm text-gray-500 py-8">Nijedan raspored ne odgovara filteru.</div>
      ) : (
        <div className="card p-0 overflow-hidden">
          <Table
            resizeKey="schedules"
            defaultSort={{ key: 'name' }}
            columns={[
              { key: 'name', label: 'Naziv', render: s => (
                <div className="min-w-0">
                  <div className="font-medium text-gray-200">{s.name}</div>
                  <div className="text-xs text-gray-600 truncate max-w-md">{subline(s)}</div>
                </div>
              )},
              { key: 'category', label: 'Kategorija', sortValue: s => CATEGORIES[s.category].label, render: s => (
                <span className={CATEGORIES[s.category].badge}>{CATEGORIES[s.category].label}</span>
              )},
              { key: 'cron', label: 'Raspored', sortable: false, render: s => (
                <span className="text-xs text-gray-300" title={s.cron_expression || ''}>{describeSchedule(s.cron_expression, s.run_once_at)}</span>
              )},
              { key: 'active', label: 'Status', sortValue: s => (s.active ? 0 : 1), render: s => (
                <span className={s.active ? 'badge-green' : 'badge-gray'}>{s.active ? 'Aktivno' : 'Pauzirano'}</span>
              )},
              { key: 'next_run_at', label: 'Sledeće', render: s => (
                <div className="text-xs" title={s.next_run_at ? fmtWhen(s.next_run_at) : ''}>
                  <span className="text-gray-400">{s.active ? (relTime(s.next_run_at) || '—') : '—'}</span>
                </div>
              )},
              { key: 'last_run_at', label: 'Poslednje', render: s => (
                <div className="text-xs">
                  {s.last_run_at ? (
                    <>
                      <div className="text-gray-500" title={fmtWhen(s.last_run_at)}>{relTime(s.last_run_at)}</div>
                      {s.last_status && <span className={LAST[s.last_status]?.[1]}>{LAST[s.last_status]?.[0] || s.last_status}</span>}
                    </>
                  ) : <span className="text-gray-600">Nikad</span>}
                </div>
              )},
              { key: 'actions', label: '', sortable: false, render: s => {
                const canManage = hasPerm(CATEGORIES[s.category].manage);
                const canRun = hasPerm(CATEGORIES[s.category].run);
                return (
                  <div className="flex items-center gap-1 justify-end">
                    {canRun && (
                      <button className="btn-ghost py-1 px-2" onClick={() => handleRunNow(s)} disabled={running === s.id} title="Pokreni odmah">
                        {running === s.id ? <Spinner size={13} /> : <Play size={13} />}
                      </button>
                    )}
                    {canManage && (
                      <>
                        <button className="btn-ghost py-1 px-2" onClick={() => handleToggle(s)} title={s.active ? 'Pauziraj' : 'Aktiviraj'}>
                          {s.active ? <PauseCircle size={14} /> : <PlayCircle size={14} className="text-green-500" />}
                        </button>
                        <button className="btn-ghost py-1 px-2" onClick={() => setModal(s)} title="Uredi"><Edit size={13} /></button>
                        <button className="btn-ghost py-1 px-2 text-red-500 hover:text-red-400" onClick={() => setDelConfirm(s)} title="Obriši"><Trash2 size={13} /></button>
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
        title={modal === 'add' ? 'Novo zakazivanje' : `Uredi: ${modal?.name}`}>
        {modal && (
          <ScheduleForm tenantId={tenantId} schedule={modal === 'add' ? null : modal}
            presetCategory={allowed.includes(catFilter) ? catFilter : null} allowed={allowed}
            scripts={scripts} servers={servers} patchServers={patchServers} isSuperadmin={isSuperadmin}
            onSave={() => { setModal(null); load(); }} onClose={() => setModal(null)} />
        )}
      </Modal>

      <ConfirmDialog open={!!delConfirm} title="Obriši zakazivanje"
        message={`Da li si siguran da hoćeš da obrišeš "${delConfirm?.name}"?`} danger
        onConfirm={() => handleDelete(delConfirm)} onCancel={() => setDelConfirm(null)} />
    </div>
  );
}
