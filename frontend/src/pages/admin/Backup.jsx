// src/pages/admin/Backup.jsx
import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Database, Download, Trash2, Upload, RotateCcw,
  AlertTriangle, Loader2, KeyRound
} from 'lucide-react';
import api from '../../services/api';
import { Modal, Alert, Spinner, ConfirmDialog, Badge } from '../../components/ui';

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// BACKUP_KEY_V1: backup lozinka stiti ENCRYPTION_KEY koji ide u svaki *.smbak backup
function KeyBadge({ b }) {
  if (b.format === 'dump') return <span title="Stari format: samo baza, bez kljuca za sifrovanje"><Badge color="gray">samo baza</Badge></span>;
  if (b.format === 'invalid') return <Badge color="red">neispravan</Badge>;
  if (b.keyMatches === false) return <span title="Napravljen sa drugim kljucem za sifrovanje -- restore trazi backup lozinku iz tog vremena"><Badge color="yellow">drugi ključ</Badge></span>;
  return <span title="Sadrzi bazu i kljuc za sifrovanje (zasticen backup lozinkom)"><Badge color="green">ključ uključen</Badge></span>;
}

function PassphraseModal({ isSet, onClose, onDone }) {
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
      setError(err.response?.data?.detail || 'Čuvanje nije uspelo');
      setSaving(false);
    }
  };
  return (
    <Modal open={true} onClose={onClose} title={isSet ? 'Promeni backup lozinku' : 'Podesi backup lozinku'}>
      <div className="space-y-3">
        {error && <Alert type="error" message={error} />}
        <div className="bg-yellow-900/20 border border-yellow-800/50 rounded-lg p-3 text-xs text-yellow-300 space-y-1">
          <p>Backup lozinka štiti ključ za šifrovanje koji ide u svaki backup. Aplikacija je ne čuva —
            sačuvaj je u password manageru. Bez nje se backup ne može vratiti na drugoj instalaciji.</p>
          {isSet && <p>Promena važi za nove backup-e. Postojeći backup-i ostaju zaštićeni lozinkom koja je važila kad su napravljeni.</p>}
        </div>
        <div>
          <label className="label">Lozinka tvog naloga</label>
          <input className="input" type="password" value={acc} onChange={e => setAcc(e.target.value)} autoComplete="current-password" />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label">Backup lozinka (min. 12 karaktera)</label>
            <input className="input" type="password" value={p1} onChange={e => setP1(e.target.value)} autoComplete="new-password" />
          </div>
          <div>
            <label className="label">Ponovi backup lozinku</label>
            <input className="input" type="password" value={p2} onChange={e => setP2(e.target.value)} autoComplete="new-password" />
          </div>
        </div>
        {p2 && p1 !== p2 && <p className="text-xs text-red-400">Lozinke se ne poklapaju</p>}
        <div className="flex justify-end gap-2 pt-2">
          <button className="btn-secondary" onClick={onClose} disabled={saving}>Otkaži</button>
          <button className="btn-primary" onClick={save} disabled={!valid || saving}>
            {saving ? <Spinner size={14} /> : 'Sačuvaj'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function RestoreModal({ backup, onClose, onDone }) {
  const [summary, setSummary]     = useState(null);
  const [loading, setLoading]     = useState(true);
  const [confirmText, setConfirmText] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const needsPass = backup.keyIncluded && backup.keyMatches === false;
  const [restoring, setRestoring] = useState(false);
  const [error, setError]         = useState('');
  const [initiated, setInitiated] = useState(false);
  const [checkingHealth, setCheckingHealth] = useState(false);

  useEffect(() => {
    api.get('/admin/backup/summary')
       .then(({ data }) => setSummary(data))
       .catch(() => setError('Ne mogu da učitam trenutno stanje baze'))
       .finally(() => setLoading(false));
  }, []);

  const handleRestore = async () => {
    if (confirmText !== 'RESTORE') return;
    setRestoring(true); setError('');
    try {
      await api.post(`/admin/backup/${backup.filename}/restore`,
        { confirmText, passphrase: needsPass ? passphrase : undefined });
      setInitiated(true);
      pollHealth();
    } catch (err) {
      setError(err.response?.data?.detail || 'Restore nije uspeo');
      setRestoring(false);
    }
  };

  const pollHealth = () => {
    setCheckingHealth(true);
    let attempts = 0;
    const interval = setInterval(async () => {
      attempts++;
      try {
        const res = await fetch('/health');
        if (res.ok) {
          clearInterval(interval);
          setCheckingHealth(false);
          setTimeout(() => { window.location.href = '/login'; }, 1500);
        }
      } catch {}
      if (attempts > 60) { clearInterval(interval); setCheckingHealth(false); }
    }, 3000);
  };

  return (
    <Modal open={true} onClose={initiated ? () => {} : onClose} title="Vrati bazu iz backup-a">
      {loading ? (
        <div className="flex justify-center py-8"><Spinner size={24} className="text-brand-500" /></div>
      ) : initiated ? (
        <div className="text-center py-6 space-y-3">
          {checkingHealth ? (
            <>
              <Loader2 size={32} className="mx-auto text-brand-500 animate-spin" />
              <p className="text-sm text-gray-300">Restore u toku — aplikacija se restartuje...</p>
              <p className="text-xs text-gray-600">Ovo obično traje 30-60 sekundi. Stranica će se sama osvežiti.</p>
            </>
          ) : (
            <>
              <p className="text-sm text-green-400">Aplikacija je ponovo online!</p>
              <p className="text-xs text-gray-600">Preusmeravam na login...</p>
            </>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {error && <Alert type="error" message={error} />}

          <div className="bg-red-900/20 border border-red-800/50 rounded-lg p-3 flex gap-2">
            <AlertTriangle size={18} className="text-red-500 flex-shrink-0 mt-0.5" />
            <div className="text-sm text-red-300">
              <p className="font-medium">Ovo će OBRISATI sve trenutne podatke i zameniti ih sadržajem iz backup fajla.</p>
              <p className="text-xs text-red-400/80 mt-1">Ova akcija se ne može poništiti. Aplikacija će biti nedostupna dok se restore ne završi.</p>
            </div>
          </div>

          <div className="text-sm">
            <p className="text-gray-400 mb-1">Backup fajl:</p>
            <p className="font-mono text-xs text-gray-300">{backup.filename}</p>
            <p className="text-xs text-gray-600">{new Date(backup.createdAt).toLocaleString('sr')} · {formatSize(backup.sizeBytes)}{backup.appVersion ? ` · v${backup.appVersion}` : ''}</p>
          </div>

          {backup.format === 'dump' && (
            <p className="text-xs text-yellow-400">
              Stari format (samo baza, bez ključa za šifrovanje). Sačuvane lozinke će raditi samo ako je
              ENCRYPTION_KEY isti kao kad je backup napravljen.
            </p>
          )}
          {needsPass && (
            <div className="space-y-2">
              <p className="text-xs text-yellow-400">
                Ovaj backup je napravljen sa drugim ključem za šifrovanje. Ključ iz backup-a zameniće
                trenutni u /etc/servermanager/.env (stari .env se čuva kao .env.bak-…).
              </p>
              <div>
                <label className="label">Backup lozinka iz vremena kad je backup napravljen</label>
                <input className="input" type="password" value={passphrase}
                  onChange={e => setPassphrase(e.target.value)} autoComplete="off" />
              </div>
            </div>
          )}

          {summary && (
            <div className="text-sm">
              <p className="text-gray-400 mb-1.5">Trenutno u bazi (biće zamenjeno):</p>
              <div className="grid grid-cols-3 gap-2 text-xs">
                <div className="bg-gray-800/50 rounded-lg px-2 py-1.5"><span className="text-gray-500">Tenanti:</span> <span className="text-gray-200">{summary.tenants ?? '—'}</span></div>
                <div className="bg-gray-800/50 rounded-lg px-2 py-1.5"><span className="text-gray-500">Serveri:</span> <span className="text-gray-200">{summary.servers ?? '—'}</span></div>
                <div className="bg-gray-800/50 rounded-lg px-2 py-1.5"><span className="text-gray-500">Korisnici:</span> <span className="text-gray-200">{summary.users ?? '—'}</span></div>
                <div className="bg-gray-800/50 rounded-lg px-2 py-1.5"><span className="text-gray-500">Skripte:</span> <span className="text-gray-200">{summary.scripts ?? '—'}</span></div>
                <div className="bg-gray-800/50 rounded-lg px-2 py-1.5"><span className="text-gray-500">Izvršavanja:</span> <span className="text-gray-200">{summary.executions ?? '—'}</span></div>
                <div className="bg-gray-800/50 rounded-lg px-2 py-1.5"><span className="text-gray-500">SSH ključevi:</span> <span className="text-gray-200">{summary.sshKeys ?? '—'}</span></div>
              </div>
            </div>
          )}

          <div>
            <label className="label">Da bi potvrdio, upiši <span className="font-mono text-red-400">RESTORE</span> ispod:</label>
            <input className="input" value={confirmText} onChange={e => setConfirmText(e.target.value)}
              placeholder="RESTORE" autoComplete="off" />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button className="btn-secondary" onClick={onClose} disabled={restoring}>Otkaži</button>
            <button className="btn-danger" onClick={handleRestore} disabled={confirmText !== 'RESTORE' || (needsPass && !passphrase) || restoring}>
              {restoring ? <Spinner size={14} /> : 'Vrati bazu (nepovratno)'}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}

export default function Backup() {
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
      setSuccess('Backup uspešno kreiran.');
      fetchBackups();
    } catch (err) {
      setError(err.response?.data?.detail || 'Backup nije uspeo');
    } finally {
      setCreating(false);
    }
  };

  const handleDownload = (filename) => {
    window.open(`/api/admin/backup/${filename}/download`, '_blank');
  };

  const handleDelete = async (filename) => {
    try {
      await api.delete(`/admin/backup/${filename}`);
      setBackups(prev => prev.filter(b => b.filename !== filename));
      setDelConfirm(null);
    } catch (err) {
      setDelConfirm(null);
      setError(err.response?.data?.detail || 'Brisanje nije uspelo');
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
      setSuccess('Backup fajl otpremljen.');
      fetchBackups();
    } catch (err) {
      setError(err.response?.data?.detail || 'Otpremanje nije uspelo');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  return (
    <div className="space-y-4 max-w-2xl">
      <div>
        <h1 className="text-lg font-semibold text-gray-100 flex items-center gap-2">
          <Database size={18} /> Backup i restore baze
        </h1>
        <p className="text-sm text-gray-500">Ručno pravljenje i vraćanje kompletne baze podataka</p>
      </div>

      {error   && <Alert type="error"   message={error}   onClose={() => setError('')} />}
      {success && <Alert type="success" message={success} onClose={() => setSuccess('')} />}

      <div className="card flex items-center justify-between">
        <div>
          <p className="text-sm font-medium text-gray-200 flex items-center gap-2">
            <KeyRound size={14} /> Backup lozinka
            {keySettings && (passOk
              ? <Badge color="green">podešena</Badge>
              : keySettings.passphraseSet
                ? <Badge color="yellow">podešena za drugi ključ</Badge>
                : <Badge color="red">nije podešena</Badge>)}
          </p>
          <p className="text-xs text-gray-500">
            Štiti ključ za šifrovanje (ENCRYPTION_KEY) koji ide u svaki backup
            {keySettings?.updatedAt ? ` · menjana ${new Date(keySettings.updatedAt).toLocaleString('sr')}${keySettings.updatedBy ? ` (${keySettings.updatedBy})` : ''}` : ''}
          </p>
        </div>
        <button className="btn-secondary" onClick={() => setPassOpen(true)}>
          {keySettings?.passphraseSet ? 'Promeni' : 'Podesi'}
        </button>
      </div>

      <div className="card flex items-center justify-between">
        <div>
          <p className="text-sm font-medium text-gray-200">Napravi backup sada</p>
          <p className="text-xs text-gray-500">
            {passOk
              ? 'Kompletna kopija baze (pg_dump) + ključ za šifrovanje zaštićen backup lozinkom'
              : 'Prvo podesi backup lozinku -- bez nje backup ne bi mogao da se vrati na drugoj instalaciji'}
          </p>
        </div>
        <button className="btn-primary" onClick={handleCreate} disabled={creating || !passOk}>
          {creating ? <Spinner size={14} /> : <><Database size={14} /> Backup sada</>}
        </button>
      </div>

      <div className="card flex items-center justify-between">
        <div>
          <p className="text-sm font-medium text-gray-200">Otpremi backup fajl</p>
          <p className="text-xs text-gray-500">Za vraćanje backup-a preuzetog ranije ili sa drugog servera</p>
        </div>
        <button className="btn-secondary" onClick={() => fileInputRef.current?.click()} disabled={uploading}>
          {uploading ? <Spinner size={14} /> : <><Upload size={14} /> Otpremi</>}
        </button>
        <input ref={fileInputRef} type="file" accept=".smbak,.dump" className="hidden" onChange={handleUpload} />
      </div>

      <div className="card p-0 overflow-hidden">
        <div className="px-4 py-3 border-b border-gray-800">
          <p className="text-sm font-medium text-gray-300">Sačuvani backup-i ({backups.length})</p>
        </div>
        {loading ? (
          <div className="flex justify-center py-8"><Spinner size={24} className="text-brand-500" /></div>
        ) : backups.length === 0 ? (
          <div className="py-8 text-center text-gray-600 text-sm">Nema sačuvanih backup-a</div>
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
                  <button className="btn-ghost py-1 px-2" onClick={() => handleDownload(b.filename)} title="Preuzmi">
                    <Download size={14} />
                  </button>
                  <button className="btn-ghost py-1 px-2 text-yellow-500 hover:text-yellow-400"
                    onClick={() => setRestoreTarget(b)} title="Vrati bazu iz ovog backup-a">
                    <RotateCcw size={14} />
                  </button>
                  <button className="btn-ghost py-1 px-2 text-red-500 hover:text-red-400"
                    onClick={() => setDelConfirm(b)} title="Obriši">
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
          onDone={() => { setPassOpen(false); setSuccess('Backup lozinka sačuvana.'); fetchKeySettings(); }} />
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
        title="Obriši backup"
        message={`Da li si siguran da hoćeš da obrišeš "${delConfirm?.filename}"?`}
        danger
        onConfirm={() => handleDelete(delConfirm.filename)}
        onCancel={() => setDelConfirm(null)}
      />
    </div>
  );
}
