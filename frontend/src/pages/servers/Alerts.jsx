// src/pages/servers/Alerts.jsx
import React, { useState, useEffect, useCallback } from 'react';
import { Bell, Plus, Trash2, Mail } from 'lucide-react';
import api from '../../services/api';
import useAuthStore from '../../store/authStore';
import { Alert, Spinner, ConfirmDialog } from '../../components/ui';

const TRIGGERS = [
  { key: 'alertOnOffline',          dbKey: 'alert_on_offline',           label: 'Server ode offline' },
  { key: 'alertOnRecovery',         dbKey: 'alert_on_recovery',          label: 'Server se oporavi (vrati online)' },
  { key: 'alertOnWarning',          dbKey: 'alert_on_warning',           label: 'Upozorenje (prekoračen prag CPU/RAM/disk servera)' },
];

const NETWORK_TRIGGERS = [
  { key: 'alertNetworkOffline',     dbKey: 'alert_network_offline',      label: 'Mrežni uređaj ode offline' },
  { key: 'alertNetworkRecovery',    dbKey: 'alert_network_recovery',     label: 'Mrežni uređaj se oporavi (vrati online)' },
  { key: 'alertNetworkWarning',     dbKey: 'alert_network_warning',      label: 'Upozorenje na mrežnom uređaju' },
];

const NAS_TRIGGERS = [   // NAS_V1
  { key: 'alertNasPool',     dbKey: 'alert_nas_pool',     label: 'Problem sa pool-om (degradiran pool, neispravan disk) i njegov oporavak — šalje se odmah, jednom' },
  { key: 'alertNasWarning',  dbKey: 'alert_nas_warning',  label: 'Upozorenje na NAS-u (popunjenost, temperatura, greške diska, aktivan alarm NAS-a)' },
  { key: 'alertNasEvents',   dbKey: 'alert_nas_events',   label: 'Novi događaj sa NAS-a (npr. neuspela replikacija, neplaniran restart)' },
  { key: 'alertNasOffline',  dbKey: 'alert_nas_offline',  label: 'NAS nedostupan (API ne odgovara)' },
  { key: 'alertNasRecovery', dbKey: 'alert_nas_recovery', label: 'NAS se oporavi' },
];

const UPS_TRIGGERS = [
  { key: 'alertUpsOnBattery',       dbKey: 'alert_ups_on_battery',       label: 'UPS pređe na bateriju ili je baterija skoro prazna (šalje se odmah)' },
  { key: 'alertUpsRecovery',        dbKey: 'alert_ups_recovery',         label: 'UPS se oporavi — povratak struje šalje se odmah' },
  { key: 'alertUpsOffline',         dbKey: 'alert_ups_offline',          label: 'UPS nedostupan (izvor podataka ne odgovara)' },
  { key: 'alertUpsWarning',         dbKey: 'alert_ups_warning',          label: 'Upozorenje na UPS-u (zameni bateriju, preopterećenje, bypass)' },
];

const EXECUTION_TRIGGERS = [
  { key: 'alertOnExecutionFailure', dbKey: 'alert_on_execution_failure', label: 'Neuspešno izvršavanje skripte' },
  { key: 'alertOnExecutionReport',  dbKey: 'alert_on_execution_report',  label: 'Izveštaj posle SVAKOG izvršavanja skripte' },
];

export default function Alerts() {
  const { activeTenant, hasPerm } = useAuthStore();
  const tenantId  = activeTenant?.id;
  const canManage = hasPerm('perm_servers_manage');

  const [settings,   setSettings]   = useState(null);
  const [recipients, setRecipients] = useState([]);
  const [loading,    setLoading]    = useState(true);
  const [saving,     setSaving]     = useState(false);
  const [error,      setError]      = useState('');
  const [newEmail,   setNewEmail]   = useState('');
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
      setError(err.response?.data?.detail || 'Greška pri čuvanju');
      setSettings(prev => ({ ...prev, [dbKey]: !value }));
    } finally {
      setSaving(false);
    }
  };

  const handleAddEmail = async () => {
    if (!newEmail.trim()) return;
    setAddingEmail(true); setError('');
    try {
      const { data } = await api.post(`/tenants/${tenantId}/alert-recipients`, { email: newEmail.trim() });
      setRecipients(prev => [...prev, data]);
      setNewEmail('');
    } catch (err) {
      setError(err.response?.data?.detail || 'Greška pri dodavanju');
    } finally {
      setAddingEmail(false);
    }
  };

  const handleDeleteEmail = async (r) => {
    try {
      await api.delete(`/tenants/${tenantId}/alert-recipients/${r.id}`);
      setRecipients(prev => prev.filter(x => x.id !== r.id));
      setDelConfirm(null);
    } catch (err) {
      setDelConfirm(null);
      setError(err.response?.data?.detail || 'Greška pri brisanju');
    }
  };

  if (!tenantId) return <div className="text-gray-500 text-sm p-4">Odaberi tenant.</div>;
  if (loading)   return <div className="flex justify-center py-12"><Spinner size={28} className="text-brand-500" /></div>;

  return (
    <div className="space-y-4 max-w-xl">
      <div>
        <h1 className="text-lg font-semibold text-gray-100 flex items-center gap-2">
          <Bell size={18} /> Email alarmi
        </h1>
        <p className="text-sm text-gray-500">Podešavanja za {activeTenant?.name}</p>
      </div>

      {error && <Alert type="error" message={error} onClose={() => setError('')} />}

      {!canManage && (
        <Alert type="info" message="Nemaš dozvolu za izmenu ovih podešavanja — prikaz samo za čitanje." />
      )}

      <div className="card space-y-3">
        <label className="flex items-center justify-between cursor-pointer">
          <div>
            <p className="text-sm font-medium text-gray-200">Email alarmi uključeni</p>
            <p className="text-xs text-gray-500">Glavni prekidač — ako je isključen, ništa se ne šalje</p>
          </div>
          <input type="checkbox" className="accent-brand-500 w-4 h-4" checked={settings?.alerts_enabled || false}
            disabled={!canManage}
            onChange={e => updateSetting('alerts_enabled', 'alertsEnabled', e.target.checked)} />
        </label>
      </div>

      <div className="card space-y-3">
        <p className="text-sm font-medium text-gray-300">Serveri — kada slati alarme</p>
        {TRIGGERS.map(t => (
          <label key={t.key} className="flex items-center justify-between cursor-pointer py-1">
            <span className="text-sm text-gray-400">{t.label}</span>
            <input type="checkbox" className="accent-brand-500 w-4 h-4"
              checked={settings?.[t.dbKey] || false}
              disabled={!canManage || !settings?.alerts_enabled}
              onChange={e => updateSetting(t.dbKey, t.key, e.target.checked)} />
          </label>
        ))}
      </div>

      <div className="card space-y-3">
        <p className="text-sm font-medium text-gray-300">Mrežni uređaji — kada slati alarme</p>
        {NETWORK_TRIGGERS.map(t => (
          <label key={t.key} className="flex items-center justify-between cursor-pointer py-1">
            <span className="text-sm text-gray-400">{t.label}</span>
            <input type="checkbox" className="accent-brand-500 w-4 h-4"
              checked={settings?.[t.dbKey] || false}
              disabled={!canManage || !settings?.alerts_enabled}
              onChange={e => updateSetting(t.dbKey, t.key, e.target.checked)} />
          </label>
        ))}
      </div>

      <div className="card space-y-3">
        <p className="text-sm font-medium text-gray-300">UPS — kada slati alarme</p>
        {UPS_TRIGGERS.map(t => (
          <label key={t.key} className="flex items-center justify-between cursor-pointer py-1">
            <span className="text-sm text-gray-400">{t.label}</span>
            <input type="checkbox" className="accent-brand-500 w-4 h-4"
              checked={settings?.[t.dbKey] || false}
              disabled={!canManage || !settings?.alerts_enabled}
              onChange={e => updateSetting(t.dbKey, t.key, e.target.checked)} />
          </label>
        ))}
      </div>

      <div className="card space-y-3">
        <p className="text-sm font-medium text-gray-300">NAS — kada slati alarme</p>
        {NAS_TRIGGERS.map(t => (
          <label key={t.key} className="flex items-center justify-between cursor-pointer py-1">
            <span className="text-sm text-gray-400">{t.label}</span>
            <input type="checkbox" className="accent-brand-500 w-4 h-4"
              checked={settings?.[t.dbKey] || false}
              disabled={!canManage || !settings?.alerts_enabled}
              onChange={e => updateSetting(t.dbKey, t.key, e.target.checked)} />
          </label>
        ))}
      </div>

      <div className="card space-y-3">
        <p className="text-sm font-medium text-gray-300">Izvršavanje skripti — kada slati alarme</p>
        {EXECUTION_TRIGGERS.map(t => (
          <label key={t.key} className="flex items-center justify-between cursor-pointer py-1">
            <span className="text-sm text-gray-400">{t.label}</span>
            <input type="checkbox" className="accent-brand-500 w-4 h-4"
              checked={settings?.[t.dbKey] || false}
              disabled={!canManage || !settings?.alerts_enabled}
              onChange={e => updateSetting(t.dbKey, t.key, e.target.checked)} />
          </label>
        ))}
      </div>

      <div className="card space-y-3">
        <p className="text-sm font-medium text-gray-300 flex items-center gap-1.5">
          <Mail size={14} /> Primaoci ({recipients.length})
        </p>
        {recipients.length === 0 && (
          <p className="text-xs text-gray-600">Nema dodatih email adresa — alarmi se neće slati čak ni ako su uključeni.</p>
        )}
        <div className="space-y-1.5">
          {recipients.map(r => (
            <div key={r.id} className="flex items-center justify-between bg-gray-800/50 rounded-lg px-3 py-2">
              <span className="text-sm text-gray-300">{r.email}</span>
              {canManage && (
                <button className="btn-ghost py-1 px-1.5 text-red-500 hover:text-red-400"
                  onClick={() => setDelConfirm(r)}>
                  <Trash2 size={13} />
                </button>
              )}
            </div>
          ))}
        </div>
        {canManage && (
          <div className="flex gap-2 pt-1">
            <input className="input flex-1" type="email" placeholder="operater@firma.com"
              value={newEmail} onChange={e => setNewEmail(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && handleAddEmail()} />
            <button className="btn-secondary flex-shrink-0" onClick={handleAddEmail} disabled={addingEmail || !newEmail.trim()}>
              {addingEmail ? <Spinner size={14} /> : <><Plus size={14} /> Dodaj</>}
            </button>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={!!delConfirm}
        title="Ukloni primaoca"
        message={`Ukloniti "${delConfirm?.email}" sa liste primalaca alarma?`}
        danger
        onConfirm={() => handleDeleteEmail(delConfirm)}
        onCancel={() => setDelConfirm(null)}
      />
    </div>
  );
}
