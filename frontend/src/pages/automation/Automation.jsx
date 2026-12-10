// src/pages/automation/Automation.jsx
// AUTO_EVENTS_V1 (10.12.2026): pravila nad katalogom dogadjaja (backend services/events.py).
// AUTO_EVENTS_V2: izabrani resursi, "traje duze od N min", vremenski prozor, najduze cekanje na
// patching/skriptu, grupe pravila (kartice sa prekidacem).
// Dogadjaji, tipovi resursa i akcije dolaze sa API-ja (/automation/catalog) -- nov modul se
// pojavljuje ovde bez izmene forme; naziv: prevod automation.ev.<tip>, inace label iz kataloga.
import React, { useState, useEffect, useCallback } from 'react';
import { Plus, Edit, Copy, Trash2, Zap, History, Search, Activity, FolderPlus } from 'lucide-react';
import clsx from 'clsx';
import { Table, Modal, Alert, Spinner, Empty, ConfirmDialog, Select, copyName, Switch } from '../../components/ui';   // SWITCH_V1
import useAuthStore from '../../store/authStore';
import api from '../../services/api';
import { useTranslation } from 'react-i18next';   // I18N_V1
import i18n, { dateLocale } from '../../i18n';
import msgT from '../../utils/msgText';   // I18N_V1

// katalog (popunjava se pri ucitavanju stranice)
let CAT = { events: [], resources: [], actions: [], defaultMaxWait: 30 };
const evDef = (type) => CAT.events.find(e => e.type === type);
export const evLabel = (type) => i18n.t(`automation.ev.${type}`, { defaultValue: evDef(type)?.label || type || '—' });
const resLabel = (rt) => i18n.t(`automation.res.${rt}`, { defaultValue: CAT.resources.find(r => r.type === rt)?.label || rt });

// F mora biti VAN forme -- inace se re-kreira na svakom render-u
function F({ label, children }) {
  return <div><label className="label">{label}</label>{children}</div>;
}

// AUTO_EVENTS_FIX1: poziva se kao funkcija ({eventOptions()}) -- Select cita samo <option>/<optgroup> decu
function eventOptions() {
  return CAT.resources.map(r => {
    const evs = CAT.events.filter(e => e.resource === r.type);
    if (!evs.length) return null;
    return (
      <optgroup key={r.type} label={resLabel(r.type)}>
        {evs.map(e => <option key={e.type} value={e.type}>{evLabel(e.type)}</option>)}
      </optgroup>
    );
  });
}

function relTime(iso) {
  if (!iso) return null;
  const diff = (new Date(iso) - new Date()) / 60000;
  const mins = Math.abs(Math.round(diff));
  if (mins < 1) return i18n.t('automation.rel.now');
  const label =
    mins < 60 ? `${mins} min` :
    mins < 1440 ? `${Math.round(mins / 60)}h` :
    `${Math.round(mins / 1440)}d`;
  return i18n.t(diff >= 0 ? 'automation.rel.in' : 'automation.rel.ago', { v: label });
}

// payload za API iz sacuvanog pravila (prekidac Ukljuci/Iskljuci)
const cleanActions = (acts) => (acts || []).map(({ scriptName, runOnName, ...a }) => a);
const rulePayload = (r) => ({
  name: r.name, eventType: r.event_type, resourceIds: r.resource_ids || [], conditions: r.conditions || {},
  actions: cleanActions(r.actions), cooldownMinutes: r.cooldown_minutes, enabled: r.enabled, groupId: r.group_id || null,
});

const DAYS = [1, 2, 3, 4, 5, 6, 7];
export const windowText = (w) => {
  if (!w) return '';
  const d = w.days || [];
  const names = i18n.t('automation.days', { returnObjects: true }) || [];
  const days = d.length === 7 ? i18n.t('automation.everyDay')
    : d.join(',') === '1,2,3,4,5' ? `${names[0]}–${names[4]}`
    : d.map(x => names[x - 1]).join(', ');
  return `${days} ${w.from}–${w.to}`;
};

const RuleForm = React.memo(function RuleForm({ tenantId, rule, scripts, servers, groups, onSave, onClose }) {
  const isEdit = !!rule?.id;
  const { t } = useTranslation();   // I18N_V1
  const act = rule?.actions?.[0] || {};
  const c = rule?.conditions || {};
  const [form, setForm] = useState(() => ({
    name: rule?.name || '',
    eventType: rule?.event_type || 'server.status_offline',
    scope: rule?.resource_ids?.length ? 'selected' : 'all',
    threshold: c.threshold ?? 90,
    forMinutes: c.forMinutes ?? 0,
    useWindow: !!c.window,
    days: c.window?.days || [1, 2, 3, 4, 5],
    from: c.window?.from || '08:00',
    to: c.window?.to || '17:00',
    maxWait: c.maxWaitMinutes ?? CAT.defaultMaxWait ?? 30,
    scriptId: act.scriptId || (scripts[0]?.id || ''),
    runOn: act.runOn || 'event',
    cooldownMinutes: rule?.cooldown_minutes ?? 15,
    enabled: rule?.enabled ?? true,
    groupId: rule?.group_id || '',
  }));
  const [selected, setSelected] = useState(() => new Set(rule?.resource_ids || []));
  const [resources, setResources] = useState([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));
  const def = evDef(form.eventType);
  const rtype = def?.resource || 'server';
  const onServer = rtype === 'server';

  useEffect(() => {
    api.get(`/tenants/${tenantId}/automation/resources/${rtype}`).then(r => setResources(r.data)).catch(() => setResources([]));
  }, [tenantId, rtype]);

  const changeEvent = (type) => {
    const nt = evDef(type)?.resource || 'server';
    if (nt !== rtype) setSelected(new Set());
    setForm(f => ({ ...f, eventType: type, runOn: nt !== 'server' && f.runOn === 'event' ? '' : f.runOn }));
  };
  const toggle = (id) => setSelected(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const toggleDay = (d) => set('days', form.days.includes(d) ? form.days.filter(x => x !== d) : [...form.days, d].sort());
  const ids = [...selected].filter(id => resources.some(r => r.id === id));

  const handleSave = async () => {
    if (!form.name || !form.scriptId) { setError(t('automation.form.required')); return; }
    if (def?.value && (!form.threshold || form.threshold < 1 || form.threshold > 100)) {
      setError(t('automation.form.thresholdRange')); return;
    }
    if (form.scope === 'selected' && !ids.length) { setError(t('automation.form.chooseRes')); return; }
    if (form.useWindow && !form.days.length) { setError(t('automation.form.chooseDays')); return; }
    if (!form.runOn) { setError(t('automation.form.runOnRequired')); return; }
    setSaving(true); setError('');
    try {
      const conditions = { maxWaitMinutes: parseInt(form.maxWait, 10) || 30 };
      if (def?.value) conditions.threshold = form.threshold;
      if (def?.durable && form.forMinutes > 0) conditions.forMinutes = parseInt(form.forMinutes, 10);
      if (form.useWindow) conditions.window = { days: form.days, from: form.from, to: form.to };
      const payload = {
        name: form.name, eventType: form.eventType,
        resourceIds: form.scope === 'selected' ? ids : [],
        conditions,
        actions: [{ type: 'script', scriptId: form.scriptId, runOn: form.runOn }],
        cooldownMinutes: form.cooldownMinutes, enabled: form.enabled, groupId: form.groupId || null,
      };
      if (isEdit) await api.put(`/tenants/${tenantId}/automation-rules/${rule.id}`, payload);
      else        await api.post(`/tenants/${tenantId}/automation-rules`, payload);
      onSave();
    } catch (err) {
      setError(err.response?.data?.detail || t('automation.form.saveError'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      {error && <Alert type="error" message={error} />}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* levo: kada */}
        <div className="space-y-3">
          <F label={t('automation.form.name')}>
            <input className="input" value={form.name} onChange={e => set('name', e.target.value)} />
          </F>
          <F label={t('automation.form.event')}>
            <Select className="input" value={form.eventType} onChange={e => changeEvent(e.target.value)}>
              {eventOptions()}
            </Select>
          </F>
          <F label={t('automation.form.eventOnRes', { what: resLabel(rtype) })}>
            <Select className="input" value={form.scope} onChange={e => set('scope', e.target.value)}>
              <option value="all">{t('automation.form.allRes')}</option>
              <option value="selected">{t('automation.form.selectedRes')}</option>
            </Select>
            {form.scope === 'selected' && (
              <div className="mt-2 max-h-48 overflow-y-auto space-y-1 border border-gray-800 rounded-lg p-2">
                {resources.length === 0 && <p className="text-xs text-gray-600 p-2">{t('automation.form.noRes')}</p>}
                {resources.map(r => (
                  <label key={r.id}
                    className={clsx('flex items-center gap-2 px-2 py-1.5 rounded-md cursor-pointer transition-colors',
                      selected.has(r.id) ? 'bg-brand-900/40 border border-brand-700' : 'bg-gray-800/50 border border-transparent hover:bg-gray-800')}>
                    <input type="checkbox" className="accent-brand-500" checked={selected.has(r.id)} onChange={() => toggle(r.id)} />
                    <span className="text-sm text-gray-300">{r.name}</span>
                  </label>
                ))}
              </div>
            )}
          </F>
          <div className="grid grid-cols-2 gap-3">
            {def?.value && (
              <F label={t('automation.form.threshold')}>
                <input className="input" type="number" min="1" max="100" value={form.threshold}
                  onChange={e => set('threshold', parseInt(e.target.value) || 0)} />
              </F>
            )}
            {def?.durable && (
              <F label={t('automation.form.forMinutes')}>
                <input className="input" type="number" min="0" max="1440" value={form.forMinutes}
                  onChange={e => set('forMinutes', parseInt(e.target.value) || 0)} />
              </F>
            )}
          </div>
          {def?.durable && <p className="text-xs text-gray-600 -mt-1">{t('automation.form.forMinutesHint')}</p>}
          <div>
            <label className="flex items-center gap-2 text-sm text-gray-300 cursor-pointer">
              <input type="checkbox" className="accent-brand-500" checked={form.useWindow} onChange={e => set('useWindow', e.target.checked)} />
              {t('automation.form.window')}
            </label>
            {form.useWindow && (
              <div className="mt-2 space-y-2">
                <div className="flex gap-1 flex-wrap">
                  {DAYS.map(d => (
                    <button key={d} type="button" onClick={() => toggleDay(d)}
                      className={clsx('px-2 py-1 rounded text-xs', form.days.includes(d) ? 'bg-brand-600 text-white' : 'bg-gray-800 text-gray-400 hover:bg-gray-700')}>
                      {(t('automation.days', { returnObjects: true }) || [])[d - 1]}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-2">
                  <input type="time" className="input w-32" value={form.from} onChange={e => set('from', e.target.value || '00:00')} />
                  <span className="text-gray-500">–</span>
                  <input type="time" className="input w-32" value={form.to} onChange={e => set('to', e.target.value || '00:00')} />
                </div>
                <p className="text-xs text-gray-600">{t('automation.form.windowHint')}</p>
              </div>
            )}
          </div>
        </div>
        {/* desno: sta se radi */}
        <div className="space-y-3">
          <F label={t('automation.form.script')}>
            <Select className="input" value={form.scriptId} onChange={e => set('scriptId', e.target.value)}>
              <option value="">{t('automation.form.chooseScript')}</option>
              {scripts.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </F>
          {/* AUTOMATION_TARGET_V1: gde se skripta izvrsava */}
          <F label={t('automation.form.runOn')}>
            <Select className="input" value={form.runOn} onChange={e => set('runOn', e.target.value)}>
              {onServer
                ? <option value="event">{t('automation.form.eventServer')}</option>
                : <option value="">{t('automation.form.chooseServer')}</option>}
              {servers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
            <p className="text-xs text-gray-600 mt-1">
              {onServer ? t('automation.form.runOnHint') : t('automation.form.runOnHintRes')}
            </p>
          </F>
          <div className="grid grid-cols-2 gap-3">
            <F label={t('automation.form.maxWait')}>
              <input className="input" type="number" min="1" max="240" value={form.maxWait}
                onChange={e => set('maxWait', parseInt(e.target.value) || 0)} />
            </F>
            <F label={t('automation.form.cooldown')}>
              <input className="input" type="number" min="0" value={form.cooldownMinutes}
                onChange={e => set('cooldownMinutes', parseInt(e.target.value) || 0)} />
            </F>
          </div>
          <p className="text-xs text-gray-600 -mt-1">{t('automation.form.maxWaitHint')} {t('automation.form.cooldownHint')}</p>
          <F label={t('automation.form.group')}>
            <Select className="input" value={form.groupId} onChange={e => set('groupId', e.target.value)}>
              <option value="">{t('automation.noGroup')}</option>
              {groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
            </Select>
          </F>
          <label className="flex items-center gap-2 text-sm text-gray-300">
            <input type="checkbox" checked={form.enabled} onChange={e => set('enabled', e.target.checked)} />
            {t('automation.form.active')}
          </label>
        </div>
      </div>
      <div className="flex justify-end gap-2 pt-2 border-t border-gray-800">
        <button className="btn-secondary" onClick={onClose}>{t('common.cancel')}</button>
        <button className="btn-primary" onClick={handleSave} disabled={saving}>
          {saving ? <Spinner size={14} /> : (isEdit ? t('common.save') : t('automation.form.create'))}
        </button>
      </div>
    </div>
  );
});

function GroupForm({ tenantId, group, onSave, onClose }) {
  const { t } = useTranslation();
  const [name, setName] = useState(group?.name || '');
  const [color, setColor] = useState(group?.color || '#6366f1');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    if (!name.trim()) { setError(t('automation.group.nameRequired')); return; }
    setSaving(true); setError('');
    try {
      const body = { name, color, enabled: group?.enabled ?? true };
      if (group?.id) await api.put(`/tenants/${tenantId}/automation-groups/${group.id}`, body);
      else           await api.post(`/tenants/${tenantId}/automation-groups`, body);
      onSave();
    } catch (err) { setError(err.response?.data?.detail || t('automation.form.saveError')); }
    setSaving(false);
  };
  return (
    <div className="space-y-3">
      {error && <Alert type="error" message={error} />}
      <div className="flex gap-3 items-end">
        <div className="flex-1"><F label={t('automation.group.name')}>
          <input className="input" value={name} onChange={e => setName(e.target.value)} onKeyDown={e => e.key === 'Enter' && save()} />
        </F></div>
        <F label={t('automation.group.color')}>
          <input type="color" className="h-10 w-14 rounded-lg border border-gray-700 bg-gray-800 cursor-pointer px-1"
            value={color} onChange={e => setColor(e.target.value)} />
        </F>
      </div>
      <div className="flex justify-end gap-2 pt-2">
        <button className="btn-secondary" onClick={onClose}>{t('common.cancel')}</button>
        <button className="btn-primary" onClick={save} disabled={saving}>{saving ? <Spinner size={14} /> : t('common.save')}</button>
      </div>
    </div>
  );
}

const RESULT_CLS = {
  fired: 'badge-green', error: 'badge-red', running: 'badge-yellow', cooldown: 'badge-gray', condition: 'badge-gray',
  pending: 'badge-blue', waiting: 'badge-yellow', cancelled: 'badge-gray', skipped: 'badge-red', window: 'badge-gray',
  already: 'badge-gray',
};
// razlog uz ishod (AUTO_EVENTS_V2): dogadjaj iz kataloga, zauzetost ili kljuc
const reasonText = (r) => {
  const x = r.reason;
  if (!x) return '';
  if (evDef(x)) return evLabel(x);
  if (x.startsWith('script: ')) return i18n.t('automation.evt.reason.script', { name: msgT(x.slice(8)) });
  return i18n.t(`automation.evt.reason.${x}`, { defaultValue: msgT(x) });
};
const hm = (iso) => new Date(iso).toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit' });

function EventsTab({ tenantId, eventFilter, hasText }) {
  const { t } = useTranslation();
  const [rows, setRows] = useState(null);
  const load = useCallback(() => {
    api.get(`/tenants/${tenantId}/automation/events`, { params: { limit: 200 } })
      .then(r => setRows(r.data)).catch(() => setRows([]));
  }, [tenantId]);
  useEffect(() => { load(); const iv = setInterval(load, 15000); return () => clearInterval(iv); }, [load]);
  if (!rows) return <div className="flex justify-center py-12"><Spinner size={28} className="text-brand-500" /></div>;
  if (rows.length === 0) return <Empty icon={Activity} title={t('automation.evt.emptyTitle')} subtitle={t('automation.evt.emptySubtitle')} />;
  const shown = rows.filter(e => (!eventFilter || e.event_type === eventFilter) &&
    hasText([evLabel(e.event_type), e.resource_name, ...(e.results || []).map(r => r.ruleName)]));
  if (shown.length === 0) return <div className="text-center text-sm text-gray-500 py-8">{t('automation.noMatch')}</div>;
  return (
    <div className="card p-0 overflow-hidden">
      <Table
        resizeKey="automation-events"
        columns={[
          { key: 'time', label: t('automation.evt.col.time'), sortValue: e => e.occurred_at, render: e => (
            <span className="text-xs text-gray-400 whitespace-nowrap">
              {new Date(e.occurred_at).toLocaleString(dateLocale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })}
            </span>
          )},
          { key: 'event', label: t('automation.evt.col.event'), sortValue: e => evLabel(e.event_type), render: e => (
            <div>
              <div className="text-gray-200">{evLabel(e.event_type)}</div>
              {e.data?.value != null && <div className="text-xs text-gray-600">{t('automation.evt.value', { v: Math.round(e.data.value) })}</div>}
              {e.data?.container && <div className="text-xs text-gray-600">{e.data.container}</div>}
            </div>
          )},
          { key: 'resource', label: t('automation.evt.col.resource'), sortValue: e => e.resource_name || '', render: e => (
            <div className="text-xs">
              <div className="text-gray-300">{e.resource_name || '—'}</div>
              {e.resource_type && <div className="text-gray-600">{resLabel(e.resource_type)}</div>}
            </div>
          )},
          { key: 'rules', label: t('automation.evt.col.rules'), sortable: false, render: e => (
            (e.results || []).length === 0
              ? <span className="text-xs text-gray-600">{t('automation.evt.noRules')}</span>
              : <div className="flex flex-wrap gap-1">
                  {e.results.map(r => {
                    const err = (r.steps || []).find(s => !s.ok);
                    const title = err ? msgT(err.error || err.execStatus || '') : reasonText(r);
                    const extra = r.result === 'pending' && r.dueAt ? ` ${hm(r.dueAt)}`
                      : ['waiting', 'skipped', 'cancelled'].includes(r.result) && r.reason ? ` (${reasonText(r)})` : '';
                    return (
                      <span key={r.ruleId} className={RESULT_CLS[r.result] || 'badge-gray'} title={title}>
                        {r.ruleName}: {t(`automation.evt.result.${r.result}`, { defaultValue: r.result })}{extra}
                      </span>
                    );
                  })}
                </div>
          )},
        ]}
        rows={shown}
      />
    </div>
  );
}

export default function Automation() {
  const { activeTenant, hasPerm } = useAuthStore();
  const tenantId  = activeTenant?.id;
  const canManage = hasPerm('perm_scripts_manage');
  const { t } = useTranslation();   // I18N_V1

  const [tab,        setTab]        = useState('rules'); // 'rules' | 'events' | 'history'
  const [rules,       setRules]      = useState([]);
  const [scripts,     setScripts]    = useState([]);
  const [servers,     setServers]    = useState([]);
  const [history,     setHistory]    = useState([]);
  const [loading,     setLoading]    = useState(true);
  const [, setCatVer]                = useState(0);
  const [groups,      setGroups]     = useState([]);
  const [groupModal,  setGroupModal] = useState(null); // null | 'add' | group
  const [groupDel,    setGroupDel]   = useState(null);
  const [modal,       setModal]      = useState(null); // null | 'add' | rule
  const [delConfirm,  setDelConfirm] = useState(null);
  // sm_list_search
  const [searchQuery,   setSearchQuery]   = useState('');
  const [eventFilter,   setEventFilter]   = useState('');

  const fetchAll = useCallback(async () => {
    if (!tenantId) return;
    try {
      const [rulesRes, scriptRes, serverRes, catRes, grpRes] = await Promise.all([
        api.get(`/tenants/${tenantId}/automation-rules`),
        api.get(`/tenants/${tenantId}/scripts`),
        api.get(`/tenants/${tenantId}/servers`),
        api.get(`/tenants/${tenantId}/automation/catalog`),
        api.get(`/tenants/${tenantId}/automation-groups`),
      ]);
      setGroups(grpRes.data);
      CAT = catRes.data; setCatVer(v => v + 1);
      setRules(rulesRes.data);
      setScripts(scriptRes.data);
      setServers(serverRes.data);
    } catch {}
    setLoading(false);
  }, [tenantId]);

  const fetchHistory = useCallback(async () => {
    if (!tenantId) return;
    try {
      const res = await api.get(`/tenants/${tenantId}/automation-rules/history`);
      setHistory(res.data);
    } catch {}
  }, [tenantId]);

  useEffect(() => { fetchAll(); }, [fetchAll]);
  useEffect(() => { if (tab === 'history') fetchHistory(); }, [tab, fetchHistory]);

  const handleToggle = async (r) => {
    try {
      await api.put(`/tenants/${tenantId}/automation-rules/${r.id}`, { ...rulePayload(r), enabled: !r.enabled });
      fetchAll();
    } catch (err) {
      alert(err.response?.data?.detail || t('common.error'));
    }
  };

  const toggleGroup = async (g) => {
    try {
      await api.put(`/tenants/${tenantId}/automation-groups/${g.id}`, { name: g.name, color: g.color, enabled: !g.enabled });
      fetchAll();
    } catch (err) { alert(err.response?.data?.detail || t('common.error')); }
  };
  const deleteGroup = async (g) => {
    try { await api.delete(`/tenants/${tenantId}/automation-groups/${g.id}`); } catch (err) { alert(err.response?.data?.detail || t('common.deleteError')); }
    setGroupDel(null); fetchAll();
  };

  const handleDelete = async (r) => {
    try {
      await api.delete(`/tenants/${tenantId}/automation-rules/${r.id}`);
      setRules(prev => prev.filter(x => x.id !== r.id));
      setDelConfirm(null);
    } catch (err) {
      setDelConfirm(null);
      alert(err.response?.data?.detail || t('common.deleteError'));
    }
  };

  const scopeText = (r) => (r.resource_names?.length ? r.resource_names.join(', ') : t('automation.allOf', { what: resLabel(r.resource_type) }));
  const runOnText = (r) => {
    const a = r.actions?.[0];
    return !a || a.runOn === 'event' ? t('automation.eventServer') : (a.runOnName || '?');
  };
  const scriptText = (r) => r.actions?.map(a => a.scriptName).filter(Boolean).join(', ');

  const q = searchQuery.trim().toLowerCase();
  const hasText = (vals) => !q || vals.filter(Boolean).some(v => String(v).toLowerCase().includes(q));
  const filteredRules = rules.filter(r => (!eventFilter || r.event_type === eventFilter) &&
    hasText([r.name, scriptText(r), scopeText(r), runOnText(r), evLabel(r.event_type)]));
  const filteredHistory = history.filter(h => (!eventFilter || h.event_type === eventFilter) &&
    hasText([h.rule_name, h.script_name, h.status, h.event_type && evLabel(h.event_type)]));

  if (!tenantId) return <div className="text-gray-500 text-sm p-4">{t('common.selectTenant')}</div>;
  if (loading)   return <div className="flex justify-center py-12"><Spinner size={28} className="text-brand-500" /></div>;

  const tabBtn = (k, label) => (
    <button
      className={`px-3 py-2 text-sm ${tab === k ? 'text-brand-400 border-b-2 border-brand-400' : 'text-gray-500'}`}
      onClick={() => setTab(k)}>{label}</button>
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between sticky top-0 z-10 py-2 page-bar">
        <div>
          <h1 className="text-lg font-semibold text-gray-100">{t('automation.title')}</h1>
          <p className="text-sm text-gray-500">{(q || eventFilter) ? t('automation.countFiltered', { shown: filteredRules.length, count: rules.length, tenant: activeTenant?.name }) : t('automation.count', { count: rules.length, tenant: activeTenant?.name })}</p>
        </div>
        <div className="flex items-center gap-2">
          <Select className="input py-1.5 text-sm w-56 flex-shrink-0 glass" value={eventFilter} onChange={e => setEventFilter(e.target.value)}>
            <option value="">{t('automation.allTriggers')}</option>
            {eventOptions()}
          </Select>
          <div className="relative">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-500" />
            <input className="input pl-8 py-1.5 text-sm w-48 glass" placeholder={t('common.search')}
              value={searchQuery} onChange={e => setSearchQuery(e.target.value)} />
          </div>
          {tab === 'rules' && canManage && (
            <button className="btn-secondary flex-shrink-0" onClick={() => setGroupModal('add')}>
              <FolderPlus size={16} /> {t('automation.group.new')}
            </button>
          )}
          {tab === 'rules' && canManage && (
            <button className="btn-primary flex-shrink-0" onClick={() => setModal('add')} disabled={scripts.length === 0}>
              <Plus size={16} /> {t('automation.newRule')}
            </button>
          )}
        </div>
      </div>

      <div className="flex gap-1 border-b border-gray-800">
        {tabBtn('rules', t('automation.rules'))}
        {tabBtn('events', t('automation.events'))}
        {tabBtn('history', t('automation.history'))}
      </div>

      {tab === 'rules' && (
        <>
          {scripts.length === 0 && (
            <Alert type="info" message={t('automation.needScript')} />
          )}
          {rules.length === 0 ? (
            <Empty icon={Zap} title={t('automation.emptyTitle')}
              subtitle={t('automation.emptySubtitle')}
              action={canManage && scripts.length > 0 && (
                <button className="btn-primary" onClick={() => setModal('add')}>
                  <Plus size={14} /> {t('automation.newRule')}
                </button>
              )} />
          ) : filteredRules.length === 0 ? (
            <div className="text-center text-sm text-gray-500 py-8">{t('automation.noMatch')}</div>
          ) : (
            <div className="space-y-4">
              {[...groups, null].map(g => {
                const list = filteredRules.filter(r => (r.group_id || null) === (g?.id || null));
                if (!list.length && !(g && !q && !eventFilter)) return null;
                return (
                  <div key={g?.id || 'none'} className={clsx('card p-0 overflow-hidden', g && !g.enabled && 'opacity-60')}>
                    <div className="flex items-center gap-2 px-4 py-2.5 border-b border-gray-800">
                      <span className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ background: g?.color || '#4b5563' }} />
                      <span className="font-medium text-gray-200">{g ? g.name : t('automation.noGroup')}</span>
                      <span className="text-xs text-gray-500">{t('automation.group.count', { count: list.length })}</span>
                      {g && !canManage && !g.enabled && <span className="badge-gray">{t('automation.group.off')}</span>}
                      {g && canManage && (
                        <div className="ml-auto flex items-center gap-1">
                          <span className="mr-2"><Switch checked={g.enabled} onChange={() => toggleGroup(g)}
                            title={g.enabled ? t('automation.group.disable') : t('automation.group.enable')}
                            label={g.enabled ? t('automation.group.on') : t('automation.group.off')} /></span>
                          <button className="btn-ghost py-1 px-2" onClick={() => setGroupModal(g)} title={t('common.edit')}><Edit size={13} /></button>
                          <button className="btn-ghost py-1 px-2 text-red-500 hover:text-red-400" onClick={() => setGroupDel(g)} title={t('common.delete')}><Trash2 size={13} /></button>
                        </div>
                      )}
                    </div>
                    {list.length === 0 ? (
                      <div className="px-4 py-3 text-xs text-gray-600">{t('automation.group.empty')}</div>
                    ) : (
                    <Table
                      resizeKey="automation-rules"
                      columns={[
                  { key: 'name', label: t('automation.col.name'), render: r => (
                    <div>
                      <div className="font-medium text-gray-200">{r.name}</div>
                      <div className="text-xs text-gray-600">{scriptText(r)}</div>
                    </div>
                  )},
                  { key: 'trigger', label: t('automation.col.trigger'), sortValue: r => evLabel(r.event_type), render: r => (
                    <div className="text-xs">
                      <div className="text-gray-300">{evLabel(r.event_type)}</div>
                      {r.conditions?.threshold != null && <div className="text-gray-600">{t('automation.threshold', { v: r.conditions.threshold })}</div>}
                      {r.conditions?.forMinutes > 0 && <div className="text-gray-600">{t('automation.lasts', { min: r.conditions.forMinutes })}</div>}
                      {r.conditions?.window && <div className="text-gray-600">{windowText(r.conditions.window)}</div>}
                    </div>
                  )},
                  { key: 'server', label: t('automation.col.eventOn'), sortValue: r => scopeText(r), render: r => (
                    <span className="text-xs text-gray-400">{scopeText(r)}</span>
                  )},
                  { key: 'target', label: t('automation.col.runsOn'), sortValue: r => runOnText(r), render: r => (
                    <span className="text-xs text-gray-400">{runOnText(r)}</span>
                  )},
                  { key: 'cooldown', label: t('automation.col.cooldown'), render: r => (
                    <span className="text-xs text-gray-500">{r.cooldown_minutes} min</span>
                  )},
                  { key: 'status', label: t('automation.col.status'), sortValue: r => (r.enabled ? 0 : 1), render: r => (
                    canManage
                      ? <Switch checked={r.enabled} onChange={() => handleToggle(r)}
                          title={r.enabled ? t('automation.disable') : t('automation.enable')}
                          label={r.enabled ? t('automation.active') : t('automation.disabled')} />
                      : <span className={r.enabled ? 'badge-green' : 'badge-gray'}>
                          {r.enabled ? t('automation.active') : t('automation.disabled')}
                        </span>
                  )},
                  { key: 'actions', label: '', render: r => (
                    <div className="flex items-center gap-1">
                      {canManage && (
                        <>
                          <button className="btn-ghost py-1 px-2" onClick={() => setModal(r)} title={t('common.edit')}>
                            <Edit size={13} />
                          </button>
                          <button className="btn-ghost py-1 px-2" title={t('common.copy')}
                            onClick={() => setModal({ ...r, id: undefined, _copyOf: r.name, name: copyName(r.name, rules.map(x => x.name)) })}>
                            <Copy size={13} />
                          </button>
                          <button className="btn-ghost py-1 px-2 text-red-500 hover:text-red-400"
                            onClick={() => setDelConfirm(r)} title={t('common.delete')}>
                            <Trash2 size={13} />
                          </button>
                        </>
                      )}
                    </div>
                  )},
                ]}
                      rows={list}
                    />
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {tab === 'events' && <EventsTab tenantId={tenantId} eventFilter={eventFilter} hasText={hasText} />}

      {tab === 'history' && (
        history.length === 0 ? (
          <Empty icon={History} title={t('automation.noRunsTitle')}
            subtitle={t('automation.noRunsSubtitle')} />
        ) : filteredHistory.length === 0 ? (
          <div className="text-center text-sm text-gray-500 py-8">{t('automation.noRunsMatch')}</div>
        ) : (
          <div className="card p-0 overflow-hidden">
            <Table
              resizeKey="automation-runs"
              columns={[
                { key: 'rule', label: t('automation.col.rule'), render: h => (
                  <div>
                    <div className="font-medium text-gray-200">{h.rule_name || t('automation.deletedRule')}</div>
                    <div className="text-xs text-gray-600">{h.event_type ? evLabel(h.event_type) : ''}</div>
                  </div>
                )},
                { key: 'script', label: t('automation.col.script'), render: h => (
                  <span className="text-xs text-gray-400">{msgT(h.script_name)}</span>
                )},
                { key: 'status', label: t('automation.col.status'), render: h => (
                  <span className={
                    h.status === 'done' ? 'text-green-500' :
                    h.status === 'failed' ? 'text-red-500' : 'text-yellow-500'
                  }>{['running', 'done', 'failed', 'cancelled'].includes(h.status) ? t(`dashboard.exec.${h.status}`) : h.status}</span>
                )},
                { key: 'when', label: t('automation.col.started'), render: h => (
                  <span className="text-xs text-gray-500">{relTime(h.started_at) || '—'}</span>
                )},
              ]}
              rows={filteredHistory}
            />
          </div>
        )
      )}

      <Modal open={!!modal} onClose={() => setModal(null)} size="xl"
        title={modal === 'add' ? t('automation.newTitle') : modal?._copyOf ? t('common.copyTitle', { name: modal._copyOf }) : t('common.editTitle', { name: modal?.name })}>
        {modal && (
          <RuleForm
            tenantId={tenantId}
            rule={modal === 'add' ? null : modal}
            scripts={scripts}
            servers={servers}
            groups={groups}
            onSave={() => { setModal(null); fetchAll(); }}
            onClose={() => setModal(null)}
          />
        )}
      </Modal>

      <Modal open={!!groupModal} onClose={() => setGroupModal(null)}
        title={groupModal === 'add' ? t('automation.group.new') : t('common.editTitle', { name: groupModal?.name })}>
        {groupModal && (
          <GroupForm tenantId={tenantId} group={groupModal === 'add' ? null : groupModal}
            onSave={() => { setGroupModal(null); fetchAll(); }} onClose={() => setGroupModal(null)} />
        )}
      </Modal>

      <ConfirmDialog
        open={!!groupDel}
        title={t('automation.group.deleteTitle')}
        message={t('automation.group.deleteMsg', { name: groupDel?.name })}
        onConfirm={() => deleteGroup(groupDel)}
        onCancel={() => setGroupDel(null)}
        danger
      />

      <ConfirmDialog
        open={!!delConfirm}
        title={t('automation.deleteTitle')}
        message={t('automation.deleteMsg', { name: delConfirm?.name })}
        onConfirm={() => handleDelete(delConfirm)}
        onCancel={() => setDelConfirm(null)}
        danger
      />
    </div>
  );
}
