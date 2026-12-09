// src/pages/servers/SshKeys.jsx
import React, { useState, useEffect, useCallback } from 'react';
import { Plus, Trash2, Key, Copy, Check } from 'lucide-react';
import api from '../../services/api';
import useAuthStore from '../../store/authStore';
import {
  Modal, ConfirmDialog, Alert, Spinner, Empty, Table, Select
} from '../../components/ui';
import { useTranslation } from 'react-i18next';   // I18N_V1
import { dateLocale } from '../../i18n';

function SshKeyForm({ tenantId, onSave, onClose }) {
  const { t } = useTranslation();
  const [name,        setName]        = useState('');
  const [description, setDescription] = useState('');
  const [keyType,     setKeyType]     = useState('ed25519');
  const [privateKey,  setPrivateKey]  = useState('');
  const [publicKey,   setPublicKey]   = useState('');
  const [saving,      setSaving]      = useState(false);
  const [error,       setError]       = useState('');

  const handleSave = async () => {
    if (!name.trim()) { setError(t('sshKeys.form.nameRequired')); return; }
    if (!privateKey.trim()) { setError(t('sshKeys.form.privateRequired')); return; }
    setSaving(true); setError('');
    try {
      const fd = new FormData();
      fd.append('name', name);
      if (description) fd.append('description', description);
      fd.append('keyType', keyType);
      fd.append('privateKeyContent', privateKey);
      if (publicKey) fd.append('publicKeyContent', publicKey);
      await api.post(`/tenants/${tenantId}/ssh-keys`, fd, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      onSave();
    } catch (err) {
      setError(err.response?.data?.detail || t('sshKeys.form.saveError'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3">
      {error && <Alert type="error" message={error} />}
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="label">{t('sshKeys.form.name')}</label>
          <input className="input" value={name} onChange={e => setName(e.target.value)}
            placeholder={t('sshKeys.form.namePh')} />
        </div>
        <div>
          <label className="label">{t('sshKeys.form.keyType')}</label>
          <Select className="input" value={keyType} onChange={e => setKeyType(e.target.value)}>
            <option value="ed25519">ED25519</option>
            <option value="rsa">RSA</option>
            <option value="ecdsa">ECDSA</option>
          </Select>
        </div>
      </div>
      <div>
        <label className="label">{t('sshKeys.form.description')}</label>
        <input className="input" value={description} onChange={e => setDescription(e.target.value)} />
      </div>
      <div>
        <label className="label">{t('sshKeys.form.private')}</label>
        <textarea
          className="input font-mono text-xs h-32 resize-none"
          value={privateKey}
          onChange={e => setPrivateKey(e.target.value)}
          placeholder="-----BEGIN OPENSSH PRIVATE KEY-----&#10;...&#10;-----END OPENSSH PRIVATE KEY-----"
          spellCheck={false}
        />
        <p className="text-xs text-gray-600 mt-1">{t('sshKeys.form.encrypted')}</p>
      </div>
      <div>
        <label className="label">{t('sshKeys.form.public')}</label>
        <textarea
          className="input font-mono text-xs h-16 resize-none"
          value={publicKey}
          onChange={e => setPublicKey(e.target.value)}
          placeholder={t('sshKeys.form.publicPh')}
          spellCheck={false}
        />
      </div>
      <div className="flex justify-end gap-2 pt-2">
        <button className="btn-secondary" onClick={onClose}>{t('common.cancel')}</button>
        <button className="btn-primary" onClick={handleSave} disabled={saving}>
          {saving ? <Spinner size={14} /> : t('sshKeys.form.save')}
        </button>
      </div>
    </div>
  );
}

function FingerprintCell({ fingerprint }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  if (!fingerprint) return <span className="text-gray-600 text-xs">—</span>;

  const copy = () => {
    navigator.clipboard.writeText(fingerprint).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <button
      className="flex items-center gap-1.5 text-xs text-gray-500 hover:text-gray-300 font-mono transition-colors"
      onClick={copy} title={t('sshKeys.copyFp')}>
      {copied ? <Check size={12} className="text-green-500" /> : <Copy size={12} />}
      {fingerprint.slice(0, 24)}...
    </button>
  );
}

export default function SshKeys() {
  const { activeTenant, hasPerm } = useAuthStore();
  const tenantId  = activeTenant?.id;
  const canManage = hasPerm('perm_keys_manage');
  const { t } = useTranslation();   // I18N_V1

  const [keys,       setKeys]       = useState([]);
  const [loading,    setLoading]    = useState(true);
  const [modalOpen,  setModalOpen]  = useState(false);
  const [delConfirm, setDelConfirm] = useState(null);

  const fetchKeys = useCallback(async () => {
    if (!tenantId) return;
    try {
      const { data } = await api.get(`/tenants/${tenantId}/ssh-keys`);
      setKeys(data);
    } catch {}
    setLoading(false);
  }, [tenantId]);

  useEffect(() => { fetchKeys(); }, [fetchKeys]);

  const handleSave = () => { setModalOpen(false); fetchKeys(); };

  const handleDelete = async (key) => {
    try {
      await api.delete(`/tenants/${tenantId}/ssh-keys/${key.id}`);
      setKeys(prev => prev.filter(k => k.id !== key.id));
      setDelConfirm(null);
    } catch (err) {
      setDelConfirm(null);
      alert(err.response?.data?.detail || t('sshKeys.deleteError'));
    }
  };

  if (!tenantId) return <div className="text-gray-500 text-sm p-4">{t('common.selectTenant')}</div>;
  if (loading)   return <div className="flex justify-center py-12"><Spinner size={28} className="text-brand-500" /></div>;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between sticky top-0 z-10 py-2 page-bar">
        <div>
          <h1 className="text-lg font-semibold text-gray-100">{t('sshKeys.title')}</h1>
          <p className="text-sm text-gray-500">{t('sshKeys.countIn', { count: keys.length, tenant: activeTenant?.name })}</p>
        </div>
        {canManage && (
          <button className="btn-primary" onClick={() => setModalOpen(true)}>
            <Plus size={16} /> {t('sshKeys.new')}
          </button>
        )}
      </div>

      {!canManage && (
        <Alert type="info" message={t('sshKeys.noPermission')} />
      )}

      {keys.length === 0 ? (
        <Empty icon={Key} title={t('sshKeys.emptyTitle')}
          subtitle={t('sshKeys.emptySubtitle')}
          action={canManage && (
            <button className="btn-primary" onClick={() => setModalOpen(true)}>
              <Plus size={14} /> {t('sshKeys.new')}
            </button>
          )} />
      ) : (
        <div className="card p-0 overflow-hidden">
          <Table
            resizeKey="ssh-keys"
            columns={[
              { key: 'name', label: t('sshKeys.col.name'), render: k => (
                <div>
                  <div className="font-medium text-gray-200">{k.name}</div>
                  {k.description && <div className="text-xs text-gray-600">{k.description}</div>}
                </div>
              )},
              { key: 'type',   label: t('sshKeys.col.type'),        render: k => <span className="badge-gray uppercase text-xs">{k.key_type}</span> },
              { key: 'fp',     label: t('sshKeys.col.fingerprint'), render: k => <FingerprintCell fingerprint={k.fingerprint} /> },
              { key: 'usage',  label: t('sshKeys.col.usedOn'), render: k => (
                <span className="text-xs text-gray-500">{t('sshKeys.usedOn', { count: k.usage_count })}</span>
              )},
              { key: 'created', label: t('sshKeys.col.added'),      render: k => (
                <span className="text-xs text-gray-600">{new Date(k.created_at).toLocaleDateString(dateLocale())}</span>
              )},
              ...(canManage ? [{
                key: 'actions', label: '', render: k => (
                  <button className="btn-ghost py-1 px-2 text-red-500 hover:text-red-400"
                    onClick={() => setDelConfirm(k)} title={t('common.delete')}>
                    <Trash2 size={14} />
                  </button>
                )
              }] : []),
            ]}
            rows={keys}
          />
        </div>
      )}

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={t('sshKeys.newTitle')}>
        {modalOpen && (
          <SshKeyForm tenantId={tenantId} onSave={handleSave} onClose={() => setModalOpen(false)} />
        )}
      </Modal>

      <ConfirmDialog
        open={!!delConfirm}
        title={t('sshKeys.deleteTitle')}
        message={`${t('sshKeys.deleteMsg', { name: delConfirm?.name })} ${delConfirm?.usage_count > 0 ? t('sshKeys.deleteInUse') : ''}`}
        danger
        onConfirm={() => handleDelete(delConfirm)}
        onCancel={() => setDelConfirm(null)}
      />
    </div>
  );
}
