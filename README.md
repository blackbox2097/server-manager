# Server Manager

Interna web aplikacija za nadzor i upravljanje serverima, mrežnom opremom i UPS-ovima u
intranetu ili preko VPN-a. Namenjena je za 50–200 servera raspoređenih po tenantima (klijentima),
sa dozvolama po operateru i tenantu.

Verzija: **1.0.0**.

## Mogućnosti

**Serveri**
- Linux i Windows preko SSH-a (lozinka i/ili ključ, opcioni sudo). Za Windows i Hyper-V postoji
  automatski prelazak na WinRM (*fallback*) kada SSH konekcija ne uspe.
- Hipervizori: Proxmox (API token), ESXi (pyVmomi), Hyper-V (preko SSH-a). Inventar VM-ova i
  kontejnera osvežava se na 5 min; VM se ručno vezuje za server koji se zasebno nadzire.
- Docker hostovi: kontejneri grupisani po stack-u, opciono praćenje i alarmi po stack-u ili
  kontejneru.
- Nadzor uživo (WebSocket): CPU, RAM, diskovi, uptime, mreža, procesi; pragovi upozorenja globalno
  i po serveru.
- Interaktivni web terminal, lista procesa, SSH ključevi po tenantu.

**Mrežni uređaji i UPS**
- SNMP (v2c/v3): dostupnost, interfejsi (stanje, brzina, MAC, greške i discardi) i upozorenja
  po portu.
- UPS preko NUT-a i ViewPower-a: stanje, baterija, opterećenje, kratki prekidi napajanja; hitni
  mejlovi za rad na bateriji.

**Operacije**
- Biblioteka skripti, paralelno izvršavanje sa živim izlazom, otkazivanje (ubija proces na
  serveru), tvrdi timeout.
- Patching (Debian/Ubuntu, Windows): provera, izbor paketa, primena, restart, odobrenje
  superadmina po serveru, politike po tenantu i serveru.
- Objedinjeno zakazivanje (skripte i patching) sa kalendarom, bez pisanja cron izraza.
- Automatizacija: pokretanje skripti na događaje (offline, oporavak, prag metrike, neuspela
  skripta).

**Ostalo**
- Web interfejs uređaja i servera kroz Server Manager (korisniku nije potreban pristup mreži
  uređaja).
- Lokacije i rackovi: raspored opreme, biblioteka modela uređaja, pečovanje kablova, stanje portova
  iz SNMP-a.
- Zbirni mejl obaveštenja po tenantu, audit log svih akcija, backup i restore (uključujući ključ za
  šifrovanje, zaštićen lozinkom).

## Tehnologije

| Deo | Tehnologija |
|---|---|
| Backend | Python 3.12, FastAPI, uvicorn (jedan proces pod PM2), APScheduler |
| Baza | PostgreSQL 16 (asyncpg) |
| Konektori | Paramiko (SSH), WinRM (SOAP), httpx (Proxmox), pyVmomi (ESXi), pysnmp, NUT, ViewPower |
| Frontend | React, Vite, Tailwind CSS, zustand, xterm.js, ExcelJS |
| Web server | Nginx (sa njs modulom za web proxy) |
| Bezbednost | JWT + refresh tokeni, bcrypt, AES-256-GCM za tajne u bazi |

## Instalacija

Potrebno:
- Ubuntu **24.04 LTS** (druge verzije nisu testirane)
- najmanje 2 GB slobodnog prostora
- internet tokom instalacije (apt, PyPI, NodeSource, npm)

```bash
git clone https://github.com/blackbox2097/server-manager.git
cd server-manager
sudo bash install.sh
```

`install.sh` instalira i podešava:
- sistemske pakete, Node.js i PM2
- PostgreSQL bazu i šemu (`backend/schema.sql`)
- Python okruženje (`/opt/servermanager/venv`)
- `.env` sa generisanim ključevima (`/etc/servermanager/.env`)
- Nginx (aplikacija na portu 80 i portovi web proxy-ja)
- UFW firewall, logrotate
- build frontenda, PM2 sa automatskim pokretanjem posle restarta sistema
- na kraju health check

Tokom instalacije skripta pita da li treba otvoriti dodatne portove (Webmin, Cockpit, ostali);
Enter preskače. Bez pitanja: `SM_EXTRA_PORTS="10000 9090" sudo -E bash install.sh`.

Prva prijava: `superadmin` / `ChangeMe123!` — **lozinku promeniti odmah.**

### Portovi

| Port | Namena |
|---|---|
| 80 | Aplikacija |
| 20000–20049 | Web proxy, uređaji sa http interfejsom |
| 20050–20100 | Web proxy, uređaji sa https interfejsom (sertifikat lokalne CA) |

Opsezi se menjaju u `.env` (`WEBPROXY_PORT_MIN`, `WEBPROXY_PORT_MAX`, `WEBPROXY_TLS_PORT_MIN`), pa
se ponovo pokreće `sudo bash scripts/webproxy-nginx.sh`.

Za https web interfejse (ESXi, Proxmox, iLO…) bez upozorenja u browseru, jednom se uveze CA
sertifikat Server Managera: korisnički meni → „CA sertifikat za web interfejse“ (uputstvo je u
aplikaciji).

## Nadogradnja

```bash
cd server-manager
git pull
sudo bash install.sh
```

Ponovno pokretanje `install.sh` je bezbedno:
- postojeći `.env` (ključevi, lozinka baze) se zadržava
- `schema.sql` dopunjuje šemu bez gubitka podataka
- frontend se uvek ponovo gradi iz izvora (kao vlasnik repoa, ne kao root), pa ne ostaje stari build
- firewall pravila se samo dopunjuju
- postojeći superadmin se ne menja

Build se radi dok stara verzija još radi; aplikacija se zatim restartuje, pa su nadzor i interfejs
nedostupni nekoliko sekundi.

Pre nadogradnje preporučuje se backup (Admin → Backup).

## Backup i restore

- Admin → Backup pravi `.smbak` arhivu: dump baze i ključ za šifrovanje (`ENCRYPTION_KEY`),
  zaštićen **backup lozinkom**. Backup lozinka se podešava jednom, na istoj stranici. Bez nje
  sačuvane lozinke i ključevi iz backupa ne mogu da se dešifruju na drugoj instalaciji.
- Restore radi i na čistoj instalaciji: otpremi se `.smbak`, unese backup lozinka, i baza i ključ
  se vraćaju. Dok traje, interfejs je zaključan i prikazuje napredak. Ako restore ne uspe, vraća se
  prethodno stanje.

## Priprema nadziranih računara

**Windows** — na Windows mašini, kao Administrator:

```powershell
scripts\setup-windows-agent.ps1
```

Podešava OpenSSH Server (glavni način rada) i WinRM (rezerva). Windows Server 2019+ i Windows 10
1809+ imaju OpenSSH ugrađen; za Server 2016 skripta instalira Win32-OpenSSH.

**Linux VM na Hyper-V-u** — da bi host video IP adresu i OS gosta, na gostu:

```bash
sudo bash scripts/setup-hyperv-guest.sh
```

**Proxmox** — preporučuje se API token (Datacenter → Permissions → API Tokens) umesto lozinke.

## Struktura projekta

```
backend/
  app/
    main.py, config.py, database.py, version.py
    routers/        HTTP i WebSocket endpointi
    services/       logika: polleri, konektori, zakazivanje, patching, obaveštenja, audit
    device_models/  JSON modeli uređaja (rack)
  schema.sql        kompletna, idempotentna šema baze
  requirements.txt
frontend/src/
  pages/            stranice po modulima
  components/       deljene komponente (ui, layout, rack, ScheduleBuilder, HelpBox)
  services/         API klijent i WebSocket
  store/            stanje prijave (zustand)
  utils/            kolone tabela, tekstovi pomoći, opis rasporeda
scripts/
  webproxy-nginx.sh, webproxy/   Nginx konfiguracija web proxy-ja (i njs skripte)
  backup_db.sh, restore_db.sh    backup i restore (pokreće ih aplikacija preko sudo)
  setup-windows-agent.ps1        priprema Windows mašine
  setup-hyperv-guest.sh          priprema Linux gosta na Hyper-V-u
docs/
  arhitektura.md    kako je aplikacija napravljena (za razvoj i održavanje)
  ui-obrasci.md     pravila korisničkog interfejsa
  uputstvo/         korisničko uputstvo (srpski); uputstvo/en/ -- isto na engleskom
install.sh          instalacija i nadogradnja
```

## Verzije

Verzija je zapisana na jednom mestu, u `backend/app/version.py`. Prikazuje se na prijavi i na
`/health`. Pri izdavanju nove verzije menja se `version.py`, promene se upisuju u `CHANGELOG.md`
i pravi se git tag `vX.Y.Z`.

## Bezbednost

- Aplikacija je namenjena zatvorenoj mreži (intranet ili VPN). Port 80 i portove web proxy-ja ne
  izlagati internetu.
- Lozinke, sudo lozinke, SSH ključevi i API tokeni čuvaju se u bazi šifrovani (AES-256-GCM)
  ključem iz `.env`. `.env` je čitljiv samo za root i aplikaciju.
- WinRM koristi HTTP + Basic auth: prihvatljivo samo u zatvorenoj mreži. Aplikacija upozorava kada
  je fallback aktivan.
- Gde god je moguće koristiti SSH ključeve umesto lozinki.
- Operateri vide samo dodeljene tenante i rade samo ono za šta imaju dozvolu.

## Dokumentacija

- `docs/arhitektura.md` — komponente, tokovi podataka, baza, bezbednost, pravila za izmene
- `docs/ui-obrasci.md` — komponente i pravila interfejsa
- `docs/uputstvo/` — korisničko uputstvo na srpskom, `docs/uputstvo/en/` — isto na engleskom

Uz svaku izmenu funkcionalnosti ažuriraju se i ovi dokumenti; korisničko uputstvo u obe verzije.
