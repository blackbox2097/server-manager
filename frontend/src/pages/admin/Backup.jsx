// src/pages/admin/Backup.jsx
import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Database, Download, Trash2, Upload, RotateCcw,
  AlertTriangle, Loader2, KeyRound
} from 'lucide-react';
import api from '../../services/api';
import { Modal, Alert, Spinner, ConfirmDialog, Badge } from '../../components/ui';
import { Trans, useTranslation } from 'react-i18next';   // I18N_V1

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// BACKUP_KEY_V1: backup lozinka stiti ENCRYPTION_KEY koji ide u svaki *.smbak backup
function KeyBadge({ b }) {
  const { t } = useTranslation();   // I18N_V1
  if (b.format === 'dump') return <span title={t('admin.backup.kOld')}><Badge color="gray">{t('admin.backup.kOldBadge')}</Badge></span>;
  if (b.format === 'invalid') return <Badge color="red">{t('admin.backup.kInvalid')}</Badge>;
  if (b.keyMatches === false) return <span title={t('admin.backup.kOther')}><Badge color="yellow">{t('admin.backup.kOtherBadge')}</Badge></span>;
  return <span title={t('admin.backup.kOk')}><Badge color="green">{t('admin.backup.kOkBadge')}</Badge></span>;
}

function PassphraseModal({ isSet, onClose, onDone }) {
  const { t } = useTranslation();   // I18N_V1
  const [acc, setAcc] = useState('');
  const [p1, setP1] = useState('');
  const [p2, setP2] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const valid = p1.length >= 12 && p1 === p2;
  const save = async () => {
    setSaving(true); setError('');
    try {
      await api.put('/admin/backup/settings', { accountPassword: acc, passphrase: p1 });
      onDone();
    } catch (err) {
      setError(err.response?.data?.detail || t('admin.backup.saveFailed'));
      setSaving(false);
    }
  };
  return (
    <Modal open={true} onClose={onClose} title={isSet ? t('admin.backup.pwChange') : t('admin.backup.pwSetTitle')}>
      <div className="space-y-3">
        {error && <Alert type="error" message={error} />}
        <div className="bg-yellow-900/20 border border-yellow-800/50 rounded-lg p-3 text-xs text-yellow-300 space-y-1">
          <p>{t('admin.backup.pwInfo')}</p>
          {isSet && <p>{t('admin.backup.pwInfoChange')}</p>}
        </div>
        <div>
          <label className="label">{t('admin.backup.accountPw')}</label>
          <input className="input" type="password" value={acc} onChange={e => setAcc(e.target.value)} autoComplete="current-password" />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label">{t('admin.backup.bpw')}</label>
            <input className="input" type="password" value={p1} onChange={e => setP1(e.target.value)} autoComplete="new-password" />
          </div>
          <div>
            <label className="label">{t('admin.backup.bpw2')}</label>
            <input className="input" type="password" value={p2} onChange={e => setP2(e.target.value)} autoComplete="new-password" />
          </div>
        </div>
        {p2 && p1 !== p2 && <p className="text-xs text-red-400">{t('admin.backup.pwMismatch')}</p>}
        <div className="flex justify-end gap-2 pt-2">
          <button className="btn-secondary" onClick={onClose} disabled={saving}>{t('common.cancel')}</button>
          <button className="btn-primary" onClick={save} disabled={!valid || saving}>
            {saving ? <Spinner size={14} /> : t('common.save')}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function RestoreModal({ backup, onClose, onDone }) {
  const { t } = useTranslation();   // I18N_V1
  const [summary, setSummary]     = useState(null);
  const [loading, setLoading]     = useState(true);
  const [confirmText, setConfirmText] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const needsPass = backup.keyIncluded && backup.keyMatches === false;
  const [restoring, setRestoring] = useState(false);
  const [error, setError]         = useState('');
  const [initiated, setInitiated] = useState(false);

  useEffect(() => {
    api.get('/admin/backup/summary')
       .then(({ data }) => setSummary(data))
       .catch(() => setError(t('admin.backup.stateError')))
       .finally(() => setLoading(false));
  }, []);

  const handleRestore = async () => {
    if (confirmText !== 'RESTORE') return;
    setRestoring(true); setError('');
    try {
      await api.post(`/admin/backup/${backup.filename}/restore`,
        { confirmText, passphrase: needsPass ? passphrase : undefined });
      // RESTORE_V2: dalji tok prikazuje RestoreGate (ekran napretka preko celog interfejsa)
      window.dispatchEvent(new Event('sm-restore-started'));
      setInitiated(true);
    } catch (err) {
      setError(err.response?.data?.detail || t('admin.backup.restoreFailed'));
      setRestoring(false);
    }
  };

  return (
    <Modal open={true} onClose={initiated ? () => {} : onClose} title={t('admin.backup.restoreTitle')}>
      {loading ? (
        <div className="flex justify-center py-8"><Spinner size={24} className="text-brand-500" /></div>
      ) : initiated ? (
        <div className="text-center py-6 space-y-3">
          <Loader2 size={32} className="mx-auto text-brand-500 animate-spin" />
          <p className="text-sm text-gray-300">{t('admin.backup.restoreStarted')}</p>
        </div>
      ) : (
        <div className="space-y-4">
          {error && <Alert type="error" message={error} />}

          <div className="bg-red-900/20 border border-red-800/50 rounded-lg p-3 flex gap-2">
            <AlertTriangle size={18} className="text-red-500 flex-shrink-0 mt-0.5" />
            <div className="text-sm text-red-300">
              <p className="font-medium">{t('admin.backup.wipe')}</p>
              <p className="text-xs text-red-400/80 mt-1">{t('admin.backup.wipeSub')}</p>
            </div>
          </div>

          <div className="text-sm">
            <p className="text-gray-400 mb-1">{t('admin.backup.file')}</p>
            <p className="font-mono text-xs text-gray-300">{backup.filename}</p>
            <p className="text-xs text-gray-600">{new Date(backup.createdAt).toLocaleString('sr')} · {formatSize(backup.sizeBytes)}{backup.appVersion ? ` · v${backup.appVersion}` : ''}</p>
          </div>

          {backup.format === 'dump' && (
            <p className="text-xs text-yellow-400">
              {t('admin.backup.oldFormat')}
            </p>
          )}
          {needsPass && (
            <div className="space-y-2">
              <p className="text-xs text-yellow-400">
                {t('admin.backup.otherKey')}
              </p>
              <div>
                <label className="label">{t('admin.backup.oldPw')}</label>
                <input className="input" type="password" value={passphrase}
                  onChange={e => setPassphrase(e.target.value)} autoComplete="off" />
              </div>
            </div>
          )}

          {summary && (
            <div className="text-sm">
              <p className="text-gray-400 mb-1.5">{t('admin.backup.current')}</p>
              <div className="grid grid-cols-3 gap-2 text-xs">
                <div className="bg-gray-800/50 rounded-lg px-2 py-1.5"><span className="text-gray-500">{t('admin.backup.sTenants')}</span> <span className="text-gray-200">{summary.tenants ?? '—'}</span></div>
                <div className="bg-gray-800/50 rounded-lg px-2 py-1.5"><span className="text-gray-500">{t('admin.backup.sServers')}</span> <span className="text-gray-200">{summary.servers ?? '—'}</span></div>
                <div className="bg-gray-800/50 rounded-lg px-2 py-1.5"><span className="text-gray-500">{t('admin.backup.sUsers')}</span> <span className="text-gray-200">{summary.users ?? '—'}</span></div>
                <div className="bg-gray-800/50 rounded-lg px-2 py-1.5"><span className="text-gray-500">{t('admin.backup.sScripts')}</span> <span className="text-gray-200">{summary.scripts ?? '—'}</span></div>
                <div className="bg-gray-800/50 rounded-lg px-2 py-1.5"><span className="text-gray-500">{t('admin.backup.sExec')}</span> <span className="text-gray-200">{summary.executions ?? '—'}</span></div>
                <div className="bg-gray-800/50 rounded-lg px-2 py-1.5"><span className="text-gray-500">{t('admin.backup.sKeys')}</span> <span className="text-gray-200">{summary.sshKeys ?? '—'}</span></div>
              </div>
            </div>
          )}

          <div>
            <label className="label"><Trans i18nKey="admin.backup.confirm" components={{ b: <span className="font-mono text-red-400" /> }} /></label>
            <input className="input" value={confirmText} onChange={e => setConfirmText(e.target.value)}
              placeholder="RESTORE" autoComplete="off" />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button className="btn-secondary" onClick={onClose} disabled={restoring}>{t('common.cancel')}</button>
            <button className="btn-danger" onClick={handleRestore} disabled={confirmText !== 'RESTORE' || (needsPass && !passphrase) || restoring}>
              {restoring ? <Spinner size={14} /> : t('admin.backup.restoreBtn')}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}

export default function Backup() {
  const { t } = useTranslation();   // I18N_V1
  const [backups, setBackups] = useState([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [delConfirm, setDelConfirm] = useState(null);
  const [restoreTarget, setRestoreTarget] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [keySettings, setKeySettings] = useState(null);
  const [passOpen, setPassOpen] = useState(false);
  const fileInputRef = useRef(null);
  const fetchKeySettings = useCallback(() => {
    api.get('/admin/backup/settings').then(({ data }) => setKeySettings(data)).catch(() => {});
  }, []);
  useEffect(() => { fetchKeySettings(); }, [fetchKeySettings]);
  const passOk = keySettings?.passphraseSet && keySettings?.keyMatches !== false;

  const fetchBackups = useCallback(async () => {
    try {
      const { data } = await api.get('/admin/backup');
      setBackups(data);
    } catch {}
    setLoading(false);
  }, []);

  useEffect(() => { fetchBackups(); }, [fetchBackups]);

  const handleCreate = async () => {
    setCreating(true); setError(''); setSuccess('');
    try {
      await api.post('/admin/backup');
      setSuccess(t('admin.backup.created'));
      fetchBackups();
    } catch (err) {
      setError(err.response?.data?.detail || t('admin.backup.createFailed'));
    } finally {
      setCreating(false);
    }
  };

  // BACKUP_DL_V1: preuzimanje kroz api (Authorization zaglavlje) -- window.open ga ne salje ("Not authenticated")
  const [downloading, setDownloading] = useState(null);
  const handleDownload = async (filename) => {
    setDownloading(filename); setError('');
    try {
      const { data } = await api.get(`/admin/backup/${encodeURIComponent(filename)}/download`, { responseType: 'blob' });
      const url = URL.createObjectURL(data);
      const a = document.createElement('a');
      a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err) {
      setError(t('admin.backup.downloadFailed', { code: err.response?.status ? ` (HTTP ${err.response.status})` : '' }));
    } finally {
      setDownloading(null);
    }
  };

  const handleDelete = async (filename) => {
    try {
      await api.delete(`/admin/backup/${filename}`);
      setBackups(prev => prev.filter(b => b.filename !== filename));
      setDelConfirm(null);
    } catch (err) {
      setDelConfirm(null);
      setError(err.response?.data?.detail || t('admin.backup.deleteFailed'));
    }
  };

  const handleUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true); setError(''); setSuccess('');
    try {
      const fd = new FormData();
      fd.append('file', file);
      await api.post('/admin/backup/upload', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      setSuccess(t('admin.backup.uploaded'));
      fetchBackups();
    } catch (err) {
      setError(err.response?.data?.detail || t('admin.backup.uploadFailed'));
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  return (
    <div className="space-y-4 max-w-2xl">
      <div>
        <h1 className="text-lg font-semibold text-gray-100 flex items-center gap-2">
          <Database size={18} /> {t('admin.backup.title')}
        </h1>
        <p className="text-sm text-gray-500">{t('admin.backup.subtitle')}</p>
      </div>

      {error   && <Alert type="error"   message={error}   onClose={() => setError('')} />}
      {success && <Alert type="success" message={success} onClose={() => setSuccess('')} />}

      <div className="card flex items-center justify-between">
        <div>
          <p className="text-sm font-medium text-gray-200 flex items-center gap-2">
            <KeyRound size={14} /> {t('admin.backup.bpwTitle')}
            {keySettings && (passOk
              ? <Badge color="green">{t('admin.backup.bpwOk')}</Badge>
              : keySettings.passphraseSet
                ? <Badge color="yellow">{t('admin.backup.bpwOther')}</Badge>
                : <Badge color="red">{t('admin.backup.bpwNone')}</Badge>)}
          </p>
          <p className="text-xs text-gray-500">
            {t('admin.backup.bpwDesc')}
            {keySettings?.updatedAt ? `${t('admin.backup.changed', { when: new Date(keySettings.updatedAt).toLocaleString('sr') })}${keySettings.updatedBy ? ` (${keySettings.updatedBy})` : ''}` : ''}
          </p>
        </div>
        <button className="btn-secondary" onClick={() => setPassOpen(true)}>
          {keySettings?.passphraseSet ? t('admin.backup.change') : t('admin.backup.set')}
        </button>
      </div>

      <div className="card flex items-center justify-between">
        <div>
          <p className="text-sm font-medium text-gray-200">{t('admin.backup.createNow')}</p>
          <p className="text-xs text-gray-500">
            {passOk
              ? t('admin.backup.createDesc')
              : t('admin.backup.createNeedPw')}
          </p>
        </div>
        <button className="btn-primary" onClick={handleCreate} disabled={creating || !passOk}>
          {creating ? <Spinner size={14} /> : <><Database size={14} /> {t('admin.backup.backupNow')}</>}
        </button>
      </div>

      <div className="card flex items-center justify-between">
        <div>
          <p className="text-sm font-medium text-gray-200">{t('admin.backup.upload')}</p>
          <p className="text-xs text-gray-500">{t('admin.backup.uploadDesc')}</p>
        </div>
        <button className="btn-secondary" onClick={() => fileInputRef.current?.click()} disabled={uploading}>
          {uploading ? <Spinner size={14} /> : <><Upload size={14} /> {t('admin.backup.uploadBtn')}</>}
        </button>
        <input ref={fileInputRef} type="file" accept=".smbak,.dump" className="hidden" onChange={handleUpload} />
      </div>

      <div className="card p-0 overflow-hidden">
        <div className="px-4 py-3 border-b border-gray-800">
          <p className="text-sm font-medium text-gray-300">{t('admin.backup.saved', { count: backups.length })}</p>
        </div>
        {loading ? (
          <div className="flex justify-center py-8"><Spinner size={24} className="text-brand-500" /></div>
        ) : backups.length === 0 ? (
          <div className="py-8 text-center text-gray-600 text-sm">{t('admin.backup.none')}</div>
        ) : (
          <div className="divide-y divide-gray-800/50">
            {backups.map(b => (
              <div key={b.filename} className="flex items-center justify-between px-4 py-3">
                <div className="min-w-0">
                  <p className="text-sm text-gray-300 font-mono truncate">{b.filename}</p>
                  <p className="text-xs text-gray-600 flex items-center gap-2">
                    <span>{new Date(b.createdAt).toLocaleString('sr')} · {formatSize(b.sizeBytes)}{b.appVersion ? ` · v${b.appVersion}` : ''}</span>
                    <KeyBadge b={b} />
                  </p>
                </div>
                <div className="flex items-center gap-1 flex-shrink-0">
                  <button className="btn-ghost py-1 px-2" onClick={() => handleDownload(b.filename)} title={t('admin.backup.download')}
                    disabled={downloading === b.filename}>
                    {downloading === b.filename ? <Spinner size={14} /> : <Download size={14} />}
                  </button>
                  <button className="btn-ghost py-1 px-2 text-yellow-500 hover:text-yellow-400"
                    onClick={() => setRestoreTarget(b)} title={t('admin.backup.restoreThis')}>
                    <RotateCcw size={14} />
                  </button>
                  <button className="btn-ghost py-1 px-2 text-red-500 hover:text-red-400"
                    onClick={() => setDelConfirm(b)} title={t('admin.delete')}>
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {passOpen && (
        <PassphraseModal isSet={!!keySettings?.passphraseSet}
          onClose={() => setPassOpen(false)}
          onDone={() => { setPassOpen(false); setSuccess(t('admin.backup.pwSaved')); fetchKeySettings(); }} />
      )}

      {restoreTarget && (
        <RestoreModal
          backup={restoreTarget}
          onClose={() => setRestoreTarget(null)}
          onDone={() => setRestoreTarget(null)}
        />
      )}

      <ConfirmDialog
        open={!!delConfirm}
        title={t('admin.backup.delTitle')}
        message={t('admin.backup.delMsg', { name: delConfirm?.filename })}
        danger
        onConfirm={() => handleDelete(delConfirm.filename)}
        onCancel={() => setDelConfirm(null)}
      />
    </div>
  );
}
