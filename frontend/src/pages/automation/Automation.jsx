import React, { useState, useEffect, useCallback } from 'react';
import { Plus, Edit, Copy, Trash2, Zap, History, Search } from 'lucide-react';   // RULE_COPY_V1
import { Table, Modal, Alert, Spinner, Empty, ConfirmDialog, Select, copyName } from '../../components/ui';
import useAuthStore from '../../store/authStore';
import api from '../../services/api';
import { useTranslation } from 'react-i18next';   // I18N_V1
import i18n from '../../i18n';
import msgT from '../../utils/msgText';   // I18N_V1

// I18N_V1: nazivi su u automation.trigger.*
const TRIGGER_TYPES = ['offline', 'recovery', 'cpu_high', 'ram_high', 'disk_high', 'exec_failed', 'scheduled_exec_failed'];
const triggerLabel = (k) => (TRIGGER_TYPES.includes(k) ? i18n.t(`automation.trigger.${k}`) : k);
const THRESHOLD_TRIGGERS = ['cpu_high', 'ram_high', 'disk_high'];

// F mora biti VAN forme -- inace se re-kreira na svakom render-u
function F({ label, children }) {
  return <div><label className="label">{label}</label>{children}</div>;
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

const RuleForm = React.memo(function RuleForm({ tenantId, rule, scripts, servers, onSave, onClose }) {
  const isEdit = !!rule?.id;
  const { t } = useTranslation();   // I18N_V1
  const [form, setForm] = useState(() => ({
    name: rule?.name || '',
    serverId: rule?.server_id || '',
    targetServerId: rule?.target_server_id || '',   // AUTOMATION_TARGET_V1
    triggerType: rule?.trigger_type || 'offline',
    thresholdPercent: rule?.threshold_percent ?? 90,
    scriptId: rule?.script_id || (scripts[0]?.id || ''),
    cooldownMinutes: rule?.cooldown_minutes ?? 15,
    enabled: rule?.enabled ?? true,
  }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));
  const needsThreshold = THRESHOLD_TRIGGERS.includes(form.triggerType);

  const handleSave = async () => {
    if (!form.name || !form.scriptId) { setError(t('automation.form.required')); return; }
    if (needsThreshold && (!form.thresholdPercent || form.thresholdPercent < 1 || form.thresholdPercent > 100)) {
      setError(t('automation.form.thresholdRange')); return;
    }
    setSaving(true); setError('');
    try {
      const payload = {
        ...form,
        thresholdPercent: needsThreshold ? form.thresholdPercent : null,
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
    <div className="space-y-3">
      {error && <Alert type="error" message={error} />}
      <F label={t('automation.form.name')}>
        <input className="input" value={form.name} onChange={e => set('name', e.target.value)} />
      </F>
      <F label={t('automation.form.eventOn')}>
        <Select className="input" value={form.serverId} onChange={e => set('serverId', e.target.value)}>
          <option value="">{t('automation.form.allServers')}</option>
          {servers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </Select>
      </F>
      <F label={t('automation.form.trigger')}>
        <Select className="input" value={form.triggerType} onChange={e => set('triggerType', e.target.value)}>
          {TRIGGER_TYPES.map(k => <option key={k} value={k}>{triggerLabel(k)}</option>)}
        </Select>
      </F>
      {needsThreshold && (
        <F label={t('automation.form.threshold')}>
          <input className="input" type="number" min="1" max="100" value={form.thresholdPercent}
            onChange={e => set('thresholdPercent', parseInt(e.target.value) || 0)} />
        </F>
      )}
      <F label={t('automation.form.script')}>
        <Select className="input" value={form.scriptId} onChange={e => set('scriptId', e.target.value)}>
          <option value="">{t('automation.form.chooseScript')}</option>
          {scripts.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </Select>
      </F>
      {/* AUTOMATION_TARGET_V1: gde se skripta izvrsava */}
      <F label={t('automation.form.runOn')}>
        <Select className="input" value={form.targetServerId} onChange={e => set('targetServerId', e.target.value)}>
          <option value="">{t('automation.form.eventServer')}</option>
          {servers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </Select>
        <p className="text-xs text-gray-600 mt-1">
          {t('automation.form.runOnHint')}
        </p>
      </F>
      <F label={t('automation.form.cooldown')}>
        <input className="input" type="number" min="0" value={form.cooldownMinutes}
          onChange={e => set('cooldownMinutes', parseInt(e.target.value) || 0)} />
        <p className="text-xs text-gray-600 mt-1">
          {t('automation.form.cooldownHint')}
        </p>
      </F>
      <label className="flex items-center gap-2 text-sm text-gray-300">
        <input type="checkbox" checked={form.enabled} onChange={e => set('enabled', e.target.checked)} />
        {t('automation.form.active')}
      </label>
      <div className="flex justify-end gap-2 pt-2">
        <button className="btn-secondary" onClick={onClose}>{t('common.cancel')}</button>
        <button className="btn-primary" onClick={handleSave} disabled={saving}>
          {saving ? <Spinner size={14} /> : (isEdit ? t('common.save') : t('automation.form.create'))}
        </button>
      </div>
    </div>
  );
});

export default function Automation() {
  const { activeTenant, hasPerm } = useAuthStore();
  const tenantId  = activeTenant?.id;
  const canManage = hasPerm('perm_scripts_manage');
  const { t } = useTranslation();   // I18N_V1

  const [tab,        setTab]        = useState('rules'); // 'rules' | 'history'
  const [rules,       setRules]      = useState([]);
  const [scripts,     setScripts]    = useState([]);
  const [servers,     setServers]    = useState([]);
  const [history,     setHistory]    = useState([]);
  const [loading,     setLoading]    = useState(true);
  const [modal,       setModal]      = useState(null); // null | 'add' | rule
  const [delConfirm,  setDelConfirm] = useState(null);
  // sm_list_search
  const [searchQuery,   setSearchQuery]   = useState('');
  const [triggerFilter, setTriggerFilter] = useState('');

  const fetchAll = useCallback(async () => {
    if (!tenantId) return;
    try {
      const [rulesRes, scriptRes, serverRes] = await Promise.all([
        api.get(`/tenants/${tenantId}/automation-rules`),
        api.get(`/tenants/${tenantId}/scripts`),
        api.get(`/tenants/${tenantId}/servers`),
      ]);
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
      await api.put(`/tenants/${tenantId}/automation-rules/${r.id}`, {
        name: r.name, serverId: r.server_id, triggerType: r.trigger_type,
        thresholdPercent: r.threshold_percent, scriptId: r.script_id,
        cooldownMinutes: r.cooldown_minutes, enabled: !r.enabled,
        targetServerId: r.target_server_id || null,   // I18N_V1 (ispravka): inace se brisao izbor servera za izvrsavanje
      });
      fetchAll();
    } catch (err) {
      alert(err.response?.data?.detail || t('common.error'));
    }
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

  const q = searchQuery.trim().toLowerCase();
  const hasText = (vals) => !q || vals.filter(Boolean).some(v => String(v).toLowerCase().includes(q));
  const matchesTrigger = (x) => !triggerFilter || x.trigger_type === triggerFilter;
  const filteredRules = rules.filter(r => matchesTrigger(r) &&
    hasText([r.name, r.script_name, r.server_name, r.target_server_name, triggerLabel(r.trigger_type)]));
  const filteredHistory = history.filter(h => matchesTrigger(h) &&
    hasText([h.rule_name, h.script_name, h.server_name, h.status, triggerLabel(h.trigger_type)]));

  if (!tenantId) return <div className="text-gray-500 text-sm p-4">{t('common.selectTenant')}</div>;
  if (loading)   return <div className="flex justify-center py-12"><Spinner size={28} className="text-brand-500" /></div>;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between sticky top-0 z-10 py-2 page-bar">
        <div>
          <h1 className="text-lg font-semibold text-gray-100">{t('automation.title')}</h1>
          <p className="text-sm text-gray-500">{(q || triggerFilter) ? t('automation.countFiltered', { shown: filteredRules.length, count: rules.length, tenant: activeTenant?.name }) : t('automation.count', { count: rules.length, tenant: activeTenant?.name })}</p>
        </div>
        <div className="flex items-center gap-2">
          <Select className="input py-1.5 text-sm w-48 flex-shrink-0 glass" value={triggerFilter} onChange={e => setTriggerFilter(e.target.value)}>
            <option value="">{t('automation.allTriggers')}</option>
            {TRIGGER_TYPES.map(k => <option key={k} value={k}>{triggerLabel(k)}</option>)}
          </Select>
          <div className="relative">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-500" />
            <input className="input pl-8 py-1.5 text-sm w-48 glass" placeholder={t('common.search')}
              value={searchQuery} onChange={e => setSearchQuery(e.target.value)} />
          </div>
          {tab === 'rules' && canManage && (
            <button className="btn-primary flex-shrink-0" onClick={() => setModal('add')} disabled={scripts.length === 0}>
              <Plus size={16} /> {t('automation.newRule')}
            </button>
          )}
        </div>
      </div>

      <div className="flex gap-1 border-b border-gray-800">
        <button
          className={`px-3 py-2 text-sm ${tab === 'rules' ? 'text-brand-400 border-b-2 border-brand-400' : 'text-gray-500'}`}
          onClick={() => setTab('rules')}>{t('automation.rules')}</button>
        <button
          className={`px-3 py-2 text-sm ${tab === 'history' ? 'text-brand-400 border-b-2 border-brand-400' : 'text-gray-500'}`}
          onClick={() => setTab('history')}>{t('automation.history')}</button>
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
            <div className="card p-0 overflow-hidden">
              <Table
                resizeKey="automation-rules"
                columns={[
                  { key: 'name', label: t('automation.col.name'), render: r => (
                    <div>
                      <div className="font-medium text-gray-200">{r.name}</div>
                      <div className="text-xs text-gray-600">{r.script_name}</div>
                    </div>
                  )},
                  { key: 'trigger', label: t('automation.col.trigger'), render: r => (
                    <div className="text-xs">
                      <div className="text-gray-300">{triggerLabel(r.trigger_type)}</div>
                      {r.threshold_percent != null && <div className="text-gray-600">{t('automation.threshold', { v: r.threshold_percent })}</div>}
                    </div>
                  )},
                  { key: 'server', label: t('automation.col.eventOn'), sortValue: r => r.server_name || '', render: r => (
                    <span className="text-xs text-gray-400">{r.server_name || t('automation.allServers')}</span>
                  )},
                  { key: 'target', label: t('automation.col.runsOn'), sortValue: r => r.target_server_name || '', render: r => (
                    <span className="text-xs text-gray-400">{r.target_server_name || t('automation.eventServer')}</span>
                  )},
                  { key: 'cooldown', label: t('automation.col.cooldown'), render: r => (
                    <span className="text-xs text-gray-500">{r.cooldown_minutes} min</span>
                  )},
                  { key: 'status', label: t('automation.col.status'), render: r => (
                    <span className={r.enabled ? 'badge-green' : 'badge-gray'}>
                      {r.enabled ? t('automation.active') : t('automation.disabled')}
                    </span>
                  )},
                  { key: 'actions', label: '', render: r => (
                    <div className="flex items-center gap-1">
                      {canManage && (
                        <>
                          <button className="btn-ghost py-1 px-2 text-xs" onClick={() => handleToggle(r)}
                            title={r.enabled ? t('automation.disable') : t('automation.enable')}>
                            {r.enabled ? t('automation.disable') : t('automation.enable')}
                          </button>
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
                rows={filteredRules}
              />
            </div>
          )}
        </>
      )}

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
                    <div className="text-xs text-gray-600">{triggerLabel(h.trigger_type)}</div>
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

      <Modal open={!!modal} onClose={() => setModal(null)}
        title={modal === 'add' ? t('automation.newTitle') : modal?._copyOf ? t('common.copyTitle', { name: modal._copyOf }) : t('common.editTitle', { name: modal?.name })}>
        {modal && (
          <RuleForm
            tenantId={tenantId}
            rule={modal === 'add' ? null : modal}
            scripts={scripts}
            servers={servers}
            onSave={() => { setModal(null); fetchAll(); }}
            onClose={() => setModal(null)}
          />
        )}
      </Modal>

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
