// src/components/RestoreGate.jsx -- RESTORE_V2 (3.12.2026)
// Ekran preko celog interfejsa dok traje vracanje baze iz backup-a. Backend je tada ugasen, pa se
// stanje cita iz staticnog fajla koji pise scripts/restore_db.sh, a nginx ga servira na
// /restore-status.json (bez backend-a). Vidi ga svako ko otvori aplikaciju dok restore traje.
// Provera: pri ucitavanju, kad backend prestane da odgovara (api.js -> 'sm-backend-down')
// i odmah posle pokretanja restore-a ('sm-restore-started').
import React, { useEffect, useRef, useState } from 'react';
import { Server, CheckCircle2, XCircle, Loader2 } from 'lucide-react';

const STALE_MS = 10 * 60 * 1000;   // "running" bez promene duze od 10 min = zaostao fajl

async function fetchStatus() {
  try {
    const r = await fetch(`/restore-status.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}

function elapsed(fromIso) {
  const s = Math.max(0, Math.round((Date.now() - new Date(fromIso).getTime()) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export default function RestoreGate({ children }) {
  const [st, setSt] = useState(null);
  const [seenRunning, setSeenRunning] = useState(false);
  const [, tick] = useState(0);
  const polling = useRef(null);

  const isLive = (d) => d && d.state === 'running' && Date.now() - new Date(d.updated_at).getTime() < STALE_MS;

  const check = async () => {
    const d = await fetchStatus();
    setSt(d);
    if (isLive(d)) { setSeenRunning(true); return true; }
    return false;
  };

  const startPolling = (forceMs = 0) => {
    if (polling.current) return;
    const until = Date.now() + forceMs;   // posle pokretanja: cekaj da skripta upise prvo stanje
    polling.current = setInterval(async () => {
      const live = await check();
      if (!live && Date.now() > until) { clearInterval(polling.current); polling.current = null; }
    }, 1500);
  };

  useEffect(() => {
    check().then(live => live && startPolling());
    const down = () => check().then(live => live && startPolling());
    const started = () => startPolling(20000);
    window.addEventListener('sm-backend-down', down);
    window.addEventListener('sm-restore-started', started);
    const t = setInterval(() => tick(x => x + 1), 1000);
    return () => {
      window.removeEventListener('sm-backend-down', down);
      window.removeEventListener('sm-restore-started', started);
      clearInterval(t);
      if (polling.current) clearInterval(polling.current);
    };
  }, []);

  const live = isLive(st);
  const finished = seenRunning && st && (st.state === 'done' || st.state === 'failed');
  if (!live && !finished) return children;

  const toLogin = () => {
    try { localStorage.removeItem('sm-auth'); } catch {}
    window.location.href = '/login';
  };

  return (
    <div className="fixed inset-0 z-[100] bg-gray-950 flex items-center justify-center p-6">
      <div className="w-full max-w-xl space-y-6">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 bg-brand-600 rounded-lg flex items-center justify-center"><Server size={18} className="text-white" /></div>
          <div>
            <div className="text-gray-100 font-semibold">Server Manager</div>
            <div className="text-xs text-gray-500">Vraćanje baze iz backup-a{st?.backup ? ` — ${st.backup}` : ''}</div>
          </div>
        </div>

        {live && (
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-gray-200">
              <Loader2 size={18} className="animate-spin text-brand-400" />
              <span className="font-medium">{st.phase}</span>
            </div>
            <div className="h-2.5 rounded-full bg-gray-800 overflow-hidden">
              <div className="h-full bg-brand-500 transition-all duration-700" style={{ width: `${st.percent}%` }} />
            </div>
            <div className="flex justify-between text-xs text-gray-500">
              <span>Korak {st.step} od {st.steps} · {st.percent}%</span>
              <span>trajanje {elapsed(st.started_at)}</span>
            </div>
            {st.detail && <div className="text-xs text-gray-500 font-mono truncate">{st.detail}</div>}
            <p className="text-sm text-gray-400 pt-2">
              Aplikacija je nedostupna dok restore traje. Ne zatvaraj server i ne pokreći ništa drugo —
              ova stranica će se sama ažurirati.
            </p>
          </div>
        )}

        {finished && st.state === 'done' && (
          <div className="space-y-4">
            <div className="flex items-center gap-2 text-green-400 font-medium"><CheckCircle2 size={20} /> Restore je završen</div>
            <p className="text-sm text-gray-400">Baza je vraćena iz backup-a, šema je ažurirana na trenutnu verziju i aplikacija je ponovo pokrenuta.
              Prijavi se ponovo — važe korisnici i lozinke iz backup-a.</p>
            {st.detail && <p className="text-xs text-gray-500">{st.detail}</p>}
            <button className="btn-primary" onClick={toLogin}>Na prijavu</button>
          </div>
        )}

        {finished && st.state === 'failed' && (
          <div className="space-y-4">
            <div className="flex items-center gap-2 text-red-400 font-medium"><XCircle size={20} /> Restore nije uspeo</div>
            <p className="text-sm text-gray-300">{st.detail}</p>
            <p className="text-sm text-gray-400">Baza je vraćena na stanje pre pokušaja (sigurnosna kopija), i aplikacija je ponovo pokrenuta.</p>
            {st.log_tail?.length > 0 && (
              <pre className="text-[11px] leading-snug text-gray-400 bg-gray-900 border border-gray-800 rounded-lg p-3 max-h-56 overflow-auto whitespace-pre-wrap">
                {st.log_tail.join('\n')}
              </pre>
            )}
            <button className="btn-secondary" onClick={() => window.location.reload()}>Zatvori</button>
          </div>
        )}
      </div>
    </div>
  );
}
