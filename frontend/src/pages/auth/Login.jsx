// src/pages/auth/Login.jsx
import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Server, Eye, EyeOff } from 'lucide-react';
import useAuthStore from '../../store/authStore';
import { Alert, Spinner } from '../../components/ui';
import { useTranslation } from 'react-i18next';   // I18N_V1
import clsx from 'clsx';
import { LANGUAGES } from '../../i18n';

export default function Login() {
  const [form, setForm]     = useState({ username: '', password: '' });
  const [showPw, setShowPw] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError]   = useState('');
  const { login }   = useAuthStore();
  const navigate    = useNavigate();
  const { t, i18n } = useTranslation();

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!form.username || !form.password) { setError(t('login.fillBoth')); return; }
    setError(''); setLoading(true);
    try {
      await login(form.username, form.password);
      navigate('/dashboard');
    } catch (err) {
      setError(err.response?.data?.detail || t('login.error'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-950 p-4">
      <div className="w-full max-w-sm">
        {/* Logo */}
        <div className="flex flex-col items-center mb-8">
          <div className="w-12 h-12 bg-brand-600 rounded-xl flex items-center justify-center mb-3">
            <Server size={24} className="text-white" />
          </div>
          <h1 className="text-xl font-semibold text-gray-100">Server Manager</h1>
          <p className="text-sm text-gray-500 mt-1">{t('login.subtitle')}</p>
        </div>

        <form onSubmit={handleSubmit} className="card space-y-4">
          {error && <Alert type="error" message={error} onClose={() => setError('')} />}

          <div>
            <label className="label">{t('login.username')}</label>
            <input className="input" type="text" autoFocus autoComplete="username"
              placeholder="superadmin"
              value={form.username}
              onChange={e => setForm(f => ({ ...f, username: e.target.value }))} />
          </div>

          <div>
            <label className="label">{t('login.password')}</label>
            <div className="relative">
              <input className="input pr-10" type={showPw ? 'text' : 'password'}
                autoComplete="current-password"
                placeholder="••••••••••"
                value={form.password}
                onChange={e => setForm(f => ({ ...f, password: e.target.value }))} />
              <button type="button" className="absolute right-3 top-2.5 text-gray-500 hover:text-gray-300"
                onClick={() => setShowPw(v => !v)}>
                {showPw ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          </div>

          <button type="submit" className="btn-primary w-full justify-center py-2.5" disabled={loading}>
            {loading ? <Spinner size={16} /> : t('login.submit')}
          </button>
        </form>

        {/* I18N_V1: jezik pre prijave (posle prijave vazi jezik iz korisnickog naloga) */}
        <div className="flex justify-center gap-1 mt-6">
          {LANGUAGES.map(l => (
            <button key={l.code} type="button" title={l.label}
              className={clsx('px-2 py-0.5 rounded text-xs font-medium uppercase transition-colors',
                i18n.language === l.code ? 'bg-gray-800 text-gray-200' : 'text-gray-600 hover:text-gray-300')}
              onClick={() => i18n.changeLanguage(l.code)}>
              {l.code}
            </button>
          ))}
        </div>
        <p className="text-center text-xs text-gray-700 mt-3">
          Server Manager v{__APP_VERSION__}
        </p>
      </div>
    </div>
  );
}
