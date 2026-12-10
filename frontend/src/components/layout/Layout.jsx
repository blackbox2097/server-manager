// src/components/layout/Layout.jsx
import React, { useState, useEffect, useRef } from 'react';   // MENU_DISMISS_V1
import { NavLink, useNavigate, useLocation } from 'react-router-dom';
import {
  Server, Activity, Terminal, BookOpen, Users,
  ChevronDown, LogOut, Shield, Menu, X, KeyRound, RefreshCw, Key, Clock, Bell, Mail, FileText, Database, Zap, Router, BatteryCharging, HardDrive, Boxes, Building2, Warehouse, LayoutDashboard, List, Workflow, PackageCheck, Languages
} from 'lucide-react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';   // I18N_V1
import { LANGUAGES } from '../../i18n';
import useAuthStore from '../../store/authStore';
import api from '../../services/api';
import { Modal, Alert, Spinner, useDismiss, useCardStagger } from '../ui';   // CARD_STAGGER_V1
import HelpBox from '../HelpBox';

// Sidebar: stavka ({ to }) ili grupa ({ id, label, items }) -- redosled je redosled u meniju.
// Grupe se otvaraju/zatvaraju (stanje u localStorage po id-u); aktivna grupa je uvek otvorena.
// I18N_V1: label je kljuc prevoda (nav.*); id grupe je stari srpski naziv, da zapamceno stanje ostane.
const nav = [
  { to: '/dashboard', icon: LayoutDashboard, label: 'nav.dashboard' },
  { id: 'Serveri', label: 'nav.servers', icon: Server, items: [
    { to: '/servers',    icon: List,     label: 'nav.serverList' },
    { to: '/monitoring', icon: Activity, label: 'nav.monitoring' },
    { to: '/ssh-keys',   icon: Key,      label: 'nav.sshKeys' },
  ] },
  { to: '/network-devices', icon: Router, label: 'nav.networkDevices' },
  { to: '/ups', icon: BatteryCharging, label: 'nav.ups' },
  { to: '/nas', icon: HardDrive, label: 'nav.nas' },   // NAS_V1
  // SCHED_UNIFIED_V1 (3.12.2026): Patching pod Operacijama; "Zakazano" -> objedinjeno "Zakazivanje"
  { id: 'Operacije', label: 'nav.operations', icon: Workflow, items: [
    { to: '/scripts',    icon: BookOpen,     label: 'nav.scripts' },
    { to: '/execute',    icon: Terminal,     label: 'nav.execute' },
    { to: '/patching',   icon: PackageCheck, label: 'nav.patching' },
    { to: '/schedules',  icon: Clock,        label: 'nav.scheduling' },
    { to: '/automation', icon: Zap,          label: 'nav.automation' },
  ]},
  { to: '/alerts', icon: Bell,     label: 'nav.alerts' },
  { to: '/logs',   icon: FileText, label: 'nav.logs' },
  { id: 'Infrastruktura', label: 'nav.infrastructure', icon: Building2, items: [
    { to: '/infra', icon: Warehouse, label: 'nav.sites' },
    { to: '/device-models', icon: Boxes, label: 'nav.deviceModels', superadminOnly: true },
  ] },
];

const adminItems = [
  { to: '/admin/tenants', icon: Shield,   label: 'nav.tenants' },
  { to: '/admin/users',   icon: Users,    label: 'nav.operators' },
  { to: '/admin/smtp',    icon: Mail,     label: 'nav.smtp' },
  { to: '/admin/logs',    icon: FileText, label: 'nav.logsAll' },
  { to: '/admin/backup',  icon: Database, label: 'nav.backup' },
];

// ── Change password modal ─────────────────────────────────────────────────────
function ChangePasswordModal({ open, onClose }) {
  const { t } = useTranslation();
  const [form, setForm]       = useState({ currentPassword: '', newPassword: '', confirmPassword: '' });
  const [saving, setSaving]   = useState(false);
  const [error, setError]     = useState('');
  const [success, setSuccess] = useState(false);

  const handleSave = async () => {
    setError('');
    if (!form.currentPassword || !form.newPassword) { setError(t('password.allRequired')); return; }
    if (form.newPassword.length < 10) { setError(t('password.minLength')); return; }
    if (form.newPassword !== form.confirmPassword) { setError(t('password.mismatch')); return; }
    setSaving(true);
    try {
      await api.post('/auth/change-password', {
        currentPassword: form.currentPassword,
        newPassword:     form.newPassword,
      });
      setSuccess(true);
      setTimeout(() => {
        onClose();
        setSuccess(false);
        setForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
      }, 1500);
    } catch (err) {
      setError(err.response?.data?.detail || err.response?.data?.error || t('password.error'));
    } finally {
      setSaving(false);
    }
  };

  const handleClose = () => {
    setForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
    setError('');
    setSuccess(false);
    onClose();
  };

  return (
    <Modal open={open} onClose={handleClose} title={t('password.title')}
      footer={<>
        <button className="btn-secondary" onClick={handleClose}>{t('common.cancel')}</button>
        <button className="btn-primary" onClick={handleSave} disabled={saving || success}>
          {saving ? <Spinner size={14} /> : t('common.save')}
        </button>
      </>}>
      <div className="space-y-3">
        {error   && <Alert type="error"   message={error} onClose={() => setError('')} />}
        {success && <Alert type="success" message={t('password.changed')} />}
        <div>
          <label className="label">{t('password.current')}</label>
          <input className="input" type="password" value={form.currentPassword}
            onChange={e => setForm(f => ({ ...f, currentPassword: e.target.value }))} />
        </div>
        <div>
          <label className="label">{t('password.new')}</label>
          <input className="input" type="password" value={form.newPassword}
            onChange={e => setForm(f => ({ ...f, newPassword: e.target.value }))} />
        </div>
        <div>
          <label className="label">{t('password.confirmNew')}</label>
          <input className="input" type="password" value={form.confirmPassword}
            onChange={e => setForm(f => ({ ...f, confirmPassword: e.target.value }))} />
        </div>
      </div>
    </Modal>
  );
}

// ── Tenant selector ───────────────────────────────────────────────────────────
function TopTenantSelector({ tenants, activeTenant, setActiveTenant, onRefresh, loading }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const boxRef = useRef(null);
  useDismiss(open, () => setOpen(false), boxRef);

  return (
    <div className="flex items-center gap-2 px-4 lg:px-6 py-2.5 border-b border-gray-800 flex-shrink-0">
      <span className="text-xs text-gray-600 flex-shrink-0">{t('tenant.label')}</span>
      <div className="relative" ref={boxRef}>
        <button
          onClick={() => setOpen(o => !o)}
          className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-gray-800 hover:bg-gray-700 text-sm transition-colors">
          {activeTenant ? (
            <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: activeTenant.color || '#6366f1' }} />
          ) : (
            <span className="w-2 h-2 rounded-full flex-shrink-0 bg-gray-600" />
          )}
          <span className="text-gray-100">{activeTenant?.name || t('tenant.choose')}</span>
          <ChevronDown size={14} className="text-gray-500 flex-shrink-0" />
        </button>

        {open && (
          <div className="dropdown-down absolute top-full left-0 mt-1 z-20 min-w-[200px]">   {/* NAV_MENU_V1 */}
           <div className="max-h-48 overflow-y-auto rounded-lg">
            {tenants.length === 0 ? (
              <div className="px-3 py-2 text-xs text-gray-600">{t('tenant.none')}</div>
            ) : (
              tenants.map(tn => (
                <button key={tn.id}
                  className={clsx(
                    'w-full flex items-center gap-2 px-3 py-2 text-sm transition-colors text-left',
                    activeTenant?.id === tn.id ? 'bg-brand-900/50 text-brand-300' : 'text-gray-300 hover:bg-gray-700/60'
                  )}
                  onClick={() => { setActiveTenant(tn); setOpen(false); }}>
                  <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: tn.color || '#6366f1' }} />
                  <span className="flex-1 truncate">{tn.name}</span>
                  {activeTenant?.id === tn.id && <span className="text-xs text-brand-500">✓</span>}
                </button>
              ))
            )}
           </div>
          </div>
        )}
      </div>
      <button onClick={onRefresh} className="text-gray-700 hover:text-gray-400 transition-colors flex-shrink-0" title={t('tenant.refresh')}>
        <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
      </button>
    </div>
  );
}

// ── Glavna Layout komponenta ──────────────────────────────────────────────────
export default function Layout({ children }) {
  const { user, tenants, activeTenant, setActiveTenant, logout, setLanguage } = useAuthStore();
  const navigate = useNavigate();
  const { t, i18n } = useTranslation();   // I18N_V1

  const [sideOpen,     setSideOpen]     = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const userMenuRef = useRef(null);
  const mainRef = useRef(null);
  useCardStagger(mainRef, activeTenant?.id || null);
  useDismiss(userMenuOpen, () => setUserMenuOpen(false), userMenuRef);
  const [changePwOpen, setChangePwOpen] = useState(false);
  const [refreshing,   setRefreshing]   = useState(false);
  const [caOpen,       setCaOpen]       = useState(false);   // WEBPROXY_TLS_V1
  const [caError,      setCaError]      = useState('');
  const downloadCa = async () => {
    setCaError('');
    try {
      const { data } = await api.get('/webproxy/ca.crt', { responseType: 'blob' });
      const url = URL.createObjectURL(data);
      const a = document.createElement('a');
      a.href = url; a.download = 'ServerManager-CA.crt'; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      let msg = t('ca.unavailable');
      try { msg = JSON.parse(await e.response.data.text()).detail || msg; } catch {}
      setCaError(msg);
    }
  };

  const isSuperadmin = user?.role === 'superadmin';
  const location = useLocation();
  const hideTenantSelector = location.pathname === '/dashboard' || location.pathname.startsWith('/admin');

  // Osvezi listu tenanata (korisno kad superadmin doda novi tenant)
  const refreshTenants = async () => {
    setRefreshing(true);
    try {
      const { data } = await api.get('/auth/me');
      // Azuriraj store sa novim tenantima
      useAuthStore.setState({ tenants: data.tenants || [] });
      // Ako aktivni tenant nije vise u listi, resetuj
      if (activeTenant && !data.tenants.find(t => t.id === activeTenant.id)) {
        setActiveTenant(data.tenants[0] || null);
      }
      // Ako nema aktivnog a ima tenanata, postavi prvi
      if (!activeTenant && data.tenants.length > 0) {
        setActiveTenant(data.tenants[0]);
      }
    } catch {}
    setRefreshing(false);
  };

  // I18N_V1: jezik iz baze -- ako je promenjen na drugom racunaru, preuzmi ga
  useEffect(() => {
    api.get('/auth/me').then(({ data }) => {
      const lang = data?.user?.language;
      if (lang && lang !== useAuthStore.getState().user?.language) {
        useAuthStore.setState(st => ({ user: st.user ? { ...st.user, language: lang } : st.user }));
        i18n.changeLanguage(lang);
      }
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Automatski osvezi kad nema aktivnog tenanta a ima ih u listi
  useEffect(() => {
    if (!activeTenant && tenants.length > 0) {
      setActiveTenant(tenants[0]);
    }
  }, [tenants]);

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  const NavItem = ({ to, icon: Icon, label }) => (
    <NavLink to={to} onClick={() => setSideOpen(false)}
      className={({ isActive }) =>
        clsx('flex items-center gap-3 px-3 py-2 rounded-lg text-sm transition-colors',
          isActive
            ? 'nav-active text-white'   /* NAV_MENU_V1 */
            : 'text-gray-400 hover:text-gray-100 hover:bg-gray-800')}>
      <Icon size={16} />
      {t(label)}
    </NavLink>
  );

  const [openGroups, setOpenGroups] = useState(() => {
    try { return JSON.parse(localStorage.getItem('sm-nav-groups') || '{}'); } catch { return {}; }
  });
  const toggleGroup = (id) => setOpenGroups(p => {
    const n = { ...p, [id]: !(p[id] ?? true) };
    try { localStorage.setItem('sm-nav-groups', JSON.stringify(n)); } catch {}
    return n;
  });
  const NavGroup = ({ id, label, icon: Icon, items: all }) => {
    const items = all.filter(i => !i.superadminOnly || isSuperadmin);
    const active = items.some(i => location.pathname.startsWith(i.to));
    const open = active || (openGroups[id] ?? true);
    return (
      <div>
        <button onClick={() => toggleGroup(id)}
          className="w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm text-gray-400 hover:text-gray-100 hover:bg-gray-800 transition-colors">
          <Icon size={16} />
          <span className="flex-1 text-left">{t(label)}</span>
          <ChevronDown size={14} className={clsx('transition-transform duration-300', !open && '-rotate-90')} />
        </button>
        {/* NAV_ANIM_V1: stavke su uvek u DOM-u; visina 0fr<->1fr se glatko menja, inert sklanja zatvorene iz Tab-a */}
        <div className="nav-collapse" data-open={open ? '' : undefined} inert={open ? undefined : ''}>
          <div className="overflow-hidden">
            <div className="ml-4 pl-2 border-l border-gray-800 space-y-0.5 mt-0.5">
              {items.map(i => <NavItem key={i.to} {...i} />)}
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="flex h-screen overflow-hidden">
      {sideOpen && (
        <div className="fixed inset-0 z-20 bg-black/60 lg:hidden" onClick={() => setSideOpen(false)} />
      )}

      {/* Sidebar */}
      <aside className={clsx(
        'fixed lg:static inset-y-0 left-0 z-30 w-60 flex-shrink-0 flex flex-col',
        'bg-gray-950 border-r border-gray-800 transition-transform duration-200',
        sideOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
      )}>
        {/* Logo */}
        <div className="flex items-center gap-3 px-4 py-4 border-b border-gray-800">
          <div className="w-7 h-7 bg-brand-600 rounded-lg flex items-center justify-center">
            <Server size={14} className="text-white" />
          </div>
          {/* SM_VERSION_V1 */}
          <div className="leading-tight">
            <span className="block font-semibold text-gray-100 text-sm">Server Manager</span>
            <span className="block text-[10px] text-gray-600" title={t('nav.version')}>v{__APP_VERSION__}</span>
          </div>
          <button className="ml-auto lg:hidden text-gray-500" onClick={() => setSideOpen(false)}>
            <X size={18} />
          </button>
        </div>

        {/* Navigacija */}
        <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-0.5">
          {/* NAV_ANIM_V1: NavGroup se zove kao funkcija -- kao <NavGroup/> bi se pri svakom renderu Layout-a
              montirao iznova (nova komponenta svaki put) i animacija ne bi imala od cega da krene */}
          {nav.map(e => e.items
            ? <React.Fragment key={e.id}>{NavGroup(e)}</React.Fragment>
            : <NavItem key={e.to} {...e} />)}

          {isSuperadmin && (
            <>
              <div className="pt-4 pb-1 px-1">
                <p className="text-xs font-medium text-gray-600 uppercase tracking-wider">{t('nav.admin')}</p>
              </div>
              {adminItems.map(item => <NavItem key={item.to} {...item} />)}
            </>
          )}
        </nav>

        {/* User meni */}
        <div className="p-3 border-t border-gray-800">
          <div className="relative" ref={userMenuRef}>
            <button
              onClick={() => setUserMenuOpen(o => !o)}
              className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-gray-800 transition-colors">
              <div className="w-7 h-7 rounded-full bg-brand-600/30 flex items-center justify-center text-xs font-medium text-brand-400 flex-shrink-0">
                {user?.username?.[0]?.toUpperCase()}
              </div>
              <div className="flex-1 min-w-0 text-left">
                <p className="text-xs font-medium text-gray-200 truncate">{user?.username}</p>
                <p className="text-xs text-gray-600">{isSuperadmin ? t('user.superadmin') : t('user.operator')}</p>
              </div>
              <ChevronDown size={14} className="text-gray-600 flex-shrink-0" />
            </button>

            {userMenuOpen && (
              <div className="dropdown-up absolute bottom-full left-0 right-0 mb-1 z-10">   {/* NAV_MENU_V1 */}
               <div className="rounded-lg overflow-hidden">
                <button
                  className="w-full flex items-center gap-2 px-3 py-2.5 text-sm text-gray-300 hover:bg-gray-700/60 transition-colors"
                  onClick={() => { setChangePwOpen(true); setUserMenuOpen(false); }}>
                  <KeyRound size={14} className="text-gray-500" />
                  {t('user.changePassword')}
                </button>
                <button
                  className="w-full flex items-center gap-2 px-3 py-2.5 text-sm text-gray-300 hover:bg-gray-700 transition-colors"
                  onClick={() => { setCaOpen(true); setUserMenuOpen(false); }}>
                  <Shield size={14} className="text-gray-500" />
                  {t('user.caCert')}
                </button>
                {/* I18N_V1: izbor jezika */}
                <div className="flex items-center gap-2 px-3 py-2 border-t border-gray-700">
                  <Languages size={14} className="text-gray-500" />
                  <span className="text-xs text-gray-500 flex-1">{t('lang.label')}</span>
                  {LANGUAGES.map(l => (
                    <button key={l.code} title={l.label}
                      className={clsx('px-2 py-0.5 rounded text-xs font-medium uppercase transition-colors',
                        i18n.language === l.code ? 'bg-brand-600 text-white' : 'text-gray-400 hover:bg-gray-700')}
                      onClick={() => setLanguage(l.code)}>
                      {l.code}
                    </button>
                  ))}
                </div>
                <div className="border-t border-gray-700" />
                <button
                  className="w-full flex items-center gap-2 px-3 py-2.5 text-sm text-red-400 hover:bg-gray-700 transition-colors"
                  onClick={handleLogout}>
                  <LogOut size={14} />
                  {t('user.logout')}
                </button>
               </div>
              </div>
            )}
          </div>
        </div>
      </aside>

      {/* Main content */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <div className="flex items-center gap-3 px-4 py-3 border-b border-gray-800 lg:hidden">
          <button onClick={() => setSideOpen(true)} className="text-gray-400">
            <Menu size={20} />
          </button>
          <span className="font-medium text-sm">Server Manager</span>
        </div>
        {!hideTenantSelector && (
          <TopTenantSelector
            tenants={tenants}
            activeTenant={activeTenant}
            setActiveTenant={setActiveTenant}
            onRefresh={refreshTenants}
            loading={refreshing}
          />
        )}
        <main ref={mainRef} className="flex-1 overflow-y-auto overflow-x-hidden p-4 lg:p-6 min-w-0">
          {children}
        </main>
      </div>

      <ChangePasswordModal open={changePwOpen} onClose={() => setChangePwOpen(false)} />

      <Modal open={caOpen} onClose={() => setCaOpen(false)} title={t('user.caCert')}>

        <div className="space-y-4">

          <p className="text-sm text-gray-300">{t('ca.intro')}</p>

          {caError && <Alert type="error" message={caError} />}

          <button className="btn-primary" onClick={downloadCa}><Shield size={14} /> {t('ca.download')}</button>

          <HelpBox topic="webproxyCa" />

        </div>

      </Modal>
    </div>
  );
}
