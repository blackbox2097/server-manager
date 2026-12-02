// src/pages/patching/PatchSchedule.jsx -- PATCHING_SCHED_V2 (2.12.2026)
// Zakazani patching -- isti obrazac kao "Zakazano" za skripte (pages/scripts/Schedules.jsx):
// lista (Naziv / Raspored / Status / Sledece / Poslednje / akcije) + modal forma sa cron presetima.
import React, { useState, useEffect, useCallback } from 'react';
import { Plus, Trash2, Edit, Play, CalendarClock, PauseCircle, PlayCircle, Search, ChevronDown, ChevronRight, ShieldAlert } from 'lucide-react';
import clsx from 'clsx';
import api from '../../services/api';
import { Modal, ConfirmDialog, Alert, Spinner, Empty, Table } from '../../components/ui';

export const ACTION_LABEL = { check_only: 'Samo provera', auto_security: 'Primeni bezbednosna', auto_all: 'Primeni sva' };

const CRON_PRESETS = [
  { label: 'Svaki dan u 06:00',             cron: '0 6 * * *' },
  { label: 'Svaki dan u 02:00',             cron: '0 2 * * *' },
  { label: 'Svake subote u 02:00',          cron: '0 2 * * 6' },
  { label: 'Svake nedelje u 03:00',         cron: '0 3 * * 0' },
  { label: 'Druga sreda u mesecu u 02:00',  cron: '0 2 2nd-wed * *' },
  { label: 'Poslednja subota u mesecu u 02:00', cron: '0 2 last-sat * *' },
  { label: 'Prvog u mesecu u 03:00',        cron: '0 3 1 * *' },
];

export function relTime(iso) {
  if (!iso) return null;
  const diff = new Date(iso).getTime() - Date.now();
  const mins = Math.round(Math.abs(diff) / 60000);
  const label = mins < 60 ? `${mins} min` : mins < 1440 ? `${Math.round(mins / 60)}h` : `${Math.round(mins / 1440)}d`;
  return diff >= 0 ? `za ${label}` : `pre ${label}`;
}

function PolicyForm({ tenantId, policy, servers, isSuperadmin, onSave, onClose }) {
  const isEdit = !!policy?.id;
  const [name,          setName]          = useState(policy?.name || '');
  const [action,        setAction]        = useState(policy?.action || 'check_only');
  const [cron,          setCron]          = useState(policy?.cron_expression || '0 2 * * 6');
  const [duration,      setDuration]      = useState(policy?.duration_min ?? 180);
  const [serverId,      setServerId]      = useState(policy?.server_id || '');
  const [autoReboot,    setAutoReboot]    = useState(policy?.auto_reboot ?? false);
  const [pauseUpdaters, setPauseUpdaters] = useState(policy?.pause_updaters ?? false);
  const [maxParallel,   setMaxParallel]   = useState(policy?.max_parallel ?? 2);
  const [active,        setActive]        = useState(policy?.active ?? true);
  const [notifyOnFailure, setNotifyOnFailure] = useState(policy?.notify_on_failure ?? true);
  const [notifyAlways,    setNotifyAlways]    = useState(policy?.notify_always ?? false);
  const [saving, setSaving] = useState(false);
  const [error,  setError]  = useState('');
  const applies = action !== 'check_only';
  const approvalServers = servers.filter(s => s.patch_require_approval && (!serverId || s.id === serverId));

  const handleSave = async () => {
    if (!name.trim()) { setError('Naziv je obavezan'); return; }
    if (!cron.trim()) { setError('Cron izraz je obavezan'); return; }
    setSaving(true); setError('');
    const payload = {
      name, action, cronExpression: cron, durationMin: parseInt(duration, 10) || 0,
      serverId: serverId || null, autoReboot, pauseUpdaters, maxParallel: parseInt(maxParallel, 10) || 1,
      notifyOnFailure, notifyAlways, active,
    };
    try {
      if (isEdit) await api.put(`/tenants/${tenantId}/patching/schedules/${policy.id}`, payload);
      else        await api.post(`/tenants/${tenantId}/patching/schedules`, payload);
      onSave();
    } catch (err) {
      const d = err.response?.data?.detail;
      setError(Array.isArray(d) ? d[0]?.msg : (d || 'Greška pri čuvanju'));
    } finally { setSaving(false); }
  };

  return (
    <div className="space-y-4">
      {error && <Alert type="error" message={error} />}

      <div>
        <label className="label">Naziv *</label>
        <input className="input" value={name} onChange={e => setName(e.target.value)} placeholder="npr. Noćno ažuriranje" />
      </div>

      <div>
        <label className="label">Šta radi *</label>
        <select className="input" value={action} onChange={e => setAction(e.target.value)}>
          <option value="check_only">Samo provera (ništa ne menja)</option>
          <option value="auto_security">Primeni bezbednosna ažuriranja</option>
          <option value="auto_all">Primeni sva ažuriranja</option>
        </select>
      </div>

      <div>
        <label className="label">Raspored (cron izraz) *</label>
        <div className="flex flex-wrap gap-1.5 mb-2">
          {CRON_PRESETS.map(p => (
            <button key={p.cron} type="button"
              className={clsx('text-xs px-2 py-1 rounded-md border transition-colors',
                cron === p.cron ? 'bg-brand-900/50 border-brand-700 text-brand-300' : 'bg-gray-800 border-gray-700 text-gray-400 hover:bg-gray-700')}
              onClick={() => setCron(p.cron)}>{p.label}</button>
          ))}
        </div>
        <input className="input font-mono text-sm" value={cron} onChange={e => setCron(e.target.value)} placeholder="0 2 * * 6" />
        <p className="text-xs text-gray-600 mt-1">
          Format: minut sat dan-u-mesecu mesec dan-u-nedelji (standardni cron). N-ti dan u mesecu: <span className="font-mono">2nd-wed</span>, <span className="font-mono">last-sat</span> u polju dana u mesecu.
        </p>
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

      <div>
        <label className="label">Obuhvat *</label>
        <select className="input" value={serverId} onChange={e => setServerId(e.target.value)}>
          <option value="">Svi serveri tenanta (osim onih sa sopstvenom politikom)</option>
          {servers.map(s => <option key={s.id} value={s.id}>Samo: {s.name}</option>)}
        </select>
        {serverId && <p className="text-xs text-gray-500 mt-1">Politika servera zamenjuje sve politike tenanta za taj server.</p>}
      </div>

      <div className="space-y-2">
        <label className={clsx('flex items-center gap-2 cursor-pointer', !applies && 'opacity-40')}>
          <input type="checkbox" className="accent-brand-500" disabled={!applies} checked={applies && autoReboot} onChange={e => setAutoReboot(e.target.checked)} />
          <span className="text-sm text-gray-300">Restartuj server ako je potrebno (u okviru trajanja)</span>
        </label>
        <label className={clsx('flex items-center gap-2 cursor-pointer', !applies && 'opacity-40')}>
          <input type="checkbox" className="accent-brand-500" disabled={!applies} checked={applies && pauseUpdaters} onChange={e => setPauseUpdaters(e.target.checked)} />
          <span className="text-sm text-gray-300">Pauziraj automatske updatere tokom ažuriranja (Debian/Ubuntu)</span>
        </label>
        <label className="flex items-center gap-2 cursor-pointer">
          <input type="checkbox" className="accent-brand-500" checked={active} onChange={e => setActive(e.target.checked)} />
          <span className="text-sm text-gray-300">Aktivno (odmah počinje da se izvršava po rasporedu)</span>
        </label>
      </div>

      {applies && approvalServers.length > 0 && (
        <div className={clsx('flex items-start gap-2 text-xs', isSuperadmin ? 'text-gray-400' : 'text-purple-300')}>
          <ShieldAlert size={14} className="mt-0.5 flex-shrink-0" />
          {isSuperadmin
            ? `Čuvanjem odobravaš automatsku primenu i na serverima gde je potrebno odobrenje (${approvalServers.map(s => s.name).join(', ')}).`
            : `Na serverima gde primenu odobrava superadmin (${approvalServers.map(s => s.name).join(', ')}) ova politika će raditi samo proveru dok je ne sačuva superadmin.`}
        </div>
      )}

      <div className="border-t border-gray-800 pt-3 space-y-2">
        <p className="text-xs font-medium text-gray-500 uppercase tracking-wider mb-1">Email obaveštenja za ovo zakazivanje</p>
        <label className="flex items-center gap-2 cursor-pointer">
          <input type="checkbox" className="accent-brand-500" checked={notifyOnFailure} onChange={e => setNotifyOnFailure(e.target.checked)} />
          <span className="text-sm text-gray-300">Pošalji alarm ako nešto ne uspe ili bude preskočeno</span>
        </label>
        <label className="flex items-center gap-2 cursor-pointer">
          <input type="checkbox" className="accent-brand-500" checked={notifyAlways} onChange={e => setNotifyAlways(e.target.checked)} />
          <span className="text-sm text-gray-300">Uvek pošalji izveštaj (i kada uspe)</span>
        </label>
        <p className="text-xs text-gray-600">Zahteva da su email alarmi uključeni i primaoci podešeni na stranici "Alarmi".</p>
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

export function ScheduleTab({ tenantId, servers, canManage, isSuperadmin, onChanged }) {
  const [list, setList] = useState(null);
  const [modal, setModal] = useState(null);       // null | 'add' | policy
  const [delConfirm, setDelConfirm] = useState(null);
  const [running, setRunning] = useState(null);
  const [msg, setMsg] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const load = useCallback(async () => {
    try { const { data } = await api.get(`/tenants/${tenantId}/patching/schedules`); setList(data); } catch { setList([]); }
  }, [tenantId]);
  useEffect(() => { load(); }, [load]);
  const changed = () => { load(); onChanged?.(); };

  const handleToggle = async (p) => {
    try { await api.post(`/tenants/${tenantId}/patching/schedules/${p.id}/toggle`); changed(); }
    catch (e) { setMsg({ type: 'error', text: e.response?.data?.detail || 'Greška' }); }
  };
  const handleRunNow = async (p) => {
    setRunning(p.id);
    try {
      await api.post(`/tenants/${tenantId}/patching/schedules/${p.id}/run-now`);
      setMsg({ type: 'info', text: `Politika „${p.name}“ je pokrenuta — rezultat u tabu Izvršavanja.` });
      changed();
    } catch (e) { setMsg({ type: 'error', text: e.response?.data?.detail || 'Greška pri pokretanju' }); }
    finally { setRunning(null); }
  };
  const handleDelete = async (p) => {
    try { await api.delete(`/tenants/${tenantId}/patching/schedules/${p.id}`); setDelConfirm(null); changed(); }
    catch (e) { setDelConfirm(null); setMsg({ type: 'error', text: e.response?.data?.detail || 'Greška pri brisanju' }); }
  };

  if (!list) return <div className="flex justify-center py-12"><Spinner size={28} className="text-brand-500" /></div>;
  const q = searchQuery.trim().toLowerCase();
  const filtered = list.filter(p => (!q || [p.name, p.cron_expression, p.server_name, ACTION_LABEL[p.action]].filter(Boolean)
    .some(v => String(v).toLowerCase().includes(q))) && (!statusFilter || (statusFilter === 'active' ? p.active : !p.active)));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-gray-500">{(q || statusFilter) ? `${filtered.length} od ${list.length}` : list.length} zakazanih politika · izvršavaju se redom, hronološki</p>
        <div className="flex items-center gap-2">
          <select className="input py-1.5 text-sm w-32 flex-shrink-0" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
            <option value="">Svi statusi</option><option value="active">Aktivni</option><option value="paused">Pauzirani</option>
          </select>
          <div className="relative">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-500" />
            <input className="input pl-8 py-1.5 text-sm w-48" placeholder="Pretraga..." value={searchQuery} onChange={e => setSearchQuery(e.target.value)} />
          </div>
          {canManage && <button className="btn-primary flex-shrink-0" onClick={() => setModal('add')}><Plus size={16} /> Novo zakazivanje</button>}
        </div>
      </div>

      {msg && <Alert type={msg.type} message={msg.text} onClose={() => setMsg(null)} />}

      {list.length === 0 ? (
        <Empty icon={CalendarClock} title="Nema zakazanog patchinga"
          subtitle="Zakaži automatsku proveru ili primenu ažuriranja po rasporedu"
          action={canManage && <button className="btn-primary" onClick={() => setModal('add')}><Plus size={14} /> Novo zakazivanje</button>} />
      ) : filtered.length === 0 ? (
        <div className="text-center text-sm text-gray-500 py-8">Nijedna politika ne odgovara pretrazi.</div>
      ) : (
        <div className="card p-0 overflow-hidden">
          <Table
            columns={[
              { key: 'name', label: 'Naziv', render: p => (
                <div>
                  <div className="font-medium text-gray-200">{p.name}</div>
                  <div className="text-xs text-gray-600">
                    {ACTION_LABEL[p.action]}{p.auto_reboot ? ' + restart' : ''} · {p.server_id ? `samo ${p.server_name}` : 'svi serveri tenanta'} · do {p.duration_min} min
                  </div>
                </div>
              )},
              { key: 'cron', label: 'Raspored', render: p => (
                <code className="text-xs text-gray-400 bg-gray-800 px-1.5 py-0.5 rounded">{p.cron_expression}</code>
              )},
              { key: 'status', label: 'Status', render: p => (
                <span className={p.active ? 'badge-green' : 'badge-gray'}>{p.active ? 'Aktivno' : 'Pauzirano'}</span>
              )},
              { key: 'next', label: 'Sledece pokretanje', render: p => (
                <span className="text-xs text-gray-500">{p.active ? (relTime(p.next_run_at) || '—') : '—'}</span>
              )},
              { key: 'last', label: 'Poslednje', render: p => (
                <div className="text-xs">
                  {p.last_run_at ? (
                    <>
                      <div className="text-gray-500">{relTime(p.last_run_at)}</div>
                      {p.last_status && (
                        <span className={p.last_status === 'done' ? 'text-green-500' : p.last_status === 'failed' ? 'text-red-500' : 'text-yellow-500'}>
                          {p.last_status}
                        </span>
                      )}
                    </>
                  ) : <span className="text-gray-600">Nikad</span>}
                </div>
              )},
              { key: 'actions', label: '', render: p => (
                <div className="flex items-center gap-1">
                  {canManage && (
                    <>
                      <button className="btn-ghost py-1 px-2" onClick={() => handleRunNow(p)} disabled={running === p.id} title="Pokreni odmah">
                        {running === p.id ? <Spinner size={13} /> : <Play size={13} />}
                      </button>
                      <button className="btn-ghost py-1 px-2" onClick={() => handleToggle(p)} title={p.active ? 'Pauziraj' : 'Aktiviraj'}>
                        {p.active ? <PauseCircle size={14} /> : <PlayCircle size={14} className="text-green-500" />}
                      </button>
                      <button className="btn-ghost py-1 px-2" onClick={() => setModal(p)} title="Uredi"><Edit size={13} /></button>
                      <button className="btn-ghost py-1 px-2 text-red-500 hover:text-red-400" onClick={() => setDelConfirm(p)} title="Obriši"><Trash2 size={13} /></button>
                    </>
                  )}
                </div>
              )},
            ]}
            rows={filtered}
          />
        </div>
      )}

      <Modal open={!!modal} onClose={() => setModal(null)} title={modal === 'add' ? 'Novo zakazivanje patchinga' : `Uredi: ${modal?.name}`}>
        {modal && (
          <PolicyForm tenantId={tenantId} policy={modal === 'add' ? null : modal} servers={servers} isSuperadmin={isSuperadmin}
            onSave={() => { setModal(null); changed(); }} onClose={() => setModal(null)} />
        )}
      </Modal>

      <ConfirmDialog open={!!delConfirm} title="Obriši zakazani patching"
        message={`Da li si siguran da hoćeš da obrišeš "${delConfirm?.name}"?`} danger
        onConfirm={() => handleDelete(delConfirm)} onCancel={() => setDelConfirm(null)} />
    </div>
  );
}

const RESULT = {
  updated: ['Ažurirano', 'text-green-400'], rebooted: ['Restartovan', 'text-green-400'], up_to_date: ['Ažurno', 'text-green-400'],
  checked: ['Provereno', 'text-yellow-300'], failed: ['Greška', 'text-red-400'], skipped: ['Preskočeno', 'text-gray-400'],
};

export function RunsTab({ tenantId }) {
  const [runs, setRuns] = useState(null);
  const [open, setOpen] = useState(null);
  const load = useCallback(() => api.get(`/tenants/${tenantId}/patching/schedule-runs`).then(r => setRuns(r.data)).catch(() => setRuns([])), [tenantId]);
  useEffect(() => { load(); const t = setInterval(load, 15000); return () => clearInterval(t); }, [load]);
  if (!runs) return <div className="flex justify-center py-12"><Spinner size={28} className="text-brand-500" /></div>;
  if (runs.length === 0) return <Empty icon={CalendarClock} title="Nema izvršavanja" subtitle="Ovde se pojavljuje rezultat svakog zakazanog patchinga" />;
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
              <span className="text-gray-200 w-40">{new Date(r.started_at || r.occurrence).toLocaleString('sr-Latn-RS', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
              <span className="text-gray-300 flex-1">{r.schedule_name}{r.server_name ? <span className="text-gray-500"> · {r.server_name}</span> : ''}{r.manual ? <span className="text-gray-500"> · ručno</span> : ''}</span>
              <span className="text-xs text-gray-400">
                {r.status === 'running' ? <span className="text-blue-300">u toku · </span> : r.status === 'queued' ? <span className="text-blue-300">čeka prethodno · </span>
                  : r.status === 'interrupted' ? <span className="text-red-400">prekinuto · </span> : r.status === 'skipped' ? <span className="text-gray-400">preskočeno · </span> : null}
                {sum.length} servera
                {c('updated') + c('rebooted') ? <span className="text-green-400"> · {c('updated') + c('rebooted')} ažurirano</span> : null}
                {c('checked') ? <span className="text-yellow-300"> · {c('checked')} ima ažuriranja</span> : null}
                {c('failed') ? <span className="text-red-400"> · {c('failed')} greška</span> : null}
                {c('skipped') ? <span className="text-gray-400"> · {c('skipped')} preskočeno</span> : null}
                {sum.some(x => x.rebootRequired) ? <span className="text-yellow-400"> · treba restart</span> : null}
              </span>
            </button>
            {isOpen && (
              <table className="w-full text-xs mb-2">
                <tbody>
                  {sum.map((x, i) => (
                    <tr key={i} className="border-t border-gray-800/40">
                      <td className="py-1.5 pl-10 pr-3 text-gray-300 w-56">{x.server}</td>
                      <td className={`py-1.5 px-3 w-28 ${RESULT[x.result]?.[1] || ''}`}>{RESULT[x.result]?.[0] || x.result}</td>
                      <td className="py-1.5 px-3 text-gray-400">{x.note}</td>
                    </tr>
                  ))}
                  {sum.length === 0 && <tr><td className="py-2 pl-10 text-gray-500">Nijedan server nije bio obuhvaćen.</td></tr>}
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
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const setOff = async (off) => {
    setSaving(true); setErr('');
    try { await api.put(`/tenants/${tenantId}/patching/servers/${eff.server_id}/automation`, { off }); onSaved?.(); }
    catch (e) { setErr(e.response?.data?.detail || 'Greška'); }
    setSaving(false);
  };
  return (
    <div className="space-y-4">
      {err && <Alert type="error" message={err} />}
      <div className="text-sm text-gray-300">
        {eff.scope === 'off' ? 'Automatski patching je isključen za ovaj server.'
          : eff.scope === 'own' ? 'Server ima sopstvene politike (politike tenanta se na njega ne primenjuju).'
          : 'Server prati politike tenanta.'}
      </div>
      {eff.scope !== 'off' && (
        eff.schedules.length === 0
          ? <p className="text-sm text-gray-500">Nijedna aktivna politika ne obuhvata ovaj server.</p>
          : (
            <div className="border border-gray-800 rounded-lg divide-y divide-gray-800">
              {eff.schedules.map(p => (
                <div key={p.id} className="flex items-center justify-between px-3 py-2 text-sm">
                  <div>
                    <div className="text-gray-200">{p.name}</div>
                    <div className="text-xs text-gray-500">{ACTION_LABEL[p.action]}{p.auto_reboot ? ' + restart' : ''}
                      {p.blocked && <span className="text-purple-300"> · ovde samo provera (politiku nije sačuvao superadmin)</span>}
                    </div>
                  </div>
                  <div className="text-xs text-gray-400">{relTime(p.next) || '—'}</div>
                </div>
              ))}
            </div>
          )
      )}
      <p className="text-xs text-gray-500">Politike se prave u tabu „Zakazano“ — za sve servere tenanta ili samo za jedan server (tada zamenjuju politike tenanta).</p>
      {canManage && (
        <label className="flex items-center gap-2 cursor-pointer">
          <input type="checkbox" className="accent-brand-500" disabled={saving} checked={eff.scope === 'off'} onChange={e => setOff(e.target.checked)} />
          <span className="text-sm text-gray-300">Bez automatskog patchinga za ovaj server</span>
        </label>
      )}
    </div>
  );
}
