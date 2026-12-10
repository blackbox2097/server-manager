// src/pages/servers/Alerts.jsx
import React, { useState, useEffect, useCallback } from 'react';
import { Bell, Plus, Trash2, Mail } from 'lucide-react';
import api from '../../services/api';
import useAuthStore from '../../store/authStore';
import { Alert, Spinner, ConfirmDialog, Select } from '../../components/ui';   // ALERTS_COLS_V1
import { useTranslation } from 'react-i18next';   // I18N_V1
import i18n, { LANGUAGES } from '../../i18n';

const TRIGGERS = [
  { key: 'alertOnOffline',          dbKey: 'alert_on_offline',           label: 'alerts.t.alertOnOffline' },
  { key: 'alertOnRecovery',         dbKey: 'alert_on_recovery',          label: 'alerts.t.alertOnRecovery' },
  { key: 'alertOnWarning',          dbKey: 'alert_on_warning',           label: 'alerts.t.alertOnWarning' },
];

const NETWORK_TRIGGERS = [
  { key: 'alertNetworkOffline',     dbKey: 'alert_network_offline',      label: 'alerts.t.alertNetworkOffline' },
  { key: 'alertNetworkRecovery',    dbKey: 'alert_network_recovery',     label: 'alerts.t.alertNetworkRecovery' },
  { key: 'alertNetworkWarning',     dbKey: 'alert_network_warning',      label: 'alerts.t.alertNetworkWarning' },
];

const NAS_TRIGGERS = [   // NAS_V1
  { key: 'alertNasPool',     dbKey: 'alert_nas_pool',     label: 'alerts.t.alertNasPool' },
  { key: 'alertNasWarning',  dbKey: 'alert_nas_warning',  label: 'alerts.t.alertNasWarning' },
  { key: 'alertNasEvents',   dbKey: 'alert_nas_events',   label: 'alerts.t.alertNasEvents' },
  { key: 'alertNasOffline',  dbKey: 'alert_nas_offline',  label: 'alerts.t.alertNasOffline' },
  { key: 'alertNasRecovery', dbKey: 'alert_nas_recovery', label: 'alerts.t.alertNasRecovery' },
];

const UPS_TRIGGERS = [
  { key: 'alertUpsOnBattery',       dbKey: 'alert_ups_on_battery',       label: 'alerts.t.alertUpsOnBattery' },
  { key: 'alertUpsRecovery',        dbKey: 'alert_ups_recovery',         label: 'alerts.t.alertUpsRecovery' },
  { key: 'alertUpsOffline',         dbKey: 'alert_ups_offline',          label: 'alerts.t.alertUpsOffline' },
  { key: 'alertUpsWarning',         dbKey: 'alert_ups_warning',          label: 'alerts.t.alertUpsWarning' },
];

const EXECUTION_TRIGGERS = [
  { key: 'alertOnExecutionFailure', dbKey: 'alert_on_execution_failure', label: 'alerts.t.alertOnExecutionFailure' },
  { key: 'alertOnExecutionReport',  dbKey: 'alert_on_execution_report',  label: 'alerts.t.alertOnExecutionReport' },
];

export default function Alerts() {
  const { activeTenant, hasPerm } = useAuthStore();
  const tenantId  = activeTenant?.id;
  const canManage = hasPerm('perm_servers_manage');
  const { t } = useTranslation();   // I18N_V1

  const [settings,   setSettings]   = useState(null);
  const [recipients, setRecipients] = useState([]);
  const [loading,    setLoading]    = useState(true);
  const [saving,     setSaving]     = useState(false);
  const [error,      setError]      = useState('');
  const [newEmail,   setNewEmail]   = useState('');
  const [newLang,    setNewLang]    = useState(i18n.language === 'sr' ? 'sr' : 'en');   // I18N_V1
  const [addingEmail, setAddingEmail] = useState(false);
  const [delConfirm, setDelConfirm] = useState(null);

  const fetchAll = useCallback(async () => {
    if (!tenantId) return;
    try {
      const [sRes, rRes] = await Promise.all([
        api.get(`/tenants/${tenantId}/alert-settings`),
        api.get(`/tenants/${tenantId}/alert-recipients`),
      ]);
      setSettings(sRes.data);
      setRecipients(rRes.data);
    } catch {}
    setLoading(false);
  }, [tenantId]);

  useEffect(() => { fetchAll(); }, [fetchAll]);

  const updateSetting = async (dbKey, apiKey, value) => {
    setSettings(prev => ({ ...prev, [dbKey]: value }));
    setSaving(true); setError('');
    try {
      await api.put(`/tenants/${tenantId}/alert-settings`, { [apiKey]: value });
    } catch (err) {
      setError(err.response?.data?.detail || t('alerts.saveError'));
      setSettings(prev => ({ ...prev, [dbKey]: !value }));
    } finally {
      setSaving(false);
    }
  };

  const handleAddEmail = async () => {
    if (!newEmail.trim()) return;
    setAddingEmail(true); setError('');
    try {
      const { data } = await api.post(`/tenants/${tenantId}/alert-recipients`, { email: newEmail.trim(), language: newLang });
      setRecipients(prev => [...prev, data]);
      setNewEmail('');
    } catch (err) {
      setError(err.response?.data?.detail || t('alerts.addError'));
    } finally {
      setAddingEmail(false);
    }
  };

  // I18N_V1: jezik mejlova po primaocu
  const handleLang = async (r, language) => {
    try {
      const { data } = await api.put(`/tenants/${tenantId}/alert-recipients/${r.id}`, { language });
      setRecipients(prev => prev.map(x => x.id === r.id ? data : x));
    } catch (err) {
      setError(err.response?.data?.detail || t('alerts.langError'));
    }
  };

  const handleDeleteEmail = async (r) => {
    try {
      await api.delete(`/tenants/${tenantId}/alert-recipients/${r.id}`);
      setRecipients(prev => prev.filter(x => x.id !== r.id));
      setDelConfirm(null);
    } catch (err) {
      setDelConfirm(null);
      setError(err.response?.data?.detail || t('common.deleteError'));
    }
  };

  if (!tenantId) return <div className="text-gray-500 text-sm p-4">{t('common.selectTenant')}</div>;
  if (loading)   return <div className="flex justify-center py-12"><Spinner size={28} className="text-brand-500" /></div>;

  return (
    <div className="space-y-4 max-w-5xl">
      <div>
        <h1 className="text-lg font-semibold text-gray-100 flex items-center gap-2">
          <Bell size={18} /> {t('alerts.title')}
        </h1>
        <p className="text-sm text-gray-500">{t('alerts.subtitle', { tenant: activeTenant?.name })}</p>
      </div>

      {error && <Alert type="error" message={error} onClose={() => setError('')} />}

      {!canManage && (
        <Alert type="info" message={t('alerts.readOnly')} />
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
      <div className="space-y-4">
      <div className="card space-y-3">
        <label className="flex items-center justify-between cursor-pointer">
          <div>
            <p className="text-sm font-medium text-gray-200">{t('alerts.enabled')}</p>
            <p className="text-xs text-gray-500">{t('alerts.enabledHint')}</p>
          </div>
          <input type="checkbox" className="accent-brand-500 w-4 h-4" checked={settings?.alerts_enabled || false}
            disabled={!canManage}
            onChange={e => updateSetting('alerts_enabled', 'alertsEnabled', e.target.checked)} />
        </label>
      </div>

      <div className="card space-y-3">
        <p className="text-sm font-medium text-gray-300">{t('alerts.servers')}</p>
        {TRIGGERS.map(tr => (
          <label key={tr.key} className="flex items-center justify-between cursor-pointer py-1">
            <span className="text-sm text-gray-400">{t(tr.label)}</span>
            <input type="checkbox" className="accent-brand-500 w-4 h-4"
              checked={settings?.[tr.dbKey] || false}
              disabled={!canManage || !settings?.alerts_enabled}
              onChange={e => updateSetting(tr.dbKey, tr.key, e.target.checked)} />
          </label>
        ))}
      </div>

      <div className="card space-y-3">
        <p className="text-sm font-medium text-gray-300">{t('alerts.network')}</p>
        {NETWORK_TRIGGERS.map(tr => (
          <label key={tr.key} className="flex items-center justify-between cursor-pointer py-1">
            <span className="text-sm text-gray-400">{t(tr.label)}</span>
            <input type="checkbox" className="accent-brand-500 w-4 h-4"
              checked={settings?.[tr.dbKey] || false}
              disabled={!canManage || !settings?.alerts_enabled}
              onChange={e => updateSetting(tr.dbKey, tr.key, e.target.checked)} />
          </label>
        ))}
      </div>

      <div className="card space-y-3">
        <p className="text-sm font-medium text-gray-300">{t('alerts.ups')}</p>
        {UPS_TRIGGERS.map(tr => (
          <label key={tr.key} className="flex items-center justify-between cursor-pointer py-1">
            <span className="text-sm text-gray-400">{t(tr.label)}</span>
            <input type="checkbox" className="accent-brand-500 w-4 h-4"
              checked={settings?.[tr.dbKey] || false}
              disabled={!canManage || !settings?.alerts_enabled}
              onChange={e => updateSetting(tr.dbKey, tr.key, e.target.checked)} />
          </label>
        ))}
      </div>

      <div className="card space-y-3">
        <p className="text-sm font-medium text-gray-300">{t('alerts.nas')}</p>
        {NAS_TRIGGERS.map(tr => (
          <label key={tr.key} className="flex items-center justify-between cursor-pointer py-1">
            <span className="text-sm text-gray-400">{t(tr.label)}</span>
            <input type="checkbox" className="accent-brand-500 w-4 h-4"
              checked={settings?.[tr.dbKey] || false}
              disabled={!canManage || !settings?.alerts_enabled}
              onChange={e => updateSetting(tr.dbKey, tr.key, e.target.checked)} />
          </label>
        ))}
      </div>

      <div className="card space-y-3">
        <p className="text-sm font-medium text-gray-300">{t('alerts.exec')}</p>
        {EXECUTION_TRIGGERS.map(tr => (
          <label key={tr.key} className="flex items-center justify-between cursor-pointer py-1">
            <span className="text-sm text-gray-400">{t(tr.label)}</span>
            <input type="checkbox" className="accent-brand-500 w-4 h-4"
              checked={settings?.[tr.dbKey] || false}
              disabled={!canManage || !settings?.alerts_enabled}
              onChange={e => updateSetting(tr.dbKey, tr.key, e.target.checked)} />
          </label>
        ))}
      </div>

      </div>

      <div className="card space-y-3">
        <p className="text-sm font-medium text-gray-300 flex items-center gap-1.5">
          <Mail size={14} /> {t('alerts.recipients', { count: recipients.length })}
        </p>
        {recipients.length === 0 && (
          <p className="text-xs text-gray-600">{t('alerts.noRecipients')}</p>
        )}
        <div className="space-y-1.5">
          {recipients.map(r => (
            <div key={r.id} className="flex items-center justify-between bg-gray-800/50 rounded-lg px-3 py-2">
              <span className="text-sm text-gray-300 flex-1 truncate">{r.email}</span>
              {canManage ? (
                <Select className="input py-0.5 px-2 text-xs w-auto mr-1" title={t('alerts.mailLang')}
                  value={r.language || 'en'} onChange={e => handleLang(r, e.target.value)}>
                  {LANGUAGES.map(l => <option key={l.code} value={l.code}>{l.label}</option>)}
                </Select>
              ) : (
                <span className="text-xs text-gray-500 uppercase mr-1" title={t('alerts.mailLang')}>{r.language || 'en'}</span>
              )}
              {canManage && (
                <button className="btn-ghost py-1 px-1.5 text-red-500 hover:text-red-400"
                  onClick={() => setDelConfirm(r)} title={t('common.delete')}>
                  <Trash2 size={13} />
                </button>
              )}
            </div>
          ))}
        </div>
        {canManage && (
          <div className="flex gap-2 pt-1">
            <input className="input flex-1" type="email" placeholder={t('alerts.emailPh')}
              value={newEmail} onChange={e => setNewEmail(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && handleAddEmail()} />
            <Select className="input w-auto flex-shrink-0" title={t('alerts.mailLang')} value={newLang} onChange={e => setNewLang(e.target.value)}>
              {LANGUAGES.map(l => <option key={l.code} value={l.code}>{l.label}</option>)}
            </Select>
            <button className="btn-secondary flex-shrink-0" onClick={handleAddEmail} disabled={addingEmail || !newEmail.trim()}>
              {addingEmail ? <Spinner size={14} /> : <><Plus size={14} /> {t('alerts.add')}</>}
            </button>
          </div>
        )}
      </div>
      </div>

      <ConfirmDialog
        open={!!delConfirm}
        title={t('alerts.removeTitle')}
        message={t('alerts.removeMsg', { email: delConfirm?.email })}
        danger
        onConfirm={() => handleDeleteEmail(delConfirm)}
        onCancel={() => setDelConfirm(null)}
      />
    </div>
  );
}
