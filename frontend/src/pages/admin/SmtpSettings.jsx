// src/pages/admin/SmtpSettings.jsx
import React, { useState, useEffect } from 'react';
import { Mail, Send } from 'lucide-react';
import api from '../../services/api';
import { Alert, Spinner } from '../../components/ui';
import { useTranslation } from 'react-i18next';   // I18N_V1

export default function SmtpSettings() {
  const { t } = useTranslation();   // I18N_V1
  const [form, setForm] = useState({
    host: '', port: 587, username: '', password: '',
    fromEmail: '', fromName: 'Server Manager', useTls: true,
  });
  const [passwordSet, setPasswordSet] = useState(false);
  const [loading,  setLoading]  = useState(true);
  const [saving,   setSaving]   = useState(false);
  const [error,    setError]    = useState('');
  const [success,  setSuccess]  = useState('');

  const [testEmail, setTestEmail]     = useState('');
  const [testing,   setTesting]       = useState(false);
  const [testResult, setTestResult]   = useState(null);

  useEffect(() => {
    api.get('/admin/smtp-settings')
       .then(({ data }) => {
         if (data.configured) {
           setForm(f => ({
             ...f,
             host: data.host || '', port: data.port || 587,
             username: data.username || '', password: '',
             fromEmail: data.from_email || '', fromName: data.from_name || 'Server Manager',
             useTls: data.use_tls ?? true,
           }));
           setPasswordSet(data.passwordSet);
         }
       })
       .catch(() => {})
       .finally(() => setLoading(false));
  }, []);

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));

  const handleSave = async () => {
    if (!form.host || !form.fromEmail) { setError(t('admin.smtp.required')); return; }
    setSaving(true); setError(''); setSuccess('');
    try {
      const payload = { ...form, port: form.port || 587, password: form.password || undefined };
      const { data } = await api.put('/admin/smtp-settings', payload);
      setPasswordSet(data.passwordSet);
      setForm(f => ({ ...f, port: f.port || 587, password: '' }));
      setSuccess(t('admin.smtp.saved'));
    } catch (err) {
      setError(err.response?.data?.detail || t('admin.smtp.saveError'));
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    if (!testEmail) return;
    setTesting(true); setTestResult(null);
    try {
      await api.post('/admin/smtp-settings/test', { to: testEmail });
      setTestResult({ ok: true, msg: t('admin.smtp.testSent', { to: testEmail }) });
    } catch (err) {
      setTestResult({ ok: false, msg: err.response?.data?.detail || t('admin.smtp.sendFailed') });
    } finally {
      setTesting(false);
    }
  };

  if (loading) return <div className="flex justify-center py-12"><Spinner size={28} className="text-brand-500" /></div>;

  return (
    <div className="space-y-4 max-w-xl">
      <div>
        <h1 className="text-lg font-semibold text-gray-100 flex items-center gap-2">
          <Mail size={18} /> {t('admin.smtp.title')}
        </h1>
        <p className="text-sm text-gray-500">{t('admin.smtp.subtitle')}</p>
      </div>

      <div className="card space-y-3">
        {error   && <Alert type="error"   message={error}   onClose={() => setError('')} />}
        {success && <Alert type="success" message={success} onClose={() => setSuccess('')} />}

        <div className="grid grid-cols-3 gap-3">
          <div className="col-span-2">
            <label className="label">{t('admin.smtp.host')}</label>
            <input className="input" value={form.host} onChange={e => set('host', e.target.value)}
              placeholder="smtp.gmail.com" />
          </div>
          <div>
            <label className="label">{t('admin.smtp.port')}</label>
            <input className="input" type="number" value={form.port}
              onChange={e => {
                const v = e.target.value;
                set('port', v === '' ? '' : (parseInt(v) || ''));
              }}
              onBlur={() => { if (!form.port) set('port', 587); }} />
            <p className="text-xs text-gray-600 mt-1">465=SSL, 587=STARTTLS</p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label">{t('admin.smtp.username')}</label>
            <input className="input" value={form.username} onChange={e => set('username', e.target.value)} />
          </div>
          <div>
            <label className="label">{t('admin.smtp.password')} {passwordSet && <span className="text-gray-600">{t('admin.smtp.pwSet')}</span>}</label>
            <input className="input" type="password" value={form.password}
              onChange={e => set('password', e.target.value)}
              placeholder={passwordSet ? t('admin.smtp.pwKeep') : ''} />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label">{t('admin.smtp.fromEmail')}</label>
            <input className="input" type="email" value={form.fromEmail}
              onChange={e => set('fromEmail', e.target.value)} placeholder="alerts@firma.com" />
          </div>
          <div>
            <label className="label">{t('admin.smtp.fromName')}</label>
            <input className="input" value={form.fromName} onChange={e => set('fromName', e.target.value)} />
          </div>
        </div>

        {form.port === 465 ? (
          <div className="text-xs text-gray-500 bg-gray-800/50 rounded-lg px-3 py-2">
            {t('admin.smtp.ssl465')}
          </div>
        ) : (
          <label className="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" className="accent-brand-500" checked={form.useTls}
              onChange={e => set('useTls', e.target.checked)} />
            <span className="text-sm text-gray-300">{t('admin.smtp.useTls')}</span>
          </label>
        )}

        <div className="flex justify-end pt-2">
          <button className="btn-primary" onClick={handleSave} disabled={saving}>
            {saving ? <Spinner size={14} /> : t('common.save')}
          </button>
        </div>
      </div>

      <div className="card space-y-3">
        <p className="text-sm font-medium text-gray-300">{t('admin.smtp.test')}</p>
        {testResult && <Alert type={testResult.ok ? 'success' : 'error'} message={testResult.msg} />}
        <div className="flex gap-2">
          <input className="input flex-1" type="email" placeholder={t('admin.smtp.testPh')}
            value={testEmail} onChange={e => setTestEmail(e.target.value)} />
          <button className="btn-secondary flex-shrink-0" onClick={handleTest} disabled={testing || !testEmail}>
            {testing ? <Spinner size={14} /> : <><Send size={14} /> {t('admin.smtp.sendTest')}</>}
          </button>
        </div>
      </div>
    </div>
  );
}
