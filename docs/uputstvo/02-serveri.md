# 2. Serveri

Meni **Serveri** ima tri stranice: Spisak servera, Monitoring i SSH ključevi. Za dodavanje i izmenu
servera potrebna je dozvola „Upravljanje serverima“.

## Vrste servera

| OS tip | Kako se nadzire |
|---|---|
| Linux | SSH (lozinka, ključ ili oboje) |
| Windows | SSH (OpenSSH Server na Windows-u); WinRM kao rezerva |
| Hyper-V (hipervizor) | Kao Windows, plus lista VM-ova sa hosta |
| Proxmox (hipervizor) | Proxmox API (API token), plus lista VM-ova i LXC kontejnera |
| ESXi (hipervizor) | ESXi API (korisnik i lozinka), plus lista VM-ova |

Docker host nije poseban tip: to je Linux server sa uključenom opcijom „Docker host“.

Proxmox i ESXi su podržani kao pojedinačan host. Proxmox klaster ili vCenter sa više hostova vraća
jasnu grešku; za svaki host se dodaje poseban unos.

## Dodavanje servera

Spisak servera → **Dodaj server**. Forma ima dve kolone.

**Osnovno**
- **Naziv**, **IP adresa** (obavezno), Hostname, OS naziv, Opis.
- **OS tip** — određuje koja polja se vide u ostatku forme.
- **Okruženje** (Production / Staging / Dev) i **Tagovi** (odvojeni zarezom) služe za
  organizaciju i pretragu.
- **Interval osvežavanja (s)** — koliko često se server proverava. Prazno = 30 s, najmanje 10 s.
- **Hipervizor VM link** — ako je server virtuelna mašina na hipervizoru koji je takođe u
  aplikaciji, ovde se izabere ta VM. Server tada u listi ima oznaku hipervizora, a ako hipervizor
  padne, mejl prikazuje njegove VM servere ispod njega.

**Pragovi upozorenja (%)** za CPU, RAM i disk
- Prazno = globalni prag (90 %); `0` = ta metrika se ne prati.
- Disk se proverava na svim particijama.
- CPU upozorenje se javlja tek posle 3 uzastopna merenja iznad praga, da kratak skok ne bi pravio
  alarm.
- **Mejl za upozorenja** — kada je isključen, upozorenja (prekoračen prag) se i dalje vide u
  aplikaciji, ali ne idu mejlom. Mejlovi za offline i oporavak idu po podešavanjima tenanta. U
  listi servera ovo je označeno ikonicom pored statusa.

**Pristup (Linux, Windows, Hyper-V)**
- **Port** i **Korisnik**.
- **Auth tip:** SSH ključ, Lozinka ili Ključ + lozinka. Ključ se bira iz SSH ključeva tenanta.
- **Sudo lozinka** (opciono, Linux) — potrebna za skripte i operacije koje traže root prava
  (patching, otkazivanje skripti, `docker ps` ako korisnik nije u docker grupi).
- **Metod konekcije** (Windows, Hyper-V):
  - **Auto** (preporučeno) — SSH, a ako SSH konekcija ne uspe, WinRM
  - **Samo SSH**
  - **Samo WinRM** (samo Windows)
- **WinRM konfiguracija** — port, lokalni ili domenski nalog (`DOMEN\korisnik`), HTTP (5985) ili
  HTTPS (5986), lozinka. Bez upisane lozinke WinRM rezerva ne radi.

**API pristup (Proxmox, ESXi)**
- **API host** i **Port** (Proxmox 8006, ESXi 443).
- Proxmox: **Token ID** (`korisnik@realm!naziv`, npr. `root@pam!servermanager`) i tajni deo
  tokena. Token se pravi u Proxmox-u: Datacenter → Permissions → API Tokens.
- ESXi: korisnik i lozinka.

**Docker host** (Linux) — kontejneri se prikazuju u posebnoj sekciji (vidi „VM-ovi i kontejneri“).

**Web interfejs**
- **Server** — šema (HTTP/HTTPS) i port web interfejsa samog servera. Proxmox i ESXi uvek imaju
  dugme za web interfejs; ostali serveri samo kada je ovde upisan port ili šema.
- **iLO / iDRAC / IPMI IP** — adresa kartice za daljinsko upravljanje, sa šemom i portom.

**Patching** — „primenu ažuriranja odobrava superadmin“: proveru može da pokrene svako ko ima
dozvolu za servere, a primena čeka odobrenje (vidi poglavlje „Patching“).

Lozinke i tajni podaci se ne prikazuju pri izmeni. Prazno polje znači da ostaje stara vrednost.

## Lista servera

Kolone: Server (naziv i oznake), Status, CPU, RAM, Disk, Uptime, Mreža, Procesi, Konekcija, akcije.

- **Oznake uz naziv:** tip hipervizora (Proxmox, Hyper-V, ESXi), Docker, virtualizacija na kojoj
  server radi i, ako je server povezan, naziv hipervizora.
- **Disk** prikazuje sistemski disk (`/` ili `C:`). Kada pokazivač stoji na disku, vide se sve
  particije, a crveni trougao označava da je neki drugi disk preko 90 %.
- **Procesi** — klik na broj otvara listu procesa sa CPU % i RAM %.
- **Konekcija** — dugme **Test** proverava pristup serveru. Oznaka **fallback** znači da SSH ne
  radi, pa se server trenutno prati preko WinRM-a. Treba proveriti OpenSSH servis na serveru.
- **Akcije:** terminal, restart, web interfejs (globus), lista VM-ova/kontejnera, izmena, brisanje.
- **Pretraga i filter po statusu** su gore desno, kao i izvoz liste u CSV.

### Restart servera

Restart traži potvrdu. Prekida sve konekcije i procese na serveru, a server je nedostupan nekoliko
minuta. Restart se upisuje u logove.

### Brisanje servera

Brisanje je trajno: brišu se server, njegove metrike i istorija. Server se uvek može ponovo
dodati, ali istorija se ne vraća.

## Monitoring

Stranica **Monitoring** prikazuje trenutne metrike servera tenanta (osvežavaju se same) i, za
izabrani server, grafikone: CPU, RAM i disk u procentima, i mrežu (preuzimanje i slanje).

Svaki grafikon u gornjem desnom uglu ima izbor perioda **30 min / 24 h / 72 h**. Vremenska osa uvek
pokriva ceo izabrani period; ako server nema toliko istorije (npr. tek je dodat), kriva počinje
tek od prvog merenja, a levo ostaje prazno. Za duže periode prikazuje se prosek po vremenskom
odsečku (najviše ~300 tačaka). Grafikoni se osvežavaju sami (30 min svakog minuta, duži periodi
na 5 minuta) i odmah posle ručnog osvežavanja servera.

## Terminal

Ikonica terminala otvara interaktivni SSH terminal u browseru. Radi isto za Linux i Windows (na
Windows-u uz OpenSSH Server). Otvaranje terminala se upisuje u logove.

## Web interfejs servera

Globus otvara web interfejs servera (npr. Proxmox, ESXi, iLO) u novom tabu, preko Server Managera.
Računar korisnika ne mora imati pristup mreži servera. Detalji su u poglavlju „Mrežni uređaji“,
deo „Web interfejs“; isto važi i za servere.

## VM-ovi i kontejneri

Za hipervizore i Docker hostove ikonica u listi otvara listu VM-ova ili kontejnera. Aplikacija
čita VM-ove i kontejnere sa hosta na 5 minuta; dugme „Osveži“ samo ponovo učitava listu sa
poslednjim pročitanim stanjem.

- **Dodaj kao server** — pravi novi server unos sa popunjenim nazivom, IP adresom i OS tipom. Ostaje
  da se upiše pristup.
- Oznaka povezanosti pokazuje da je VM povezana sa server unosom („Hipervizor VM link“).
- IP adrese i OS gosta zavise od agenta u gostu: Proxmox guest agent, VMware Tools, a za Linux
  gosta na Hyper-V-u integration servisi (`scripts/setup-hyperv-guest.sh`).

**Docker kontejneri** su grupisani po stack-u (Compose projektu), sa slikom, stanjem, IP adresom i
portovima na hostu.

- Praćenje je **isključeno** dok se ne uključi.
- Uključuje se za ceo stack (dugme u zaglavlju stack-a) ili za pojedinačan kontejner. Kontejner
  može da se isključi i kada je njegov stack uključen.
- Za praćene kontejnere stižu alarmi kada kontejner stane, nije zdrav ili se restartuje, i kada se
  oporavi. Važe isti prekidači i isti zbirni mejl kao za servere.

## SSH ključevi

Stranica **SSH ključevi** čuva privatne ključeve tenanta koji se zatim biraju u formi servera.

- **Novi SSH ključ:** naziv, tip (ED25519, RSA, ECDSA), privatni ključ (sadržaj `.pem` /
  `id_ed25519` fajla) i, opciono, javni ključ za prikaz fingerprint-a.
- Ključ se čuva šifrovan u bazi i ne prikazuje se ponovo.
- Za upravljanje ključevima potrebna je dozvola „SSH ključevi“.

**Prelazak sa lozinke na ključ (Linux).** U izmeni servera koji koristi lozinku postoji dugme
„Generiši SSH ključ automatski i pređi sa lozinke“. Aplikacija pravi novi ključ, instalira ga na
server i proverava da prijava ključem radi; tek tada briše lozinku. Ako provera ne uspe, server
ostaje na lozinci.

## Česte situacije

**Server je offline, a radi.** Poruka greške se vidi uz status u listi. Najčešći uzroci:
- promenjena lozinka ili ključ korisnika
- SSH servis ne radi ili je port blokiran firewall-om
- Server Manager ne može da dođe do mreže servera (ruta, VPN)

Dugme **Test** ponavlja proveru i prikazuje grešku odmah.

**Windows server ima oznaku „fallback“.** SSH na serveru ne radi, pa se koristi WinRM. Nadzor
radi, ali treba proveriti OpenSSH Server (servis `sshd`). Oznaka nestaje sama kada SSH proradi.

**Server stalno ulazi i izlazi iz upozorenja.** Vrednost je oko praga. Prag za taj server može da se
podigne u formi, ili da se isključi mejl za upozorenja tog servera.

**Nema VM-ova u listi hipervizora.** Lista se čita sa hosta na 5 minuta, pa novi hipervizor može
da bude prazan do prve sinhronizacije. Ako ostane prazan, za Proxmox proveri dozvole API tokena.

**`docker ps` ne radi.** Korisnik nije u `docker` grupi, a sudo lozinka nije upisana u formi
servera.
