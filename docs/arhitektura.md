# Server Manager — arhitektura

Ovaj dokument je namenjen razvoju i održavanju: opisuje od čega se aplikacija sastoji, kako delovi
komuniciraju i koja pravila važe za izmene. Instalacija je opisana u `README.md`, a obrasci
korisničkog interfejsa u `docs/ui-obrasci.md`.

Stanje: verzija 1.0.0, decembar 2026.

---

## 1. Pregled

Server Manager je interna web aplikacija za nadzor i upravljanje serverima (Linux, Windows,
Hyper-V, Proxmox, ESXi, Docker hostovi), mrežnim uređajima (SNMP), UPS-ovima (NUT, ViewPower, SNMP) i NAS-ovima (TrueNAS API, Synology i QNAP SNMP).
Namenjena je radu u intranetu ili preko VPN-a, za 50–200 servera raspoređenih po tenantima
(klijentima).

```
 Browser ──HTTP/WS──► Nginx :80 ──► /api, /ws ──► uvicorn (FastAPI) :3000 ──► PostgreSQL 16
                        │                           │  (jedan proces pod PM2)
                        │ statički frontend          ├── SSH / WinRM ──► serveri
                        │ (frontend/dist)            ├── Proxmox / ESXi API ──► hipervizori
                        │                            ├── SNMP (UDP) ──► mrežni uređaji
                        │                            ├── NUT / ViewPower / SNMP ► UPS-ovi
                        │                            ├── TrueNAS API / Syno SNMP ► NAS-ovi
                        │                            └── SMTP ──► mejl obaveštenja
                        │
 Browser ──HTTP(S)───► Nginx :20000–20100 (web proxy) ──► web interfejs uređaja
                        └─ auth_request ──► backend /api/webproxy/auth
```

Ceo backend je **jedan uvicorn proces** (PM2 u fork modu, bez workera). Periodični poslovi
(polleri, retention, digest, zakazivanje) rade u istom procesu kroz zajednički APScheduler. To je
svesna odluka: stanje u memoriji (debounce, keš brojača, registar izvršavanja) ne mora da se deli
između procesa.

## 2. Putanje

| Šta | Gde |
|---|---|
| Repo (razvoj) | `/home/blackbox/server-manager` |
| Aplikacija (produkcija) | `/opt/servermanager` — `backend/`, `frontend/dist/` (bez `frontend/src`), `scripts/` |
| Python okruženje | `/opt/servermanager/venv` |
| Konfiguracija | `/etc/servermanager/.env` (čita je `backend/app/config.py`) |
| Logovi aplikacije | `/var/log/servermanager/app.log`, `error.log` |
| Logovi web proxy-ja | `/var/log/nginx/sm-webproxy.access.log`, `sm-webproxy.error.log` |
| Podaci | `/var/lib/servermanager` (SSH ključevi, status restore-a) |
| Backupi | `/var/backups/servermanager` |
| TLS za web proxy | `/etc/servermanager/webproxy-tls/` (lokalna CA) |
| njs skripte web proxy-ja | `/etc/nginx/sm-webproxy/` |
| Nginx | `/etc/nginx/sites-available/servermanager`, `servermanager-webproxy` |

## 3. Backend

FastAPI + asyncpg. Kod je podeljen na:

- **`routers/`** — HTTP i WebSocket endpointi: provera prijave i dozvola, validacija, poziv servisa.
  Ovde nema poslovne logike koja se deli sa drugim delovima.
- **`services/`** — sva logika: polleri, konektori, zakazivanje, obaveštenja, audit.
- **`config.py`** — sva podešavanja (pydantic-settings, `.env`). Podrazumevane vrednosti su u kodu;
  `.env` ih prepisuje. `JWT_SECRET` (≥ 32 znaka) i `ENCRYPTION_KEY` (64 hex) su obavezni — bez njih
  aplikacija ne startuje.
- **`database.py`** — asyncpg pool i pomoćne funkcije `fetch/fetchrow/fetchval/execute`. `inet` i
  `cidr` se vraćaju kao string, `json/jsonb` kao Python objekti.
- **`version.py`** — jedini izvor verzije (čitaju ga backend i build frontenda).
- **`schema.sql`** — kompletna šema baze (poglavlje 12).
- **`device_models/`** — JSON definicije modela uređaja za rack modul.

### Servisi

| Oblast | Moduli |
|---|---|
| Nadzor servera | `monitor.py` (poller, VM/kontejner sync), `conn_dispatch.py` (izbor SSH/WinRM/API), `ssh.py`, `winrm.py`, `proxmox.py`, `esxi.py` |
| Mrežni uređaji | `snmp.py` (poller, interfejsi, upozorenja po portu) |
| UPS | `ups_poller.py` (opšta logika) + adapteri `nut.py`, `viewpower.py`, `ups_snmp.py` |
| NAS | `nas_poller.py` (opšta logika, pragovi, statusi) + adapteri `truenas.py`, `synology.py`, `qnap.py` |
| Čuvanje metrika | `retention.py` (raw → rollup) |
| Obaveštenja | `notify.py` (SMTP, digest), `automation.py` (pravila na događaje) |
| Izvršavanje skripti | `executor.py`, `exec_registry.py` (otkazivanje, tvrdi timeout), `terminal.py` |
| Zakazivanje | `schedules.py` (jezgro), `scheduler.py` (kategorija *script*), `patch_schedule.py` (kategorija *patch*) |
| Patching | `patching.py` (provera, primena, restart), `patch_os.py` (komande i parseri po OS-u) |
| Web proxy | `webproxy.py` |
| Infrastruktura (rack) | `device_models.py` |
| Zajedničko | `audit.py`, `audit_query.py`, `auth.py`, `crypto.py`, `ws_manager.py`, `bgtasks.py`, `backup.py` |

## 4. Životni ciklus procesa

Pri pokretanju (`main.py`, `lifespan`):

1. Podrazumevani thread pool se zamenjuje većim (`executor_max_workers`, 50). Paramiko, WinRM,
   pyVmomi i SMTP su blokirajući i rade kroz `run_in_executor`, pa podrazumevanih ~32 niti nije
   dovoljno.
2. Otvara se pool konekcija ka bazi.
3. Pokreću se periodični poslovi: monitor servera, retention, SNMP, UPS, NAS, digest obaveštenja.
4. Oporavak posle restarta: patching nastavlja praćenje ažuriranja koja rade na serverima, a
   objedinjeno zakazivanje zatvara prekinuta izvršavanja i registruje sve rasporede.

Pri gašenju: zaustavlja se scheduler, otkazuju se pollovi u toku, zatvara se SNMP dispatcher, pa
baza. Timeoutovi su kratki jer PM2 posle ~1,6 s šalje SIGKILL.

Na produkciji je PM2 podešen da startuje posle PostgreSQL-a (systemd drop-in).

## 5. Periodični poslovi

Postoji **jedan** `AsyncIOScheduler` (`monitor.scheduler`). Svi moduli dodaju poslove u njega:

| Posao | Interval | Modul |
|---|---|---|
| `poll` — serveri | tik 5 s (`poll_tick_sec`) | `monitor.py` |
| `sync_vms` — VM-ovi i kontejneri | 300 s | `monitor.py` |
| `cleanup_logs` — stari audit zapisi | svaki dan u 03:15 | `audit.py` |
| `snmp_poll` — mrežni uređaji | tik 5 s | `snmp.py` |
| `ups_poll` — UPS-ovi | tik 5 s | `ups_poller.py` |
| `nas_poll` — NAS-ovi | tik 5 s, neblokirajući (semafor 5) | `nas_poller.py` |
| `retention` — raw → rollup | 300 s (`retention_tick_sec`) | `retention.py` |
| `notify_digest` — zbirni mejlovi | 300 s (`notification_digest_interval_sec`) | `notify.py` |
| `sched_<id>` — korisnički rasporedi | cron ili jednom | `schedules.py` |

**Tik nije interval pollovanja.** Na svaki tik poller proverava koji su uređaji „dospeli“ prema
sopstvenom `poll_interval_sec` i pokreće samo njih.

## 6. Tok nadzora

Serveri, mrežni uređaji i UPS-ovi rade po istom obrascu:

```
tik → izbor dospelih → task po uređaju (bez čekanja ostalih)
    → semafor (max_parallel) + _inflight (uređaj nije već u pollu)
    → watchdog (asyncio.wait_for)
    → čitanje (conn_dispatch / SNMP / adapter)
    → upis metrika (uvek)
    → debounce statusa → UPDATE statusa → WS broadcast
    → potvrđena promena statusa: audit + automatizacija + obaveštenje
```

Pojedinosti:

- **Neblokirajući ciklus.** Tik ne čeka da se završe pollovi iz prethodnog tika. Uređaj koji je još
  u pollu (`_inflight`) se preskače. Tako jedan spor uređaj ne zadržava ostale, a tikovi se ne
  preskaču.
- **Watchdog.** Svaki poll ima tvrdi limit (`poll_watchdog_sec` 120 s za servere, 30 s za SNMP).
  Istek se tretira kao pad i ide kroz isti put (audit, mejl, automatizacija).
- **Debounce.** Status se menja tek kad se isti sirovi status ponovi `status_debounce_polls` puta.
  Metrike se upisuju u svakom pollu, bez obzira na debounce.
- **Statusi:** `online`, `warning`, `offline`. `warning` za servere znači da je prekoračen prag
  CPU/RAM/disk. Pragovi su globalni (`server_warn_*_pct`), server ih može prepisati, a 0 isključuje
  praćenje. CPU upozorenje se javlja tek na `server_cpu_sustain_polls`-tom uzastopnom pollu iznad
  praga. Za mrežne uređaje `warning` nastaje od grešaka i discarda po portu (prozor 15 min,
  histereza).
- **Za vreme patchinga** (`servers.patch_mute_until`) promena statusa se samo upisuje u audit, bez
  mejla i automatizacije.

### Veze ka serverima (`conn_dispatch.py`)

- `os_type` `proxmox` / `esxi` → REST/SOAP API hipervizora. Podržan je samo jedan node/host;
  klaster vraća jasnu grešku.
- Ostali serveri, po `connection_method`:
  - `ssh` — samo SSH
  - `winrm` — samo WinRM
  - `auto` (podrazumevano) — SSH, a ako **konekcija** ne uspe, Windows ili Hyper-V server sa
    podešenim WinRM-om prelazi na WinRM (*fallback*)
- Metrike za Windows se čitaju PowerShell skriptom preko SSH-a. Ista skripta se koristi i kroz
  WinRM.
- Hyper-V VM-ovi, Docker kontejneri i fizički NIC-ovi čitaju se istim SSH kanalom.

### SNMP specifičnosti

- pysnmp (`v3arch.asyncio`) je async; ne koristi thread pool.
- `SnmpEngine` je **singleton** i dispatcher se eksplicitno zatvara. Svaki novi engine bez
  `close_dispatcher()` trajno ostavlja jedan UDP soket.
- `lookupMib=False` — koriste se sirovi OID-ovi, bez MIB obrade na glavnoj niti.
- Provera dostupnosti ide na `poll_interval_sec`, a skupi walk interfejsa ređe
  (`snmp_iface_poll_interval_sec`, 300 s).

### UPS

`ups_poller.py` sadrži logiku nezavisnu od izvora. Svaki izvor je adapter sa istim ugovorom:
`async fetch(ups) -> dict` (status, metrike, identitet). Adapter na grešku baca izuzetak i UPS se
vodi kao offline. Debounce postoji samo za offline. ViewPower adapter čita i dnevnik događaja da bi
otkrio kratke prekide koje poll ne uhvati.

SNMP adapter (`ups_snmp.py`) čita RFC 1628 UPS-MIB (`1.3.6.1.2.1.33`) jednim GET-om; tabelu
alarma (`33.1.6.2`) walk-uje samo kada je `upsAlarmsPresent > 0`. Deli singleton `SnmpEngine` i
`_build_auth()` sa `snmp.py` (kolone `snmp_version`, `community_enc`, `v3_*` u `ups_devices` imaju
ista imena kao u `network_devices`). Tumačenje ide kroz **profil** izabran po `sysObjectID`:

- `rfc1628` — status iz `upsOutputSource` (3 mreža, 5 baterija, 4 bypass), `upsBatteryStatus`
  3/4 i tabele alarma (batteryBad → zameni bateriju, overload, bypass...).
- `mikrotik` (`1.3.6.1.4.1.14988.*`, UPS na USB/serijskom portu rutera) — RouterOS ne daje
  `upsOutputSource` ni alarme, a `upsBatteryStatus` ostaje 2 i na bateriji (izmereno na ROS
  7.25.2), pa važi rezervna logika: ulazni napon < 100 V = na bateriji, na bateriji i ≤ 20 % =
  prazna baterija. Ista rezervna logika važi i za `rfc1628` uređaj bez `upsOutputSource`.
  RouterOS pri prelasku na bateriju na jedan poll vrati sve nule (baterija, autonomija, izlazni
  napon); takav uzorak adapter odbacuje kao grešku, pa ga offline debounce ignoriše (bez lažne
  „prazne baterije“), a ako nule potraju UPS postaje offline.

Nule za napon baterije, temperaturu i frekvenciju znače „nema podatka“; ulazni napon 0 je stvaran
podatak. Novi profil (npr. APC PowerNet-MIB) se dodaje u `detect_profile()` / `derive_status()`,
bez izmene šeme ili forme.

### NAS

Sopstvena kategorija (`NAS_V1`), po obrascu UPS-a: `nas_poller.py` je opšta logika, a izvori su
adapteri sa ugovorom `async fetch(nas) -> dict` koji vraćaju `identity`, `metrics`, `pools`,
`disks` i `alerts`. Za razliku od UPS pollera, tik ne čeka najsporiji uređaj (taskovi + semafor,
kao `snmp.py`).

- `truenas.py` čita REST API `/api/v2.0` (Bearer API ključ, `httpx`, klijent se uvek zatvara):
  `system/info`, `pool`, `disk`, `alert/list`, `boot/get_state` i `POST disk/temperatures`
  (`{"names": [...]}`). Na 12.0 `disk.pool` je prazan, pa se disk vezuje za pool preko `zfs_guid`
  iz topologije. Popunjenost data pool-a se čita iz root dataset-a (`GET pool/dataset/id/<pool>`):
  veličina = `used + available`, zauzeto = `used` — upotrebljiv prostor kao u TrueNAS GUI-ju
  (TN_USABLE_V1). Zbir `stats.size/allocated` data/special/dedup vdev-ova je sirov (RAIDZ paritet
  uračunat) i koristi se samo kao rezerva: boot pool i neuspešan dataset poziv.
- `evaluate()` (čista funkcija) daje status i razloge: problem sa pool-om (pool nije ONLINE ili
  `healthy=false`, disk u pool-u DEGRADED/FAULTED/OFFLINE/UNAVAIL/REMOVED), greške diska R/W/C,
  greške scrub-a, popunjenost ≥ praga, temperatura ≥ praga, aktivan alarm izvora (WARNING+, nije
  `dismissed` ni `one_shot`). Pragovi: `nas_warn_pool_pct` / `nas_warn_disk_temp_c` u `config.py`,
  po NAS-u `warn_pool_pct` / `warn_disk_temp_c` (NULL = globalni, 0 = ne prati). Histereza u
  memoriji (temperatura 2 °C, popunjenost 1 %).
- Ugovor adaptera (`NAS_CONTRACT_V1`): `IDENTITY_FIELDS`, `POOL_FIELDS`, `DISK_FIELDS` u
  `nas_poller.py`; `conform()` posle svakog `fetch()` dopuni sva polja (`None` = izvor ne daje
  podatak), pa UI prikazuje iste kolone za sve izvore. `health` je namerno van podrazumevanih (bez
  njega važe ZFS pravila); `assigned` označava pool/RAID ceo dodeljen volumenima (bez popunjenosti);
  `update_available` je tri-stanje (True / False / None).
- `synology.py` (`NAS_SYNO_V1`) čita SNMP (deljeni `SnmpEngine` i `_build_auth`; kolone
  `snmp_version`, `community_enc`, `v3_*` u `nas_devices`): skalari SYNOLOGY-SYSTEM-MIB
  (`6574.1`), `hrSystemUptime` (`sysUpTime` je uptime snmpd-a), UCD load i RAM; kolone tabela
  diskova (`6574.2`) i RAID-a (`6574.3`). SMART tabela se ne čita (health diska je sažetak).
  Adapter sam procenjuje zdravlje (`health`: ok/warning/problem) za pool-ove i diskove, a
  `evaluate()` tada preskače ZFS pravila. Storage pool nema `capacity_pct` (uvek ~100 %), hot
  spare „Not Initialized“ je ok, sistem/napajanje/ventilatori idu kao `warnings`. Identitet izvora
  (temperatura sistema, DSM ažuriranje, serijski broj) čuva se u `nas_devices.info` (JSONB).
- `qnap.py` (`NAS_QNAP_V1`) čita isto SNMP-om: skalari QTS-MIB `system` (`55062.1.12.x` — model,
  firmver, ažuriranje, temperature, napajanje, uptime) **samo GET-om**, jer ih QNAP agent preskače
  u walk-u; tabele kućišta, ventilatora, napajanja, diskova, RAID grupa i volumena iz NAS-MIB
  `storageSystemEx` (`24681.1.4.1.1.1`); serijski brojevi diskova iz QTS-MIB `diskTable`
  (`55062.1.10.2`, spajanje po indeksu uz isti `diskID`). Tabelu pool-ova QTS 5.2 ne vraća, pa se
  prikazuju RAID grupe (bez `capacity_pct`). `volumeCapacity/FreeSize` QTS vraća u KiB iako MIB kaže
  bajtove (`_vol_unit` proverava prema veličini RAID-a). Stanja su tekst i klasifikuju se po
  ključnim rečima; CPU ≥ 80 °C ide u `warnings`. UCD load QNAP ne izlaže. Stari QTS
  (`NAS_QNAP_LEGACY_V1`, 4.2.x) nema QTS-MIB ni `storageSystemEx`: tada se čita NAS-MIB
  `systemInfoEx` (`24681.1.3` — skalari, diskovi `.11`, volumeni `.17` u KiB, ventilatori `.15`),
  verzija iz `sysDescr`. GET koji agent odbije za ceo zahtev ponavlja se po jednom OID-u.
- `nas_devices.pool_problem_keys` (`NAS_POOLKEYS_V1`) pamti trenutne probleme sa pool-om: **svaki
  nov** problem okida jedan hitan mejl (`notify_nas_pool`) i audit `nas.pool_problem`; kad se svi
  otklone — jedan mejl i `nas.pool_ok`. `pool_alarm` je zbirna oznaka (bedž, dashboard). Prelaz
  statusa izazvan samo pool-om ne šalje dodatni mejl upozorenja.
- `nas_devices.seen_alerts` pamti ID-jeve alarma izvora: nov WARNING+ alarm → audit `nas.alert` i
  red u digestu (`notify_nas_event`, sopstveni `resource_id` po događaju). Prvi poll samo pamti.
- Trenutno stanje pool-ova, diskova i alarma je JSONB u `nas_devices` (zamenjuje se svakim
  poll-om); istorija je u `nas_metrics` (load, najviša temperatura diska, od `NAS_HIST_V1` i
  `cpu_temp`/`sys_temp`) i `nas_pool_metrics` (popunjenost po pool-u, samo za redove sa
  `capacity_pct`), sa rollup-om od početka (`cpu_temp_max`/`sys_temp_max` u rollup-u).
  `/nas/{id}/history?hours=` vraća raw i rollup zajedno; UI pivotira pool-ove po vremenu
  (zaokruženo na 5 s) i svodi na najviše 300 tačaka (vrh po odsečku).
- Novi izvor (TrueNAS SCALE preko WebSocket JSON-RPC) je novi adapter u `_adapters()`, nova
  vrednost u `nas_devices_source_check` i opcija u formi.

## 7. Obaveštenja

- Potvrđena promena statusa upisuje red u `pending_notifications`.
- `notify_digest` svakih 5 min šalje **jedan zbirni mejl po tenantu** (grupisano: offline →
  upozorenje → oporavak, sa detekcijom treperenja). Subject i stavke nose ime tenanta
  (`[Tenant] Server`).
- **Hitno** (UPS na bateriji ili prazna baterija, povratak napajanja, kratak prekid; problem sa
  pool-om na NAS-u i njegov oporavak) — red se upisuje i digest za taj tenant se šalje odmah.
- Primaoci i prekidači su po tenantu (`alert_*`), uz prekidač „mejl za upozorenja“ po serveru, po
  mrežnom uređaju i po NAS-u.
- Jezik mejla je po primaocu (`alert_recipients.language`, `en`/`sr`): digest, izveštaj o
  izvršavanju i sažetak zakazanog patchinga prave se jednom po jeziku (`get_recipients_by_lang`,
  tekstovi u `MAIL` u `notify.py`); razlog/greška iz baze prevodi se preko `translate_text()`.
- U digestu se povezani VM serveri (`virtual_machines.linked_server_id`) prikazuju ispod svog
  hipervizora, uz napomenu kada je hipervizor već offline.
- **Automatizacija** (`events.py`, `event_catalog.py`; AUTO_EVENTS_V1) radi nad **katalogom
  događaja**. Modul registruje tip resursa (`register_resource`: tabela, akcija brisanja),
  događaje (`register_event`) i akcije (`register_action`). Događaj sa `audit=True` nastaje sam
  kada modul upiše tu akciju kroz `log_event` (kuka `events.on_audit` posle upisa); ostali se
  prijavljuju sa `emit()` (merenja CPU/RAM/disk, neuspela skripta). Nov modul se uključuje samo
  registracijom — forma pravila čita katalog sa `/automation/catalog`.
  - Pravilo: `event_type` + obuhvat (`resource_type`, `resource_ids`; prazno = svi u tenantu) +
    `conditions` (npr. `threshold`) + `actions` (JSON lista **koraka**, redom). Cooldown po paru
    (pravilo, resurs), upisuje se pre izvršavanja.
  - Istorija: `automation_events` (30 dana, `cleanup_old_logs`) — događaj i ishod po pravilu
    (okinuto, greška, cooldown, uslov nije ispunjen). Merenja (`persist=False`) se upisuju samo
    kad neko pravilo okine.
  - Brisanje: akcija brisanja resursa u auditu ga uklanja iz obuhvata (pravilo bez resursa se
    briše); `refs` akcije briše pravila čija akcija pokazuje na obrisanu skriptu ili server.
  - Izvršavanje koje je pokrenula automatizacija ne okida pravilo ponovo. Za vreme patchinga
    (`details.patching` u auditu, `patch_mute_until` za merenja) pravila servera se ne okidaju.
  - **Čekanja** (AUTO_EVENTS_V2): „traje duže od N min“ (`conditions.forMinutes`) i čekanje na
    zauzet server su redovi `automation_pending` + jednokratni posao u **deljenom APScheduler-u**
    (`schedules.run_at` / `cancel_job`, isti scheduler kao zakazivanje i patching). Posle
    restarta ih vraća `events.recover_pending()` (poziva ga `schedules.load_all`). Čekanje
    poništava događaj iz `cancel_by` (npr. oporavak) ili merenje ispod praga; pri isteku se
    proverava trenutno stanje resursa (`state`).
  - **Jedan posao po serveru:** akcija sa `busy` proverom (skripta) čeka dok na serveru
    izvršavanja traje patching (provera, primena, restart, `patch_mute_until`) ili druga skripta
    — ponovni pokušaj na 1 min kroz isti scheduler, najduže `conditions.maxWaitMinutes`
    (podrazumevano 30), pa „preskočeno“. Obrnuto već važi: patching čeka skripte.
  - Vremenski prozor (`conditions.window`: dani 1–7, od/do, preko ponoći) računa se u zoni
    schedulera. Grupe (`automation_groups`) imaju prekidač za sva pravila u grupi.
  - **Koraci** (AUTO_STEPS_V1, `events._run_steps`): korak = `{type, onError: stop|continue, …}`.
    Akcija sa `targets` (npr. `script`: `targets="server"`) ima cilj po koraku — `"event"` (resurs
    događaja) ili listu id-jeva (`step_targets`); stari oblik `runOn` prevodi `norm_action` (i
    migracija u `schema.sql`). Obrisan resurs izlazi iz ciljeva (`_purge_targets`), pravilo čiji
    korak ostane bez cilja se briše. Skripta čeka kraj izvršavanja, pa tek onda ide sledeći korak.
    Lista ciljeva čuva redosled; `sequential: true` (ORDER_PICK_V1, samo za 2+ servera) pokreće
    skriptu server po server tim redom (posebno izvršavanje po serveru), a pri neuspehu važi
    `onError` koraka — ishod ima `failed` i `skipped` (nepokrenuti).
    Ishod po koraku ide u `automation_events.results[].steps` (`n`, `type`, `ok`, `error`, …) i
    ažurira se posle svakog koraka.
  - Ugrađeni koraci (`automation_actions.py`): **`wait`** (pauza: red `automation_pending`
    `kind='step'`, `progress` = sledeći korak + dosadašnji ishodi + snimak koraka, nastavak kroz
    deljeni scheduler; isključeno pravilo otkazuje nastavak), **`webhook`** (HTTP POST JSON, 10 s,
    jedan ponovni pokušaj na grešku mreže/5xx/429; URL i vrednosti zaglavlja šifrovani `crypto.encrypt`,
    API ih ne vraća — `public` + `secretRef`), **`email`** (primaoci alarma po jeziku ili posebne
    adrese, odmah, mimo digesta). Tekst je šablon sa `{{event}} {{resource}} {{value}} {{time}}
    {{tenant}} {{rule}} {{message}}` (`template_vars`; naziv događaja na jeziku primaoca —
    `event_catalog.LABEL_EN`).
  - `conditions.maxPerHour` (podrazumevano 10): najviše toliko okidanja pravila na sat
    (`automation_fires`), preko toga „preskočeno: ograničenje“. Akcija sa `destructive=True` (3b:
    restart, gašenje): takvo pravilo čuva, menja i briše samo superadmin (`_guard_destructive`);
    operater ga uključuje/isključuje kroz `PUT …/automation-rules/{id}/enabled`.
  - „Test“: `POST …/automation-rules/test` validira pravilo i vraća plan (`describe_steps`: korak,
    detalj, ciljevi, obuhvat) bez izvršavanja. Posle restarta aplikacije ishodi „u toku“ stariji od
    starta označavaju se kao „prekinuto“ (`recover_pending`).

## 8. Real-time (WebSocket)

- `/ws?token=<JWT>` — jedna konekcija po browseru. Frontend je otvara **samo u `App.jsx`**; stranice
  se samo pretplaćuju na događaje (`ws.on(...)`). Dupla konekcija bi duplirala linije u živom
  izlazu (`exec_output_chunk` dopisuje).
- `ws_manager.broadcast(event, data, tenant_id)` šalje događaj samo korisnicima koji imaju pristup
  tom tenantu (superadmin dobija sve).
- Događaji: `metrics`, `network_status`, `ups_status`, `nas_status`, `exec_created`, `exec_server_start`,
  `exec_output_chunk`, `exec_server_done`, `exec_finished`, `patch_run`, `patch_output`.
- `/ws/terminal/{tenant}/{server}` — interaktivni SSH terminal (Paramiko shell ↔ WebSocket).
- Keepalive: uvicorn šalje ping na 20 s, a Nginx `/ws` ima `proxy_read_timeout 3600s`.

## 9. Izvršavanje skripti

- `executor.run()` pravi `executions` (jedno pokretanje) i `execution_results` (po serveru), pa
  paralelno izvršava preko `conn_dispatch.execute_script`. Izlaz se šalje uživo kroz WS.
- Tvrdi timeout (`script_hard_timeout_sec`, ili timeout skripte 1–60 min): istekom se konekcija
  nasilno zatvara i rezultat dobija status `timeout`.
- Otkazivanje (`exec_registry`): zatvara se SSH konekcija **i** proces na serveru se ubija novom
  kratkom konekcijom (`kill` grupi procesa, kroz sudo ako treba). Samo zatvaranje kanala nije
  dovoljno jer sudo izoluje decu od SIGHUP-a.
- `asyncio.wait_for` ne zaustavlja nit u kojoj radi Paramiko. Zato se uvek eksplicitno zatvara
  klijent.
- Fire-and-forget poslovi (audit, mejl, automatizacija) se pokreću sa `create_bg_task()`, nikad
  golim `asyncio.create_task()` (vidi poglavlje 15).

## 10. Objedinjeno zakazivanje

- Jedna tabela `schedules` za sve kategorije i zajednička istorija `schedule_runs`.
- `schedules.py` je jezgro: parser crona, registracija u APScheduler, „jednom“ (`run_once_at`),
  računanje narednih termina (i za kalendar), oporavak posle restarta.
- Kategorije i izvršioci:
  - `script` → `scheduler.py` — pokretanje skripte, mejl po podešavanju rasporeda
  - `patch` → `patch_schedule.py` — politike patchinga
- **Dan u nedelji:** cron broji 0/7 = nedelja, a APScheduler 0 = ponedeljak. Brojevi se zato
  prevode u imena dana (`_dow_to_aps`). Cron izraz se nikad ne prosleđuje direktno
  (`from_crontab`).
- Propušteni termin se ne nadoknađuje. Tolerancija kašnjenja je 5 min za skripte i 10 min za
  patching (`MISFIRE_SEC`).
- Naziv rasporeda je jedinstven u tenantu za sve kategorije.

Pravila patching politika (`patch_schedule.py`):

- Obuhvat je `schedules.server_ids`: prazna lista = politika tenanta, inače politika servera za
  izabrane servere (`server_id` se više ne koristi; PATCH_MULTI_V1). Brisanje servera ga uklanja iz
  lista; politika kojoj je bio jedini server briše se zajedno sa njim (audit `schedule.delete`).
- Redosled u `server_ids` je redosled izvršavanja (ORDER_PICK_V1, `servers_for`: `array_position`):
  serveri ulaze u semafor `max_parallel` tim redom, pa je lista red čekanja; `max_parallel = 1` =
  strogo jedan po jedan. Politika tenanta ide po imenu.
- Politika na nivou servera potpuno zamenjuje politike tenanta za taj server. Neaktivna politika
  servera vraća server pod politike tenanta. Potpuno isključenje je prekidač „Bez automatskog
  patchinga“.
- Izvršavanja jednog tenanta idu jedno za drugim, hronološki. Ono koje je čekalo duže od
  sopstvenog trajanja se preskače.
- Skripte imaju prednost: dok na serveru radi skripta, patching čeka. Ako je skripta zakazana u
  narednih 30 min, primena i restart čekaju.
- Nova primena ne počinje ako do kraja prozora ostaje manje od 30 min; restart se ne radi posle
  kraja prozora.
- Na serverima koji traže odobrenje automatska primena važi samo ako je politiku sačuvao
  superadmin.

## 11. Patching

- Provera (dry-run) → lista paketa/KB-ova → primena (svi ili izabrani) → po potrebi restart.
- **Primena radi odvojeno od SSH konekcije:**
  - Linux — `systemd-run`/`setsid`, izlaz u log fajl
  - Windows — scheduled task pod SYSTEM-om (iz SSH sesije Windows Update vraća `0x80070005`)

  Aplikacija prati izvršavanje čitanjem log fajla, pa pad konekcije ili restart aplikacije ne
  prekidaju ažuriranje. Posle restarta `patching.recover()` nastavlja praćenje.
  Pri gašenju aplikacije otkazani zadatak (`asyncio.CancelledError`) u `run_apply`, `run_reboot` i
  `run_schedule` samo zatvara SSH i prekida se — ne upisuje ishod, ne vraća pauzirane updatere, ne
  šalje audit ni mejl (GRACEFUL_CANCEL_V1); to posle starta rade `recover()` funkcije.
- Povratak posle restarta servera se proverava SSH heartbeat-om i promenom `boot_id`.
- Za vreme primene server je utišan (`patch_mute_until`).
- Linux logika (Debian/Ubuntu, pripremljeno za RHEL/Alpine) prilagođena je iz InfraLoom-a (MIT);
  vidi zaglavlje `patch_os.py`.

## 12. Baza

- PostgreSQL 16, šema u `backend/schema.sql`. Šema je **idempotentna** (`IF NOT EXISTS`, DO-blokovi)
  i pokreće se pri instalaciji i posle svakog restore-a, pa i backup starije verzije dobija
  trenutnu šemu.
- **Svaka promena šeme ide u `schema.sql` u istoj rundi kada ide u produkciju**, nikad samo ručno u
  bazu.

Grupe tabela:

| Oblast | Tabele |
|---|---|
| Korisnici i pristup | `tenants`, `users`, `operator_tenants`, `user_sessions`, `ldap_configs` |
| Serveri (`/monitoring/{id}/history?minutes=` = raw + rollup za period, svedeno na ~300 tačaka u SQL-u; stari `?limit=` = poslednjih N merenja) | `servers`, `ssh_keys`, `metrics`, `metrics_rollup`, `virtual_machines`, `docker_stack_monitoring`, `server_nics` |
| Mrežni uređaji | `network_devices`, `network_device_interfaces`, `network_device_interface_metrics`, `…_rollup` |
| UPS | `ups_devices`, `ups_metrics`, `ups_metrics_rollup` |
| NAS | `nas_devices`, `nas_metrics`, `nas_pool_metrics`, `nas_metrics_rollup`, `nas_pool_metrics_rollup` |
| Skripte i izvršavanje | `scripts`, `executions`, `execution_results` |
| Zakazivanje i patching | `schedules`, `schedule_runs`, `patch_runs` |
| Obaveštenja i automatizacija | `alert_recipients`, `smtp_settings`, `pending_notifications`, `automation_rules`, `automation_groups`, `automation_events`, `automation_pending`, `automation_last_run`, `automation_fires` |
| Infrastruktura (rack) | `infra_sites`, `infra_rooms`, `infra_racks`, `infra_devices`, `infra_port_info`, `infra_cables`, `infra_cable_ends`, `infra_device_nics` |
| Ostalo | `audit_log`, `dashboard_dismissals`, `web_proxy_sessions`, `backup_settings`, `schema_versions` |

**Čuvanje metrika (`retention.py`).** Sirove metrike se čuvaju `raw_retention_hours` (podešava se
po uređaju). Zatim se agregiraju u rollup bucket-e (prosek/min/max, prosek ponderisan brojem
uzoraka) i čuvaju `rollup_retention_days`. Podrazumevano:

- serveri — po podešavanju servera
- interfejsi mrežnih uređaja — 72 h raw, bucket 60 min, 90 dana
- UPS — 72 h raw, bucket 5 min, 90 dana
- NAS — 72 h raw, bucket 60 min, 365 dana (trend popunjenosti pool-a)

Svaka nova tabela metrika mora od početka imati rollup i brisanje: tabela interfejsa je bez njega
narasla na 14 GB.

**Brisanje.** Serveri, mrežni uređaji, UPS-ovi i NAS-ovi se brišu stvarno (DELETE + CASCADE). Tenanti i
korisnici se brišu meko (soft delete).

## 13. Bezbednost

- **Prijava:** access JWT (HS256, `jwt_expires_in`, podrazumevano 8 h) + refresh token u
  `user_sessions` (može se opozvati). Frontend na 401 automatski osvežava token.
- **Uloge:** `superadmin` (sve, uključujući admin deo) i `operator`. Operater ima pristup samo
  dodeljenim tenantima, sa dozvolama po tenantu u `operator_tenants`: `perm_view`,
  `perm_scripts_run`, `perm_scripts_manage`, `perm_servers_manage`, `perm_keys_manage`,
  `perm_network_manage`, `perm_ups_manage`, `perm_nas_manage`. Provera ide kroz `check_tenant_perm()`.
- **Tajne u bazi** (lozinke, SSH ključevi, API tokeni) su šifrovane AES-256-GCM ključem
  `ENCRYPTION_KEY` iz `.env` (`crypto.py`). Bez tog ključa baza iz backupa je neupotrebljiva, pa ga
  `.smbak` nosi zaštićenog backup lozinkom (poglavlje 14). Promena formata u `crypto.py` traži
  migraciju svih sačuvanih tajni.
- **Audit log:** svaka korisnička akcija i potvrđena promena statusa upisuje se kroz
  `audit.log_event()` (sa IP adresom iz `X-Forwarded-For`).
- **sudo** za aplikacionog korisnika je ograničen na `scripts/backup_db.sh` i
  `scripts/restore_db.sh`.

### Web proxy (web interfejs uređaja)

Korisnik ne mora imati mrežni pristup uređaju; saobraćaj ide preko Server Managera.

1. Dugme u UI-ju → backend proverava dozvolu (tenant + `perm_network_manage`, odnosno
   `perm_servers_manage`), dodeljuje slobodan port iz opsega i upisuje sesiju u
   `web_proxy_sessions` (port + IP korisnika + tajni token).
2. Browser otvara `http(s)://<host>:<port>/__smp_start?t=<token>`. Backend postavlja kolačić
   `smp_<port>` i preusmerava na `/`.
3. Za svaki zahtev Nginx pita backend (`auth_request` → `/api/webproxy/auth`, deljena tajna
   `WEBPROXY_SECRET`) i dobija adresu uređaja.
4. Port ima istu šemu kao uređaj: http uređaji idu na http portove, https uređaji (ESXi, Proxmox,
   iLO…) na https portove sa sertifikatom lokalne CA Server Managera.
5. **Kolačići su odvojeni po portu** (njs, `/etc/nginx/sm-webproxy/`). Browser ne odvaja kolačiće
   po portu, pa se kolačići uređaja čuvaju kao `smc<port>_<ime>`. Uređaj dobija samo svoje kolačiće,
   a `shim.js` to isto radi za `document.cookie`.
6. Sesija ističe posle `webproxy_idle_min` neaktivnosti, a najkasnije posle `webproxy_max_hours`.

Konfiguraciju generiše `scripts/webproxy-nginx.sh`. Skripta je idempotentna, radi `nginx -t` i
vraća prethodnu konfiguraciju ako provera ne prođe. Ručne izmene u generisanom fajlu se gube.

## 14. Backup i restore

- **Backup** (`.smbak`) je tar sa `manifest.json` (verzija, otisak ključa), `db.dump`
  (`pg_dump -Fc`) i `key.json` (`ENCRYPTION_KEY` šifrovan backup lozinkom, scrypt + AES-GCM). Server
  ne čuva backup lozinku, samo „omotan“ ključ. Zato backup ne traži lozinku pri pravljenju, a
  ukraden fajl bez lozinke ne otkriva tajne.
- **Restore** (`scripts/restore_db.sh`, preko sudo):
  1. odvaja se od aplikacije (systemd-run), jer bi ga `pm2 stop` inače ugasio
  2. pravi sigurnosnu kopiju trenutne baze
  3. potpuno prazni bazu, vraća dump i pokreće `schema.sql`
  4. po potrebi upisuje ključ iz backupa u `.env`
  5. ako bilo šta ne uspe, automatski vraća sigurnosnu kopiju

  Tokom restore-a frontend (`RestoreGate.jsx`) zaključava ceo UI i prikazuje napredak iz
  `/restore-status.json`, koji Nginx služi direktno jer je backend tada ugašen.
- Stari `.dump` backupi (samo baza) mogu i dalje da se vrate.

## 15. Frontend

React + Vite + Tailwind; build se kopira u `/opt/servermanager/frontend/dist`.

- `src/App.jsx` — rute, zaštita ruta (`superadminOnly`), jedini `ws.connect()`.
- `src/store/authStore.js` — zustand sa `persist` (`localStorage` ključ `sm-auth`): korisnik,
  tokeni, tenanti, aktivni tenant.
- `src/services/api.js` — axios (`/api`), dodaje JWT i `Accept-Language` (jezik interfejsa), na
  401 osvežava token i ponavlja zahtev.
- `src/i18n/` — prevod interfejsa (i18next): `locales/en.json`, `locales/sr.json`; jezik korisnika
  je u `users.language` (podrazumevano `en`), menja ga korisnik (`PUT /api/auth/language`) ili
  superadmin za operatera (`language` u `POST/PUT /api/admin/users`).
- `backend/app/services/i18n.py` — prevod poruka koje API vraća: kod baca `HTTPException` /
  `ValueError` sa srpskom porukom, a handler u `main.py` je pre slanja prevodi po
  `Accept-Language` (`en` → engleski, `sr` → srpski sa dijakritikom). Katalog: `EXACT` (cela
  poruka) i `PATTERNS` (poruka sa promenljivim delom). Poruka koje nema u katalogu prolazi
  neizmenjena (npr. greška koju vrati sam server/uređaj). **Nova poruka u kodu = nov red u katalogu.**
- `backend/app/status_messages.json` — tekstovi stanja koje backend upisuje u bazu (`last_error`,
  razlog u audit logu: „CPU 95% (prag 90%)“, „Greške na portovima: …“, UPS/NAS razlozi). U bazi
  ostaju kako ih kod piše (srpski), a prevode se pri prikazu: frontend `utils/msgText.js`
  (`msgT(tekst)`, katalog se ugrađuje pri build-u preko `vite.config.js`) i backend
  `translate_text()` u `services/i18n.py` (za mejlove). Spojeni tekstovi (` | `, `; `, `, `) se
  prevode deo po deo; u šablonu `{t0}` prevodi grupu celim katalogom (npr. „restart nije uspeo:
  <razlog>“). Važi i za stare zapise u bazi. Pokriva i patching (dijagnoza, greške, napomene).
- `src/services/ws.js` — WebSocket sa ponovnim povezivanjem (eksponencijalno, do 30 s) i
  pretplatom `on(event, cb)`.
- `src/pages/<oblast>/` — stranice po modulima; `src/components/` — deljene komponente (`ui/`,
  `layout/Layout.jsx` sa sidebar-om, `rack/` renderer ploča, `charts/AreaHistory` za grafikone, `ScheduleBuilder`, `HelpBox`,
  `RestoreGate`); `src/utils/` — definicije kolona tabela, tekstovi pomoći, opis rasporeda.
- Kolone tabela servera i mrežnih uređaja su na jednom mestu (`utils/serverColumns.jsx`,
  `utils/networkDeviceColumns.jsx`) i dele ih sve stranice koje prikazuju te liste.

Pojedinosti o komponentama i vizuelnim pravilima su u `docs/ui-obrasci.md`.

## 16. Pravila za izmene

Ova pravila proizlaze iz problema koji su se već desili:

1. **Konzistentnost.** Nova funkcija koristi postojeće mehanizme (audit, dozvole, digest,
   zakazivanje, WS događaji, tabele i forme) umesto sopstvenih.
2. **Šema.** Svaka izmena baze ide u `schema.sql` u istoj rundi kada ide u produkciju.
   **Dokumentacija** takođe: izmena funkcionalnosti ažurira i odgovarajući dokument u `docs/`
   (i `README.md`) u istom komitu.
3. **Resursi.** Svaki async resurs koji otvara konekciju, engine ili soket mora imati eksplicitno
   zatvaranje (`finally`). Pre puštanja periodičnog posla curenje se proverava brojanjem
   `/proc/<PID>/fd`.
4. **Pozadinski taskovi** idu kroz `create_bg_task()`. Golog `asyncio.create_task()` bez reference
   GC može da obriše usred rada.
5. **Blokirajući pozivi** (Paramiko, WinRM, pyVmomi, SMTP) idu kroz thread pool i moraju imati
   timeout, uz eksplicitno zatvaranje klijenta.
6. **Nove tabele metrika** od početka imaju rollup i brisanje.
7. **Markeri izmena.** Veće izmene nose marker u komentaru (npr. `WEBPROXY_COOKIES_V1`, sa datumom).
   Po markeru se izmena lako pronađe i patch skripte proveravaju idempotentnost.
8. **Proveru importa** raditi venv-om aplikacije
   (`/opt/servermanager/venv/bin/python3 -c "from app.… import …"`), ne sistemskim Python-om.
   Import hvata i funkcije koje ne postoje, a `py_compile` ne.
9. **Dijagnostika:**
   - `DIAG-SLOW` u logu označava zahtev duži od 300 ms
   - za zaglavljen proces: `py-spy dump`
   - za bazu: `pg_stat_activity`
   - privremeni `DIAG-*` markeri se uklanjaju posle istrage
