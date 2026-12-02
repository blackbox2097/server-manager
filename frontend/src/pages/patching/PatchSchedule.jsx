// src/pages/patching/PatchSchedule.jsx -- PATCHING_SCHED_V1 (2.12.2026)
// Raspored: politika tenanta + prozori odrzavanja; Izvrsavanja prozora; politika po serveru.
import React, { useState, useEffect, useCallback } from 'react';
import { CalendarClock, Plus, Edit, Trash2, Star, ShieldAlert, ChevronDown, ChevronRight } from 'lucide-react';
import api from '../../services/api';
import { Modal, Alert, Spinner, ConfirmDialog } from '../../components/ui';

export const MODE_LABEL = {
  off: 'Isključeno', check_only: 'Samo provera',
  auto_security: 'Automatski: bezbednosna', auto_all: 'Automatski: sva',
};
const DAYS = [[1, 'Pon'], [2, 'Uto'], [3, 'Sre'], [4, 'Čet'], [5, 'Pet'], [6, 'Sub'], [7, 'Ned']];
const NTH = [[1, 'Prvi/prva'], [2, 'Drugi/druga'], [3, 'Treći/treća'], [4, 'Četvrti/četvrta'], [5, 'Poslednji/poslednja']];
const FULL_DAYS = [[1, 'ponedeljak'], [2, 'utorak'], [3, 'sreda'], [4, 'četvrtak'], [5, 'petak'], [6, 'subota'], [7, 'nedelja']];

export function fmtWhen(v) {
  if (!v) return '—';
  return new Date(v).toLocaleString('sr-Latn-RS', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function F({ label, children, hint }) {
  return (
    <div>
      <label className="label">{label}</label>
      {children}
      {hint && <p className="text-xs text-gray-500 mt-1">{hint}</p>}
    </div>
  );
}

function WindowForm({ initial, onSave, onClose }) {
  const [f, setF] = useState(() => initial ? {
    name: initial.name, recurrence: initial.recurrence, weekdays: initial.weekdays || [],
    monthWeek: initial.month_week || 2, monthWeekday: initial.month_weekday || 3,
    startTime: initial.start_time, durationMin: initial.duration_min, maxParallel: initial.max_parallel,
    isDefault: initial.is_default, active: initial.active,
  } : { name: '', recurrence: 'weekly', weekdays: [6], monthWeek: 2, monthWeekday: 3, startTime: '02:00', durationMin: 180, maxParallel: 2, isDefault: false, active: true });
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);
  const set = (k, v) => setF(p => ({ ...p, [k]: v }));
  const toggleDay = d => set('weekdays', f.weekdays.includes(d) ? f.weekdays.filter(x => x !== d) : [...f.weekdays, d]);
  const submit = async () => {
    setSaving(true); setErr('');
    try { await onSave({ ...f, durationMin: parseInt(f.durationMin, 10), maxParallel: parseInt(f.maxParallel, 10) }); }
    catch (e) { setErr(e.response?.data?.detail?.[0]?.msg || e.response?.data?.detail || 'Greška'); setSaving(false); }
  };
  return (
    <Modal open onClose={onClose} title={initial ? 'Izmena prozora održavanja' : 'Novi prozor održavanja'}>
      <div className="space-y-4">
        {err && <Alert type="error" message={String(err)} />}
        <F label="Naziv"><input className="input" value={f.name} onChange={e => set('name', e.target.value)} placeholder="npr. Subota noć" /></F>
        <F label="Ponavljanje">
          <div className="flex gap-2">
            {[['weekly', 'Nedeljno'], ['monthly', 'Mesečno']].map(([k, l]) => (
              <button key={k} type="button" onClick={() => set('recurrence', k)}
                className={`px-3 py-1.5 rounded-lg text-sm border ${f.recurrence === k ? 'border-brand-500 bg-brand-600/20 text-gray-100' : 'border-gray-700 text-gray-400'}`}>{l}</button>
            ))}
          </div>
        </F>
        {f.recurrence === 'weekly' ? (
          <F label="Dani">
            <div className="flex gap-1.5 flex-wrap">
              {DAYS.map(([d, l]) => (
                <button key={d} type="button" onClick={() => toggleDay(d)}
                  className={`w-11 py-1.5 rounded-lg text-sm border ${f.weekdays.includes(d) ? 'border-brand-500 bg-brand-600/20 text-gray-100' : 'border-gray-700 text-gray-500'}`}>{l}</button>
              ))}
            </div>
          </F>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            <F label="Koji"><select className="input" value={f.monthWeek} onChange={e => set('monthWeek', parseInt(e.target.value, 10))}>
              {NTH.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></F>
            <F label="Dan"><select className="input" value={f.monthWeekday} onChange={e => set('monthWeekday', parseInt(e.target.value, 10))}>
              {FULL_DAYS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></F>
          </div>
        )}
        <div className="grid grid-cols-3 gap-3">
          <F label="Početak"><input className="input" type="time" value={f.startTime} onChange={e => set('startTime', e.target.value)} /></F>
          <F label="Trajanje (min)"><input className="input" type="number" min={30} max={1440} value={f.durationMin} onChange={e => set('durationMin', e.target.value)} /></F>
          <F label="Paralelno servera"><input className="input" type="number" min={1} max={20} value={f.maxParallel} onChange={e => set('maxParallel', e.target.value)} /></F>
        </div>
        <p className="text-xs text-gray-500">Nova primena ne počinje ako do kraja prozora ostaje manje od 30 min; restart van prozora se ne radi (ostaje „treba restart“). Vreme je po satu servera aplikacije.</p>
        <div className="flex gap-5">
          <label className="flex items-center gap-2 text-sm text-gray-300"><input type="checkbox" checked={f.isDefault} onChange={e => set('isDefault', e.target.checked)} /> Podrazumevani prozor tenanta</label>
          <label className="flex items-center gap-2 text-sm text-gray-300"><input type="checkbox" checked={f.active} onChange={e => set('active', e.target.checked)} /> Aktivan</label>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button className="btn btn-secondary" onClick={onClose}>Otkaži</button>
          <button className="btn btn-primary" disabled={saving} onClick={submit}>{saving ? <Spinner size={14} /> : 'Sačuvaj'}</button>
        </div>
      </div>
    </Modal>
  );
}

export function ScheduleTab({ tenantId, canManage, isSuperadmin, onChanged }) {
  const [windows, setWindows] = useState([]);
  const [policy, setPolicy] = useState(null);
  const [form, setForm] = useState(null);
  const [edit, setEdit] = useState(null);
  const [del, setDel] = useState(null);
  const [msg, setMsg] = useState(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const [w, p] = await Promise.all([api.get(`/tenants/${tenantId}/patching/windows`), api.get(`/tenants/${tenantId}/patching/policy`)]);
    setWindows(w.data);
    setPolicy(p.data);
    setForm({ mode: p.data.mode, windowId: p.data.window_id || '', autoReboot: p.data.auto_reboot, pauseUpdaters: p.data.pause_updaters, dailyCheck: p.data.daily_check, dailyCheckTime: p.data.daily_check_time });
  }, [tenantId]);
  useEffect(() => { load(); }, [load]);

  const savePolicy = async () => {
    setSaving(true); setMsg(null);
    try {
      await api.put(`/tenants/${tenantId}/patching/policy`, { ...form, windowId: form.windowId || null });
      await load(); onChanged?.();
      setMsg({ type: 'success', text: 'Politika sačuvana.' });
    } catch (e) { setMsg({ type: 'error', text: e.response?.data?.detail || 'Greška' }); }
    setSaving(false);
  };
  const saveWindow = async (body) => {
    if (edit?.id) await api.put(`/tenants/${tenantId}/patching/windows/${edit.id}`, body);
    else await api.post(`/tenants/${tenantId}/patching/windows`, body);
    setEdit(null); await load(); onChanged?.();
  };
  const deleteWindow = async () => {
    await api.delete(`/tenants/${tenantId}/patching/windows/${del.id}`);
    setDel(null); await load(); onChanged?.();
  };

  if (!form) return <Spinner />;
  const def = windows.find(w => w.is_default);
  const auto = form.mode === 'auto_security' || form.mode === 'auto_all';
  return (
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
      <div className="card space-y-4">
        <div>
          <h2 className="font-medium text-gray-200">Politika tenanta</h2>
          <p className="text-xs text-gray-500">Važi za sve servere koji nemaju sopstvenu (podešava se u prozoru servera, tab „Politika“).</p>
        </div>
        {msg && <Alert type={msg.type} message={msg.text} onClose={() => setMsg(null)} />}
        <div className="grid grid-cols-2 gap-3">
          <F label="Režim">
            <select className="input" disabled={!canManage} value={form.mode} onChange={e => setForm(p => ({ ...p, mode: e.target.value }))}>
              {Object.entries(MODE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </F>
          <F label="Prozor održavanja">
            <select className="input" disabled={!canManage} value={form.windowId} onChange={e => setForm(p => ({ ...p, windowId: e.target.value }))}>
              <option value="">Podrazumevani{def ? ` (${def.name})` : ' — nije postavljen'}</option>
              {windows.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
            </select>
          </F>
        </div>
        <div className="space-y-2">
          <label className="flex items-center gap-2 text-sm text-gray-300"><input type="checkbox" disabled={!canManage || !auto} checked={form.autoReboot} onChange={e => setForm(p => ({ ...p, autoReboot: e.target.checked }))} /> Restartuj automatski ako je potrebno (u okviru prozora)</label>
          <label className="flex items-center gap-2 text-sm text-gray-300"><input type="checkbox" disabled={!canManage || !auto} checked={form.pauseUpdaters} onChange={e => setForm(p => ({ ...p, pauseUpdaters: e.target.checked }))} /> Pauziraj automatske updatere tokom ažuriranja (Debian/Ubuntu)</label>
          <div className="flex items-center gap-2 text-sm text-gray-300">
            <input type="checkbox" disabled={!canManage} checked={form.dailyCheck} onChange={e => setForm(p => ({ ...p, dailyCheck: e.target.checked }))} />
            Dnevna provera (bez primene) u
            <input className="input py-1 w-28" type="time" disabled={!canManage || !form.dailyCheck} value={form.dailyCheckTime} onChange={e => setForm(p => ({ ...p, dailyCheckTime: e.target.value }))} />
          </div>
        </div>
        {auto && !isSuperadmin && (
          <div className="flex items-start gap-2 text-xs text-purple-300"><ShieldAlert size={14} className="mt-0.5 flex-shrink-0" />
            Na serverima gde primenu odobrava superadmin, automatika važi samo ako politiku postavi superadmin — tamo će prozor raditi samo proveru.</div>
        )}
        {policy?.updated_by_name && (
          <p className="text-xs text-gray-500">Poslednja izmena: {policy.updated_by_name}{policy.set_by_superadmin ? ' (superadmin — važi i za servere sa odobrenjem)' : ''}</p>
        )}
        {canManage && <div className="flex justify-end"><button className="btn btn-primary" disabled={saving} onClick={savePolicy}>{saving ? <Spinner size={14} /> : 'Sačuvaj politiku'}</button></div>}
      </div>

      <div className="card space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="font-medium text-gray-200">Prozori održavanja</h2>
            <p className="text-xs text-gray-500">Propušten prozor (npr. aplikacija nije radila) se ne nadoknađuje.</p>
          </div>
          {canManage && <button className="btn btn-secondary py-1.5" onClick={() => setEdit({})}><Plus size={14} /> Novi</button>}
        </div>
        {windows.length === 0 && <p className="text-sm text-gray-500 py-4 text-center">Nema prozora. Bez prozora nema automatskog patchinga.</p>}
        {windows.map(w => (
          <div key={w.id} className={`border rounded-lg p-3 flex items-start justify-between gap-3 ${w.active ? 'border-gray-800' : 'border-gray-800/50 opacity-60'}`}>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-gray-200 text-sm font-medium">
                <CalendarClock size={14} className="text-brand-400" />{w.name}
                {w.is_default && <span className="flex items-center gap-0.5 text-xs text-yellow-400"><Star size={11} />podrazumevani</span>}
                {!w.active && <span className="text-xs text-gray-500">(neaktivan)</span>}
              </div>
              <div className="text-xs text-gray-400 mt-0.5">{w.description} · paralelno {w.max_parallel}</div>
              {w.active && <div className="text-xs text-gray-500 mt-0.5">Sledeći: {fmtWhen(w.next_occurrence)}</div>}
            </div>
            {canManage && (
              <div className="flex gap-1 flex-shrink-0">
                <button className="icon-btn" title="Izmeni" onClick={() => setEdit(w)}><Edit size={14} /></button>
                <button className="icon-btn text-red-400" title="Obriši" onClick={() => setDel(w)}><Trash2 size={14} /></button>
              </div>
            )}
          </div>
        ))}
      </div>

      {edit && <WindowForm initial={edit.id ? edit : null} onSave={saveWindow} onClose={() => setEdit(null)} />}
      <ConfirmDialog open={!!del} danger title="Brisanje prozora"
        message={`Obrisati prozor "${del?.name}"? Serveri i politika koji ga koriste prelaze na podrazumevani prozor.`}
        onCancel={() => setDel(null)} onConfirm={deleteWindow} />
    </div>
  );
}

const RESULT = {
  updated: ['Ažurirano', 'text-green-400'], rebooted: ['Restartovan', 'text-green-400'], up_to_date: ['Ažurno', 'text-green-400'],
  checked: ['Provereno', 'text-yellow-300'], failed: ['Greška', 'text-red-400'], skipped: ['Preskočeno', 'text-gray-400'],
};

export function WindowRunsTab({ tenantId }) {
  const [runs, setRuns] = useState(null);
  const [open, setOpen] = useState(null);
  useEffect(() => { api.get(`/tenants/${tenantId}/patching/window-runs`).then(r => setRuns(r.data)).catch(() => setRuns([])); }, [tenantId]);
  if (!runs) return <Spinner />;
  if (runs.length === 0) return <p className="text-sm text-gray-500 py-8 text-center">Nijedan prozor održavanja još nije izvršen.</p>;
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
              <span className="text-gray-200 w-40">{fmtWhen(r.started_at)}</span>
              <span className="text-gray-300 flex-1">{r.window_name}</span>
              <span className="text-xs text-gray-400">
                {r.status === 'running' ? <span className="text-blue-300">u toku</span> : r.status === 'interrupted' ? <span className="text-red-400">prekinut</span> : null}
                {' '}{sum.length} servera
                {c('updated') + c('rebooted') ? <span className="text-green-400"> · {c('updated') + c('rebooted')} ažurirano</span> : null}
                {c('failed') ? <span className="text-red-400"> · {c('failed')} greška</span> : null}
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
                  {sum.length === 0 && <tr><td className="py-2 pl-10 text-gray-500">Nijedan server nije bio u ovom prozoru.</td></tr>}
                </tbody>
              </table>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function ServerPolicyTab({ tenantId, eff, onSaved, canManage, isSuperadmin }) {
  const [windows, setWindows] = useState([]);
  const [f, setF] = useState({
    mode: eff.mode_inherited ? '' : eff.mode,
    windowId: eff.window_inherited ? '' : (eff.window_id || ''),
    autoReboot: eff.auto_reboot_inherited ? '' : String(eff.auto_reboot),
    pauseUpdaters: eff.pause_updaters_inherited ? '' : String(eff.pause_updaters),
  });
  const [msg, setMsg] = useState(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => { api.get(`/tenants/${tenantId}/patching/windows`).then(r => setWindows(r.data)).catch(() => {}); }, [tenantId]);
  const tri = v => (v === '' ? null : v === 'true');
  const save = async () => {
    setSaving(true); setMsg(null);
    try {
      await api.put(`/tenants/${tenantId}/patching/servers/${eff.server_id}/policy`, {
        mode: f.mode || null, windowId: f.windowId || null, autoReboot: tri(f.autoReboot), pauseUpdaters: tri(f.pauseUpdaters),
      });
      setMsg({ type: 'success', text: 'Sačuvano.' }); onSaved?.();
    } catch (e) { setMsg({ type: 'error', text: e.response?.data?.detail || 'Greška' }); }
    setSaving(false);
  };
  const inh = 'Nasledi od tenanta';
  return (
    <div className="space-y-4">
      {msg && <Alert type={msg.type} message={msg.text} onClose={() => setMsg(null)} />}
      <div className="text-sm text-gray-300">
        Trenutno važi: <b>{MODE_LABEL[eff.mode]}</b>{eff.window_name ? <> · prozor <b>{eff.window_name}</b></> : ' · nema prozora'}
        {eff.next_window && <span className="text-gray-400"> · sledeći {fmtWhen(eff.next_window)}</span>}
        {eff.auto_reboot && eff.mode.startsWith('auto') ? ' · uz automatski restart' : ''}
      </div>
      {eff.approval_blocked && (
        <Alert type="warning" message="Na ovom serveru primenu odobrava superadmin, a automatiku nije uključio superadmin — u prozoru se radi samo provera." />
      )}
      <div className="grid grid-cols-2 gap-3">
        <F label="Režim">
          <select className="input" disabled={!canManage} value={f.mode} onChange={e => setF(p => ({ ...p, mode: e.target.value }))}>
            <option value="">{inh}</option>
            {Object.entries(MODE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </F>
        <F label="Prozor održavanja">
          <select className="input" disabled={!canManage} value={f.windowId} onChange={e => setF(p => ({ ...p, windowId: e.target.value }))}>
            <option value="">{inh}</option>
            {windows.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
        </F>
        <F label="Automatski restart">
          <select className="input" disabled={!canManage} value={f.autoReboot} onChange={e => setF(p => ({ ...p, autoReboot: e.target.value }))}>
            <option value="">{inh}</option><option value="true">Da</option><option value="false">Ne</option>
          </select>
        </F>
        <F label="Pauziraj automatske updatere">
          <select className="input" disabled={!canManage} value={f.pauseUpdaters} onChange={e => setF(p => ({ ...p, pauseUpdaters: e.target.value }))}>
            <option value="">{inh}</option><option value="true">Da</option><option value="false">Ne</option>
          </select>
        </F>
      </div>
      {eff.require_approval && !isSuperadmin && (
        <p className="text-xs text-purple-300">Automatika na ovom serveru važi samo ako je postavi superadmin.</p>
      )}
      {canManage && <div className="flex justify-end"><button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? <Spinner size={14} /> : 'Sačuvaj'}</button></div>}
    </div>
  );
}
