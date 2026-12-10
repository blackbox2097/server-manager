// src/pages/admin/Users.jsx
import React, { useState, useEffect } from 'react';
import { Plus, Edit, Trash2, Users as UsersIcon, Key } from 'lucide-react';
import api from '../../services/api';
import { Modal, ConfirmDialog, Alert, Spinner, Empty, Table, Select } from '../../components/ui';   // ALERTS_COLS_V1
import clsx from 'clsx';
import { Trans, useTranslation } from 'react-i18next';   // I18N_V1
import { LANGUAGES } from '../../i18n';

const PERMS = [
  // I18N_V1: naziv dozvole u admin.users.perm.<key>
  { key: 'permScriptsRun' }, { key: 'permScriptsManage' }, { key: 'permServersManage' }, { key: 'permKeysManage' },
  { key: 'permNetworkManage' }, { key: 'permUpsManage' }, { key: 'permNasManage' },
];

// ── Forma za kreiranje/editovanje operatera ───────────────────────────────────
function UserForm({ operator, tenants, onSave, onClose }) {
  const { t } = useTranslation();   // I18N_V1
  const isEdit = !!operator?.id;
  const [form, setForm] = useState({
    username: '', password: '', fullName: '', email: '', authType: 'local',   // LDAP_HIDDEN_V1: uvek lokalni
    language: 'en',   // I18N_V1: jezik interfejsa operatera
    ...(operator ? {
      username: operator.username,
      fullName: operator.full_name || '',
      email:    operator.email || '',
      authType: operator.auth_type,
      language: operator.language || 'en',
    } : {}),
  });
  const [assignments, setAssignments] = useState(
    operator?.tenants?.map(x => ({
      tenantId:           x.tenantId,
      permScriptsRun:     t.permScriptsRun     || false,
      permScriptsManage:  t.permScriptsManage  || false,
      permServersManage:  t.permServersManage  || false,
      permKeysManage:     t.permKeysManage     || false,
      permNetworkManage:  t.permNetworkManage  || false,
      permUpsManage:      x.permUpsManage      || false,
      permNasManage:      x.permNasManage      || false,
    })) || []
  );
  const [saving, setSaving] = useState(false);
  const [error,  setError]  = useState('');

  const hasTenant = (id) => assignments.some(a => a.tenantId === id);
  const getA      = (id) => assignments.find(a => a.tenantId === id) || {};

  const toggleTenant = (tenantId) => {
    setAssignments(prev =>
      hasTenant(tenantId)
        ? prev.filter(a => a.tenantId !== tenantId)
        : [...prev, { tenantId, permScriptsRun: false, permScriptsManage: false, permServersManage: false, permKeysManage: false, permNetworkManage: false, permUpsManage: false, permNasManage: false }]
    );
  };

  const setPerm = (tenantId, perm, val) => {
    setAssignments(prev => prev.map(a => a.tenantId === tenantId ? { ...a, [perm]: val } : a));
  };

  const handleSave = async () => {
    if (!form.username) { setError(t('admin.users.usernameRequired')); return; }
    if (!isEdit && (!form.password || form.password.length < 10)) {
      setError(t('admin.users.pwMin')); return;
    }
    setSaving(true); setError('');
    try {
      let userId = operator?.id;
      if (isEdit) {
        await api.put(`/admin/users/${operator.id}`, form);
      } else {
        const { data } = await api.post('/admin/users', form);
        userId = data.id;
      }
      await api.put(`/admin/users/${userId}/tenants`, { assignments });
      onSave();
    } catch (err) {
      setError(err.response?.data?.detail || t('admin.error'));
    } finally { setSaving(false); }
  };

  return (
    <div className="space-y-4">
      {error && <Alert type="error" message={error} />}

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="label">{t('admin.users.username')}</label>
          <input className="input" value={form.username}
            onChange={e => setForm(f => ({ ...f, username: e.target.value }))}
            disabled={isEdit} />
        </div>
        <div>
          <label className="label">{t('admin.users.fullName')}</label>
          <input className="input" value={form.fullName}
            onChange={e => setForm(f => ({ ...f, fullName: e.target.value }))} />
        </div>
        <div>
          <label className="label">{t('admin.users.email')}</label>
          <input className="input" type="email" value={form.email}
            onChange={e => setForm(f => ({ ...f, email: e.target.value }))} />
        </div>
        <div>
          <label className="label">{t('admin.users.language')}</label>
          <Select className="input" value={form.language} onChange={e => setForm(f => ({ ...f, language: e.target.value }))}>
            {LANGUAGES.map(l => <option key={l.code} value={l.code}>{l.label}</option>)}
          </Select>
        </div>
        {/* LDAP_HIDDEN_V1 (4.12.2026): izbor LDAP-a sakriven dok LDAP prijava ne postoji --
            svi novi operateri su lokalni; nova lozinka prebacuje postojeceg LDAP operatera na lokalni */}
      </div>

      <div>
        <label className="label">
          {isEdit ? t('admin.users.pwNew') : t('admin.users.pwCreate')}
        </label>
        <input className="input" type="password" value={form.password || ''}
          onChange={e => setForm(f => ({ ...f, password: e.target.value }))}
          placeholder={isEdit ? '••••••••••' : ''} />
        {isEdit && operator?.auth_type === 'ldap' && (
          <p className="text-xs text-gray-500 mt-1">{t('admin.users.ldapNote')}</p>
        )}
      </div>

      {/* Dodela tenanata i dozvola */}
      <div>
        <p className="text-xs font-medium text-gray-400 mb-2 flex items-center gap-2">
          <Key size={12} /> {t('admin.users.tenantsPerms')}
        </p>
        {tenants.length === 0 ? (
          <p className="text-xs text-gray-600 px-2">{t('admin.users.noTenantsYet')}</p>
        ) : (
          <div className="space-y-2 max-h-56 overflow-y-auto">
            {tenants.map(x => {
              const active = hasTenant(x.id);
              const a      = getA(x.id);
              return (
                <div key={x.id} className={clsx('border rounded-lg overflow-hidden transition-colors',
                  active ? 'border-brand-700' : 'border-gray-800')}>
                  <div className="flex items-center gap-3 px-3 py-2 cursor-pointer hover:bg-gray-800/50"
                    onClick={() => toggleTenant(x.id)}>
                    <input type="checkbox" className="accent-brand-500" checked={active} onChange={() => {}} />
                    <span className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ background: x.color }} />
                    <span className="text-sm text-gray-200 flex-1">{x.name}</span>
                  </div>
                  {active && (
                    <div className="px-3 pb-2.5 pt-1.5 bg-gray-900/50 border-t border-gray-800 grid grid-cols-2 gap-1.5">
                      {PERMS.map(p => (
                        <label key={p.key} className="flex items-center gap-2 cursor-pointer">
                          <input type="checkbox" className="accent-brand-500"
                            checked={!!a[p.key]}
                            onChange={e => setPerm(x.id, p.key, e.target.checked)} />
                          <span className="text-xs text-gray-400">{t(`admin.users.perm.${p.key}`)}</span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="flex justify-end gap-2 pt-2">
        <button className="btn-secondary" onClick={onClose}>{t('common.cancel')}</button>
        <button className="btn-primary" onClick={handleSave} disabled={saving}>
          {saving ? <Spinner size={14} /> : (isEdit ? t('admin.users.saveChanges') : t('admin.users.create'))}
        </button>
      </div>
    </div>
  );
}

// ── Forma za promenu lozinke ──────────────────────────────────────────────────
function ChangePasswordForm({ operator, onSave, onClose }) {
  const { t } = useTranslation();   // I18N_V1
  const [form, setForm]   = useState({ newPassword: '', confirmPassword: '' });
  const [saving, setSaving] = useState(false);
  const [error,  setError]  = useState('');

  const handleSave = async () => {
    if (!form.newPassword) { setError(t('admin.users.pwRequired')); return; }
    if (form.newPassword.length < 10) { setError(t('admin.users.min10')); return; }
    if (form.newPassword !== form.confirmPassword) { setError(t('admin.users.pwMismatch')); return; }
    setSaving(true); setError('');
    try {
      await api.put(`/admin/users/${operator.id}`, { password: form.newPassword });
      onSave();
    } catch (err) {
      setError(err.response?.data?.detail || t('admin.error'));
    } finally { setSaving(false); }
  };

  return (
    <div className="space-y-3">
      {error && <Alert type="error" message={error} />}
      <p className="text-sm text-gray-400"><Trans i18nKey="admin.users.pwFor" values={{ name: operator.username }} components={{ b: <strong className="text-gray-200" /> }} /></p>
      <div>
        <label className="label">{t('admin.users.pwNew10')}</label>
        <input className="input" type="password" value={form.newPassword}
          onChange={e => setForm(f => ({ ...f, newPassword: e.target.value }))} />
      </div>
      <div>
        <label className="label">{t('admin.users.pwConfirm')}</label>
        <input className="input" type="password" value={form.confirmPassword}
          onChange={e => setForm(f => ({ ...f, confirmPassword: e.target.value }))} />
      </div>
      <div className="flex justify-end gap-2 pt-2">
        <button className="btn-secondary" onClick={onClose}>{t('common.cancel')}</button>
        <button className="btn-primary" onClick={handleSave} disabled={saving}>
          {saving ? <Spinner size={14} /> : t('admin.users.changePw')}
        </button>
      </div>
    </div>
  );
}

// ── Glavna stranica ───────────────────────────────────────────────────────────
export default function Users() {
  const { t } = useTranslation();   // I18N_V1
  const [users,      setUsers]      = useState([]);
  const [tenants,    setTenants]    = useState([]);
  const [loading,    setLoading]    = useState(true);
  const [modal,      setModal]      = useState(null);  // null | 'add' | {user} | 'pw:{user}'
  const [delConfirm, setDelConfirm] = useState(null);

  const fetchAll = async () => {
    const [ur, tr] = await Promise.all([api.get('/admin/users'), api.get('/admin/tenants')]);
    setUsers(ur.data.filter(u => u.role === 'operator'));
    setTenants(tr.data.filter(x => x.active));
    setLoading(false);
  };
  useEffect(() => { fetchAll(); }, []);

  const handleDelete = async (id) => {
    await api.delete(`/admin/users/${id}`);
    setUsers(prev => prev.filter(u => u.id !== id));
    setDelConfirm(null);
  };

  if (loading) return <div className="flex justify-center py-12"><Spinner size={28} className="text-brand-500" /></div>;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between sticky top-0 z-10 py-2 page-bar">
        <div>
          <h1 className="text-lg font-semibold text-gray-100">{t('admin.users.title')}</h1>
          <p className="text-sm text-gray-500">{t('admin.users.total', { count: users.length })}</p>
        </div>
        <button className="btn-primary" onClick={() => setModal('add')}>
          <Plus size={15} /> {t('admin.users.new')}
        </button>
      </div>

      {users.length === 0 ? (
        <Empty icon={UsersIcon} title={t('admin.users.none')}
          subtitle={t('admin.users.noneSub')}
          action={<button className="btn-primary" onClick={() => setModal('add')}><Plus size={14} /> {t('admin.users.new')}</button>} />
      ) : (
        <div className="card p-0 overflow-hidden">
          <Table
            resizeKey="users" resizeWrap={['tenants']}
            columns={[
              { key: 'username', label: t('admin.users.colUser'), render: u => (
                <div>
                  <div className="font-medium text-gray-200">{u.username}</div>
                  <div className="text-xs text-gray-600">{u.full_name || u.email || u.auth_type}</div>
                </div>
              )},
              { key: 'tenants', label: t('admin.users.colTenants'), render: u => (
                <div className="flex flex-wrap gap-1">
                  {(u.tenants || []).map(x => (
                    <span key={x.tenantId} className="badge text-xs px-1.5 py-0.5 rounded"
                      style={{ background: (x.tenantColor || '#6366f1') + '33', color: x.tenantColor || '#6366f1', border: '1px solid ' + (x.tenantColor || '#6366f1') + '55' }}>
                      {x.tenantName}
                    </span>
                  ))}
                  {!u.tenants?.length && <span className="text-xs text-gray-600">{t('admin.users.noTenants')}</span>}
                </div>
              )},
              { key: 'auth_type', label: t('admin.users.colAuth'), render: u => (
                <span className="badge-gray">{u.auth_type === 'ldap' ? 'LDAP' : t('admin.users.local')}</span>
              )},
              { key: 'active', label: t('admin.status'), render: u => (
                <span className={u.active ? 'badge-green' : 'badge-gray'}>
                  {u.active ? t('admin.active') : t('admin.inactive')}
                </span>
              )},
              { key: 'last_login', label: t('admin.users.colLastLogin'), render: u => (
                <span className="text-xs text-gray-600">
                  {u.last_login_at ? new Date(u.last_login_at).toLocaleDateString('sr') : '—'}
                </span>
              )},
              { key: 'actions', label: '', render: u => (
                <div className="flex gap-1">
                  <button className="btn-ghost py-1 px-2" onClick={() => setModal(u)} title={t('admin.edit')}>
                    <Edit size={13} />
                  </button>
                  <button className="btn-ghost py-1 px-2 text-brand-400 hover:text-brand-300"
                    onClick={() => setModal({ _changePw: true, ...u })} title={t('admin.users.changePw')}>
                    <Key size={13} />
                  </button>
                  <button className="btn-ghost py-1 px-2 text-red-500 hover:text-red-400"
                    onClick={() => setDelConfirm(u)} title={t('admin.delete')}>
                    <Trash2 size={13} />
                  </button>
                </div>
              )},
            ]}
            rows={users}
          />
        </div>
      )}

      {/* Edit / kreiraj modal */}
      <Modal
        open={!!modal && !modal?._changePw}
        onClose={() => setModal(null)}
        title={modal === 'add' ? t('admin.users.new') : t('admin.users.editTitle', { name: modal?.username })}>
        {modal && !modal._changePw && (
          <UserForm
            operator={modal === 'add' ? null : modal}
            tenants={tenants}
            onSave={() => { setModal(null); fetchAll(); }}
            onClose={() => setModal(null)}
          />
        )}
      </Modal>

      {/* Promena lozinke modal */}
      <Modal
        open={!!modal?._changePw}
        onClose={() => setModal(null)}
        title={t('admin.users.changePw')}>
        {modal?._changePw && (
          <ChangePasswordForm
            operator={modal}
            onSave={() => { setModal(null); fetchAll(); }}
            onClose={() => setModal(null)}
          />
        )}
      </Modal>

      {/* Brisanje */}
      <ConfirmDialog
        open={!!delConfirm}
        title={t('admin.users.delTitle')}
        message={t('admin.users.delMsg', { name: delConfirm?.username })}
        danger
        onConfirm={() => handleDelete(delConfirm.id)}
        onCancel={() => setDelConfirm(null)}
      />
    </div>
  );
}
