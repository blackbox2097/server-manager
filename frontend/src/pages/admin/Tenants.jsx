// src/pages/admin/Tenants.jsx
import React, { useState, useEffect } from 'react';
import { Plus, Edit, Trash2, Shield } from 'lucide-react';
import api from '../../services/api';
import { Modal, ConfirmDialog, Alert, Spinner, Empty, Table } from '../../components/ui';
import { useTranslation } from 'react-i18next';   // I18N_V1

function TenantForm({ tenant, onSave, onClose }) {
  const { t } = useTranslation();   // I18N_V1
  const isEdit = !!tenant?.id;
  const [form, setForm] = useState({
    name: '', slug: '', color: '#378ADD', description: '',
    ...(tenant || {}),
  });
  const [saving, setSaving] = useState(false);
  const [error,  setError]  = useState('');

  const handleSave = async () => {
    if (!form.name || !form.slug) { setError(t('admin.tenants.required')); return; }
    setSaving(true); setError('');
    try {
      if (isEdit) await api.put(`/admin/tenants/${tenant.id}`, form);
      else        await api.post('/admin/tenants', form);
      onSave();
    } catch (err) {
      setError(err.response?.data?.detail || t('admin.error'));
    } finally { setSaving(false); }
  };

  return (
    <div className="space-y-3">
      {error && <Alert type="error" message={error} />}
      <div>
        <label className="label">{t('admin.tenants.name')}</label>
        <input className="input" value={form.name}
          onChange={e => setForm(f => ({
            ...f,
            name: e.target.value,
            slug: isEdit ? f.slug : e.target.value.toLowerCase().replace(/[^a-z0-9]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '')
          }))} />
      </div>
      <div>
        <label className="label">{t('admin.tenants.slug')}</label>
        <input className="input" value={form.slug}
          onChange={e => setForm(f => ({ ...f, slug: e.target.value.toLowerCase() }))}
          disabled={isEdit} />
      </div>
      <div>
        <label className="label">{t('admin.tenants.desc')}</label>
        <input className="input" value={form.description || ''}
          onChange={e => setForm(f => ({ ...f, description: e.target.value }))} />
      </div>
      <div>
        <label className="label">{t('admin.tenants.color')}</label>
        <div className="flex items-center gap-3">
          <input type="color" className="h-10 w-14 rounded-lg border border-gray-700 bg-gray-800 cursor-pointer px-1"
            value={form.color} onChange={e => setForm(f => ({ ...f, color: e.target.value }))} />
          <span className="text-sm text-gray-400">{form.color}</span>
        </div>
      </div>
      <div className="flex justify-end gap-2 pt-2">
        <button className="btn-secondary" onClick={onClose}>{t('common.cancel')}</button>
        <button className="btn-primary" onClick={handleSave} disabled={saving}>
          {saving ? <Spinner size={14} /> : (isEdit ? t('common.save') : t('admin.tenants.create'))}
        </button>
      </div>
    </div>
  );
}

export default function Tenants() {
  const { t } = useTranslation();   // I18N_V1
  const [tenants,    setTenants]    = useState([]);
  const [loading,    setLoading]    = useState(true);
  const [modal,      setModal]      = useState(null);
  const [delConfirm, setDelConfirm] = useState(null);

  const fetch = async () => {
    const { data } = await api.get('/admin/tenants');
    setTenants(data); setLoading(false);
  };
  useEffect(() => { fetch(); }, []);

  const handleDelete = async (id) => {
    await api.delete(`/admin/tenants/${id}`);
    setTenants(prev => prev.filter(x => x.id !== id));
    setDelConfirm(null);
  };

  if (loading) return <div className="flex justify-center py-12"><Spinner size={28} className="text-brand-500" /></div>;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between sticky top-0 z-10 py-2 page-bar">
        <div>
          <h1 className="text-lg font-semibold text-gray-100">{t('admin.tenants.title')}</h1>
          <p className="text-sm text-gray-500">{t('admin.tenants.total', { count: tenants.length })}</p>
        </div>
        <button className="btn-primary" onClick={() => setModal('add')}>
          <Plus size={15} /> {t('admin.tenants.new')}
        </button>
      </div>

      {tenants.length === 0 ? (
        <Empty icon={Shield} title={t('admin.tenants.none')}
          subtitle={t('admin.tenants.noneSub')}
          action={<button className="btn-primary" onClick={() => setModal('add')}><Plus size={14} /> {t('admin.tenants.new')}</button>} />
      ) : (
        <div className="card p-0 overflow-hidden">
          <Table
            resizeKey="tenants" resizeWrap={['description']}
            columns={[
              { key: 'name', label: t('admin.tenants.colTenant'), render: tn => (
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full flex-shrink-0" style={{ background: tn.color }} />
                  <div>
                    <div className="font-medium text-gray-200">{tn.name}</div>
                    <div className="text-xs text-gray-600">{tn.slug}</div>
                  </div>
                </div>
              )},
              { key: 'description', label: t('admin.tenants.colDesc'), render: tn => <span className="text-sm text-gray-500">{tn.description || '—'}</span> },
              { key: 'server_count', label: t('admin.tenants.colServers'), render: tn => <span className="text-gray-400">{tn.server_count || 0}</span> },
              { key: 'operator_count', label: t('admin.tenants.colOperators'), render: tn => <span className="text-gray-400">{tn.operator_count || 0}</span> },
              { key: 'active', label: t('admin.status'), render: tn => (
                <span className={tn.active ? 'badge-green' : 'badge-gray'}>
                  {tn.active ? t('admin.active') : t('admin.inactive')}
                </span>
              )},
              { key: 'actions', label: '', render: tn => (
                <div className="flex gap-1">
                  <button className="btn-ghost py-1 px-2" onClick={() => setModal(tn)} title={t('admin.edit')}>
                    <Edit size={13} />
                  </button>
                  <button className="btn-ghost py-1 px-2 text-red-500 hover:text-red-400" onClick={() => setDelConfirm(tn)} title={t('admin.delete')}>
                    <Trash2 size={13} />
                  </button>
                </div>
              )},
            ]}
            rows={tenants}
          />
        </div>
      )}

      <Modal open={!!modal} onClose={() => setModal(null)}
        title={modal === 'add' ? t('admin.tenants.new') : t('admin.tenants.editTitle', { name: modal?.name })}>
        {modal && (
          <TenantForm
            tenant={modal === 'add' ? null : modal}
            onSave={() => { setModal(null); fetch(); }}
            onClose={() => setModal(null)}
          />
        )}
      </Modal>

      <ConfirmDialog
        open={!!delConfirm}
        title={t('admin.tenants.delTitle')}
        message={t('admin.tenants.delMsg', { name: delConfirm?.name })}
        danger
        onConfirm={() => handleDelete(delConfirm.id)}
        onCancel={() => setDelConfirm(null)}
      />
    </div>
  );
}
