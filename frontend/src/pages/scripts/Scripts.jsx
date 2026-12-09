// src/pages/scripts/Scripts.jsx
import React, { useState, useEffect } from 'react';
import { Plus, Edit, Trash2, BookOpen, Play, Search } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import api from '../../services/api';
import useAuthStore from '../../store/authStore';
import { Modal, ConfirmDialog, Alert, Spinner, Empty, Table, Select } from '../../components/ui';
import { useTranslation } from 'react-i18next';   // I18N_V1
import { dateLocale } from '../../i18n';

function ScriptForm({ script, tenantId, onSave, onClose }) {
  const isEdit = !!script?.id;
  const { t } = useTranslation();   // I18N_V1
  const [form, setForm] = useState({
    name: '', description: '',
    ...(script || {}), osType: script?.os_type || 'linux', content: script?.content || '',
    timeoutMin: script?.timeout_sec ? String(Math.round(script.timeout_sec / 60)) : '',
  });
  const [saving, setSaving] = useState(false);
  const [error,  setError]  = useState('');

  const handleSave = async () => {
    if (!form.name || !form.content) { setError(t('scripts.form.required')); return; }
    const timeoutMinNum = form.timeoutMin === '' ? null : Number(form.timeoutMin);
    if (timeoutMinNum != null && (timeoutMinNum < 1 || timeoutMinNum > 60)) {
      setError(t('common.timeoutRange'));
      return;
    }
    setSaving(true);
    try {
      const payload = { ...form, timeoutSec: timeoutMinNum ? timeoutMinNum * 60 : null };
      if (isEdit) await api.put(`/tenants/${tenantId}/scripts/${script.id}`, payload);
      else        await api.post(`/tenants/${tenantId}/scripts`, payload);
      onSave();
    } catch (err) {
      setError(err.response?.data?.detail || err.response?.data?.error || t('common.error'));
    } finally { setSaving(false); }
  };

  return (
    <div className="space-y-3">
      {error && <Alert type="error" message={error} />}
      <div className="grid grid-cols-2 gap-3">
        <div><label className="label">{t('scripts.form.name')}</label>
          <input className="input" value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} /></div>
        <div><label className="label">{t('scripts.form.osType')}</label>
          <Select className="input" value={form.osType} onChange={e => setForm(f => ({ ...f, osType: e.target.value }))}>
            <option value="linux">Linux</option>
            <option value="windows">Windows</option>
            <option value="both">{t('common.both')}</option>
          </Select></div>
      </div>
      <div><label className="label">{t('scripts.form.description')}</label>
        <input className="input" value={form.description || ''} onChange={e => setForm(f => ({ ...f, description: e.target.value }))} /></div>
      <div><label className="label">{t('common.timeoutLabel')}</label>
        <input type="number" min="1" max="60" className="input" value={form.timeoutMin}
          onChange={e => setForm(f => ({ ...f, timeoutMin: e.target.value }))}
          placeholder="15" /></div>
      <div><label className="label">{t('scripts.form.content')}</label>
        <textarea className="input font-mono text-xs h-56 resize-y" value={form.content}
          onChange={e => setForm(f => ({ ...f, content: e.target.value }))}
          placeholder="#!/bin/bash&#10;echo 'Hello'" /></div>
      <div className="flex justify-end gap-2">
        <button className="btn-secondary" onClick={onClose}>{t('common.cancel')}</button>
        <button className="btn-primary" onClick={handleSave} disabled={saving}>
          {saving ? <Spinner size={14} /> : (isEdit ? t('common.save') : t('scripts.form.add'))}
        </button>
      </div>
    </div>
  );
}

export default function Scripts() {
  const { activeTenant, hasPerm } = useAuthStore();
  const tenantId   = activeTenant?.id;
  const canManage  = hasPerm('perm_scripts_manage');
  const navigate   = useNavigate();
  const { t } = useTranslation();   // I18N_V1

  const [scripts,    setScripts]    = useState([]);
  const [loading,    setLoading]    = useState(true);
  const [modal,      setModal]      = useState(null);
  const [delConfirm, setDelConfirm] = useState(null);
  // sm_scripts_search
  const [searchQuery, setSearchQuery] = useState('');
  const [osFilter,    setOsFilter]    = useState('');

  const fetch = async () => {
    if (!tenantId) return;
    const { data } = await api.get(`/tenants/${tenantId}/scripts`);
    setScripts(data); setLoading(false);
  };
  useEffect(() => { fetch(); }, [tenantId]);

  const handleDelete = async (id) => {
    await api.delete(`/tenants/${tenantId}/scripts/${id}`);
    setScripts(prev => prev.filter(s => s.id !== id));
    setDelConfirm(null);
  };

  const q = searchQuery.trim().toLowerCase();
  const matchesSearch = (s) => !q || [s.name, s.description, s.created_by_name, s.content]
    .filter(Boolean).some(v => String(v).toLowerCase().includes(q));
  const matchesOs = (s) => !osFilter || s.os_type === osFilter || s.os_type === 'both';
  const filteredScripts = scripts.filter(s => matchesSearch(s) && matchesOs(s));

  if (!tenantId) return <div className="text-gray-500 text-sm p-4">{t('common.selectTenant')}</div>;
  if (loading)   return <div className="flex justify-center py-12"><Spinner size={28} className="text-brand-500" /></div>;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between sticky top-0 z-10 py-2 page-bar">
        <div>
          <h1 className="text-lg font-semibold text-gray-100">{t('scripts.title')}</h1>
          <p className="text-sm text-gray-500">{(q || osFilter) ? t('scripts.countFiltered', { shown: filteredScripts.length, count: scripts.length }) : t('scripts.count', { count: scripts.length })}</p>
        </div>
        <div className="flex items-center gap-2">
          <Select className="input py-1.5 text-sm w-32 flex-shrink-0 glass" value={osFilter} onChange={e => setOsFilter(e.target.value)}>
            <option value="">{t('scripts.allOs')}</option>
            <option value="linux">Linux</option>
            <option value="windows">Windows</option>
          </Select>
          <div className="relative">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-500" />
            <input className="input pl-8 py-1.5 text-sm w-48 glass" placeholder={t('common.search')}
              title={t('scripts.searchTitle')}
              value={searchQuery} onChange={e => setSearchQuery(e.target.value)} />
          </div>
          {canManage && (
            <button className="btn-primary flex-shrink-0" onClick={() => setModal('add')}>
              <Plus size={15} /> {t('scripts.new')}
            </button>
          )}
        </div>
      </div>

      {scripts.length === 0 ? (
        <Empty icon={BookOpen} title={t('scripts.emptyTitle')}
          subtitle={t('scripts.emptySubtitle')}
          action={canManage && <button className="btn-primary" onClick={() => setModal('add')}><Plus size={14} /> {t('scripts.new')}</button>} />
      ) : filteredScripts.length === 0 ? (
        <div className="text-center text-sm text-gray-500 py-8">{t('scripts.noMatch')}</div>
      ) : (
        <div className="card p-0 overflow-hidden">
          <Table resizeKey="scripts" columns={[
            { key: 'name', label: t('scripts.col.name'), render: s => (
              <div>
                <div className="font-medium text-gray-200">{s.name}</div>
                {s.description && <div className="text-xs text-gray-600 mt-0.5">{s.description}</div>}
              </div>
            )},
            { key: 'os_type', label: t('scripts.col.os'), render: s => (
              <span className="badge-gray">{s.os_type === 'linux' ? '🐧 Linux' : s.os_type === 'windows' ? '🪟 Windows' : t('common.both')}</span>
            )},
            { key: 'created', label: t('scripts.col.created'), render: s => <span className="text-xs text-gray-600">{new Date(s.created_at).toLocaleDateString(dateLocale())}</span> },
            { key: 'created_by', label: t('scripts.col.author'), render: s => <span className="text-xs text-gray-500">{s.created_by_name || '—'}</span> },
            { key: 'actions', label: '', render: s => (
              <div className="flex gap-1">
                <button className="btn-ghost py-1 px-2 text-brand-400"
                  onClick={() => navigate('/execute', { state: { script: s } })}
                  title={t('scripts.run')}>
                  <Play size={13} />
                </button>
                {canManage && !s.is_builtin && <>
                  <button className="btn-ghost py-1 px-2" onClick={() => setModal(s)} title={t('common.edit')}><Edit size={13} /></button>
                  <button className="btn-ghost py-1 px-2 text-red-500" onClick={() => setDelConfirm(s)} title={t('common.delete')}><Trash2 size={13} /></button>
                </>}
              </div>
            )},
          ]} rows={filteredScripts} />
        </div>
      )}

      <Modal open={!!modal} onClose={() => setModal(null)}
        title={modal === 'add' ? t('scripts.new') : t('common.editTitle', { name: modal?.name })}>
        {modal && <ScriptForm script={modal === 'add' ? null : modal} tenantId={tenantId}
          onSave={() => { setModal(null); fetch(); }} onClose={() => setModal(null)} />}
      </Modal>

      <ConfirmDialog open={!!delConfirm} title={t('scripts.deleteTitle')}
        message={t('scripts.deleteMsg', { name: delConfirm?.name })} danger
        onConfirm={() => handleDelete(delConfirm.id)} onCancel={() => setDelConfirm(null)} />
    </div>
  );
}
