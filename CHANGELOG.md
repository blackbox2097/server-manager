# Promene

Sve značajne promene Server Managera beleže se u ovom fajlu. Format prati
[Keep a Changelog](https://keepachangelog.com/), a verzije [semantičko verzionisanje](https://semver.org/):
`MAJOR.MINOR.PATCH` — MAJOR za nekompatibilne promene, MINOR za nove funkcije, PATCH za ispravke.

Pri izdavanju nove verzije: promeniti `backend/app/version.py`, dodati odeljak u ovaj fajl i
napraviti git tag `vX.Y.Z`.

## [Neobjavljeno]

### Jezik
- Interfejs na **engleskom** (podrazumevano) i srpskom; izbor jezika u korisničkom meniju i na
  prijavi. Jezik se pamti po korisniku (važi na svakom računaru); nalozi koji su postojali pre
  prevoda ostaju na srpskom. Prevedeno: meni, prijava, zajedničke komponente, Dashboard, Serveri
  (spisak, forma, Monitoring, SSH ključevi, VM/kontejneri, terminal, procesi), Mrežni uređaji, UPS,
  NAS, Skripte, Izvršavanje, Automatizacija, Zakazivanje (lista, kalendar, opis rasporeda rečima),
  Patching, Alarmi, Logovi (i svi tenanti, sa nazivima svih audit akcija), Infrastruktura
  (lokacije, prostorije, rackovi, uređaji, kablovi, logički prikaz, modeli uređaja) i
  Administracija (tenanti, operateri, SMTP, backup/restore i ekran tokom restore-a). Tip kabla i
  boja čuvaju se kao i do sada, prevode se samo pri prikazu. Format datuma i vremena je isti na oba
  jezika (9. 12. 2026. 14:05); po jeziku se menjaju samo nazivi dana i meseci.
- Superadmin bira jezik operatera pri kreiranju i izmeni naloga (novi operater: engleski).
- Poruke o greškama koje vraća server (nije pronađen, već postoji, nije dozvoljeno, provere
  unosa…) stižu na jeziku korisnika; na srpskom su ispravljene kvačice („pronađen“, „već“).
- Razlozi upozorenja (CPU/RAM/Disk iznad praga, greške i odbačeni paketi na portovima, stanja
  UPS-a, problemi pool-ova i diskova na NAS-u) prikazuju se na jeziku korisnika — u listama, na
  Dashboardu i u Logovima, i za zapise od ranije.
- Patching: dijagnoza neuspelog ažuriranja (uzrok, detalj, savet), greške provere i restarta i
  napomene po serveru u istoriji zakazanog patchinga prikazuju se na jeziku korisnika.
- Mejlovi (sažetak promena statusa, izveštaj o izvršavanju, zakazani patching, test SMTP-a) šalju
  se na jeziku primaoca; jezik se bira za svaku adresu na strani Alarmi. Postojeći primaoci
  dobijaju srpski, novi podrazumevano engleski.
- Ekran tokom vraćanja backup-a: koraci i poruke o grešci restore skripte na jeziku korisnika.
- Nazivi izvršavanja koje pokreće automatizacija („[Automatizacija] …“) na jeziku korisnika i u
  mejlu; stranica „Web interfejs nije dostupan“ (web proxy) na oba jezika.
- Korisničko uputstvo na engleskom (`docs/uputstvo/en/`); u srpskom uputstvu dodat deo o jeziku. U Logovima su dodati nazivi i za akcije koje ih ranije nisu imale (pravila automatizacije,
  otkazivanje skripte, automatski SSH ključ, blokirana prijava).
- Ispravka: uključivanje/isključivanje pravila automatizacije brisalo je izabrani server na kome
  se skripta izvršava (pravilo se vraćalo na „server događaja“).

### Izgled
- Grafikoni istorije (Monitoring) sa površinom u gradijentu, linijom sa blagim sjajem i tooltipom
  sa svim serijama; zajednička komponenta za sve buduće grafikone.
- Trake za procente u gradijentu boje stanja; sve kartice se ka dnu stapaju sa pozadinom i blago
  izranjaju pri otvaranju stranice.
- Liste mrežnih uređaja, UPS-a i NAS-a izgledaju kao lista servera (u kartici). Mrežni uređaji su
  grupisani po lokaciji u zasebne kartice sa naslovom, brojem uređaja i brojem problema; naslovi
  sekcija na listi servera i pregledu statusa su usklađeni (veći i svetliji).
- Prstenovi za CPU/RAM/Disk izabranog servera (Monitoring), u bojama serija iz grafikona (žuto i
  crveno na pragovima), u kvadratnim karticama; OS / uptime / mreža / procesi desno od njih.
- Traka na vrhu stranica i kontrole u njoj (pretraga, filteri, izvoz) providne sa zamućenjem;
  red sa detaljima (mrežni uređaji, UPS, NAS) glatko se razmotava i smotava.
- Bedževi stanja i tipa (Proxmox, Hyper-V, ESXi, Docker…) u neon stilu; tačka kod Offline sporo trepće.
- Širina kolona u svim listama (serveri, mrežni uređaji, UPS, NAS, Patching, VM-ovi, skripte,
  zakazivanje, automatizacija, SSH ključevi, korisnici, tenanti, pregled statusa) podešava se ručno
  (prevlačenje ivice zaglavlja; dupli klik = najmanja širina u koju sadržaj staje); kolona ne može
  biti uža od najšireg sadržaja; širine se pamte u pregledaču, uz dugme za vraćanje podrazumevanih.
  Preostali prostor uzima prazna kolona ispred akcija, pa prevlačenje ivice menja tačno tu kolonu.
  Trake (CPU/RAM/Disk kod servera, opterećenje i baterija kod UPS-a, pool-ovi kod NAS-a) šire se
  zajedno sa kolonom; CPU/RAM/Disk su podrazumevano široke 200 px.
- Monitoring: svaki grafikon ima izbor perioda 30 min / 24 h / 72 h (ranije fiksno poslednjih 60
  merenja); podaci iz detaljnih merenja i rollup-a, svedeni na ~300 tačaka.
- Ispravka: prvo merenje posle restarta servisa (i posle reboot-a servera) upisivalo je brzinu
  mreže 0, pa je grafikon pokazivao lažan pad na nulu -- sada se upisuje „nema podatka“ i linija
  se spaja preko te tačke. Mali saobraćaj (ispod 10 KB/s) prikazuje se sa decimalama, i na osi
  grafikona i u listama (ranije sve „0 KB/s“).
- Ispravka: NAS grafikoni su za svaki period izgledali isto kad istorije ima manje od izabranog
  perioda -- vremenska osa sada uvek pokriva ceo period.
- Zelena (Online, trake, prstenovi) i žuta na trakama usklađene sa ostatkom aplikacije; traka
  baterije kod UPS-a ima isti gradijent kao ostale trake.
- Razmotavanje i smotavanje reda sa detaljima (mrežni uređaji, UPS, NAS) više ne gubi frejmove:
  visina prati stvarni sadržaj, podaci koji stignu naknadno se prvo iscrtaju pa se red glatko
  produži, a pri zatvaranju se sadržaj ne osvežava.
- Mrežni uređaji: status je druga kolona (kao kod servera), naziv uzima preostali prostor, ostale ujednačene;
  tipovi „Router“ i „Switch“. Patching: kolona „Zakazano“ (ranije „Automatika“).
- Ispravka: nijanse `brand-300`/`400` nisu postojale u Tailwind konfiguraciji, pa ~38 linkova i
  oznaka nije imalo predviđenu indigo boju.

- Aktivna stavka sidebara sa gradijentom sleva nadesno; padajući meniji se stapaju sa sadržajem
  ispod i izranjaju pri otvaranju — uključujući sve izbore u formama i filterima (sopstvena
  komponenta umesto nativnog `<select>`).
- Grupe u sidebaru se otvaraju i zatvaraju animirano.
- Kartica unutar kartice (npr. brojači na Dashboard-u) izranja zajedno sa roditeljem, umesto da
  kasni za njim.
- Font aplikacije je **Outfit** (ide uz aplikaciju, bez CDN-a). Ranije zadati Inter se nije
  učitavao, pa se prikazivao sistemski font.
- Interfejsi mrežnih uređaja imaju bedž **Up / Down** (umesto Online / Offline), istog izgleda.
- Ispravka: tačka u bedžu Offline / Down nije treptala (animacija nije postojala u CSS-u); bedževi
  na Dashboard-u sada koriste isti `StatusBadge` kao liste (treptanje i sjaj).

### UPS
- Novi izvor podataka **SNMP** (RFC 1628 UPS-MIB, v2c i v3): mrežne kartice UPS-ova i MikroTik
  ruteri sa UPS-om na USB/serijskom portu. Profil (RFC 1628 / MikroTik) se prepoznaje automatski
  po `sysObjectID`; za MikroTik se „na bateriji“ zaključuje iz ulaznog napona (< 100 V).

### NAS (nova kategorija)
- Stranica **NAS** u sidebaru, četvrti red na Dashboard-u, prekidači alarma po tenantu, dozvola
  „Upravljanje NAS uređajima“ i kategorija NAS u Logovima.
- Prvi izvor: **TrueNAS** preko REST API ključa (bez SSH-a). Pool-ovi (stanje, raspored,
  popunjenost, scrub), diskovi (stanje, greške R/W/C, temperatura, serijski broj) i alarmi sa NAS-a.
- Upozorenja: problem sa pool-om, greške diska i scrub-a, popunjenost i temperatura preko praga
  (globalni pragovi 80 % / 50 °C, podesivi po NAS-u), aktivni alarmi NAS-a.
- Svaki nov problem sa pool-om šalje jedan mejl odmah, a oporavak jedan mejl; novi alarmi NAS-a
  (WARNING+) idu u zbirni mejl i u Logove.
- Drugi izvor: **Synology** preko SNMP-a (v2c/v3): volumeni i storage pool-ovi, diskovi (stanje,
  health, loši sektori, temperatura, uloga), temperatura sistema, napajanje, ventilatori i oznaka
  dostupnog DSM ažuriranja. Izvor TrueNAS se u formi zove „TrueNAS Core (REST API)“.
- Treći izvor: **QNAP** preko SNMP-a (v2c/v3, QTS 5): volumeni i RAID grupe, diskovi (SMART,
  temperatura, serijski broj, global spare, ekstenzije), ventilatori, napajanja, temperature CPU-a
  i sistema, verzija firmvera i oznaka dostupnog ažuriranja. Stariji QTS (4.2.x) se čita iz osnovnog
  NAS-MIB-a (volumeni, diskovi, temperature, uptime).
- Detalji NAS-a isti za sve izvore: ista polja sistema i iste kolone tabela Skladište i Diskovi;
  podatak koji izvor ne daje prikazuje se kao „—“.
- NAS u racku: povezivanje NAS-a iz nadzora sa stavkom u racku (kao UPS); stavka bez sopstvene
  veze (npr. ekstenzija diskova) preuzima status lampicu glavne stavke preko „Povezano sa“.
- Istorija u detaljima NAS-a: popunjenost volumena/pool-ova, temperature (najtopliji disk, CPU,
  sistem) i load, za 24 h / 7 d / 30 d / 90 d. Temperature CPU-a i sistema se od sada čuvaju.

### Automatizacija
- Pravila reaguju na **događaje cele aplikacije** (serveri, Docker kontejneri, patching, mrežni
  uređaji, UPS, NAS, izvršavanja), uz izbor resursa (svi ili izabrani), uslov „traje duže od N
  min“, vremenski prozor i grupe pravila sa prekidačem. Tab **Događaji** pokazuje svaki događaj i
  ishod po pravilu (30 dana).
- **Koraci u pravilu**, redom, sa izborom „stani“ ili „nastavi“ pri neuspehu: **skripta** na
  serveru događaja ili na jednom ili više izabranih servera (sledeći korak čeka kraj skripte),
  **Sačekaj N min** (preživljava restart), **webhook** (Opšti JSON, n8n, Slack, Microsoft Teams,
  Telegram; URL i zaglavlja čuvaju se šifrovano) i **mejl** (primaoci alarma tenanta na svom jeziku
  ili posebne adrese, odmah). Tekst sa zamenama `{{event}}`, `{{resource}}`, `{{value}}` i dr.
- Ograničenje okidanja pravila na sat (podrazumevano 10), dugme **Test** u formi (šta bi se
  izvršilo, bez izvršavanja), ishod po koraku u tabu Događaji, pravilo prekinuto restartom
  aplikacije označeno je kao takvo. Za pravljenje pravila više nije potrebna nijedna skripta.
- Ispravka: restart Server Managera dok traje patching servera mogao je da označi ažuriranje kao
  neuspešno (iako je nastavilo na serveru), da pre vremena ponovo pokrene pauzirane automatske
  updatere i da pošalje lažan „Patching neuspešan“; sada se praćenje posle starta samo nastavlja.
- **Redosled servera** prevlačenjem mišem: u koraku skripte (uz izbor „istovremeno“ ili „redom,
  jedan po jedan“) i u patching politici za izabrane servere (redosled = red čekanja uz „Paralelno
  servera“).

## [1.0.0] — 2026-12-04

Prvo izdanje. Obuhvata sve što je razvijeno od jula 2026: nadzor servera, mrežnih uređaja i
UPS-ova, operacije nad serverima, infrastrukturu i administraciju. Detaljan opis je u
`docs/uputstvo/`.

### Serveri
- Linux i Windows preko SSH-a (lozinka, ključ ili oboje, opcioni sudo); Windows i Hyper-V sa
  automatskim prelaskom na WinRM kada SSH ne radi, uz oznaku „fallback“ u listi.
- Hipervizori: Proxmox (API token), ESXi (pyVmomi), Hyper-V; inventar VM-ova i kontejnera na
  5 minuta, „Dodaj kao server“, ručno povezivanje VM-a sa server unosom.
- Docker hostovi: kontejneri po stack-u, opciono praćenje i alarmi po stack-u ili kontejneru.
- Nadzor uživo: CPU, RAM, svi diskovi, uptime, mreža, procesi; pragovi upozorenja globalno i po
  serveru (CPU tek posle 3 uzastopna merenja), razlog upozorenja u listi i mejlu.
- Web terminal, lista procesa sa trenutnim CPU %, restart servera, automatski prelazak sa lozinke
  na SSH ključ.
- Web interfejs servera i iLO/iDRAC/IPMI kartice kroz Server Manager.

### Mrežni uređaji
- SNMP v2c i v3: dostupnost, interfejsi (stanje, brzina, MAC, greške, discards), `sysDescr`,
  prepoznavanje modela preko `sysObjectID`.
- Upozorenja po portu: greške u 2 od 3 merenja, discards ≥ 100/min u 15 min, sa histerezom; mejl
  za upozorenja po uređaju.
- Web interfejs uređaja kroz Server Manager (Nginx proxy portovi, http i https sa lokalnom CA,
  pristup vezan za korisnika i IP adresu, kolačići odvojeni po portu).

### UPS
- Izvori NUT (Synology, QNAP, Linux) i ViewPower (Windows), sa automatskim pronalaženjem UPS-a u
  ViewPower-u.
- Statusi na mreži / na bateriji / prazna baterija / upozorenje / offline; hitni mejlovi za
  bateriju i povratak struje; naknadno otkrivanje kratkih prekida napajanja (ViewPower).

### Operacije
- Biblioteka skripti, paralelno izvršavanje sa živim izlazom, tvrdi timeout, otkazivanje koje
  prekida proces na serveru.
- Patching (Debian/Ubuntu, Windows, Hyper-V): provera, izbor paketa, primena nezavisna od veze sa
  aplikacijom, restart sa proverom povratka, odobrenje superadmina po serveru, dijagnoza grešaka.
- Objedinjeno zakazivanje skripti i patchinga: raspored bez pisanja crona, „Jednom“, kalendar,
  politike patchinga po tenantu i serveru, prednost skripti nad patchingom.
- Automatizacija: skripte na događaje (offline, oporavak, CPU/RAM/disk, neuspela skripta), sa
  izborom servera na kome se skripta izvršava i cooldown-om; utišana za vreme patchinga.

### Obaveštenja i logovi
- Zbirni mejl po tenantu na 5 minuta (grupisano, sa imenom tenanta, nizom promena i VM serverima
  ispod hipervizora); prekidači po tenantu i po uređaju.
- Audit log svih akcija i događaja, sa filterima i CSV izvozom; čuva se 30 dana.

### Infrastruktura
- Lokacije → prostorije → rackovi, uređaji po U pozicijama sa prevlačenjem, stanje portova iz
  SNMP-a.
- Biblioteka modela uređaja (JSON definicije, prikaz prednje ploče), generički modeli.
- Pečovanje: kablovi na prednjoj i zadnjoj strani, modul i oznaka porta, trace kroz patch panele.

### Administracija i rad aplikacije
- Tenanti, operateri sa dozvolama po tenantu, SMTP sa test slanjem.
- Backup (`.smbak`) sa ključem za šifrovanje zaštićenim backup lozinkom; restore sa ekranom
  napretka, zaključanim interfejsom i automatskim vraćanjem ako ne uspe.
- `install.sh` za instalaciju i nadogradnju (zadržava `.env`, idempotentna šema, build frontenda,
  PM2 posle PostgreSQL-a, health check).
- Pomoć u interfejsu za pravila koja nisu očigledna.
- Dokumentacija: `docs/arhitektura.md`, `docs/ui-obrasci.md`, korisničko uputstvo.

### Poznata ograničenja
- Patching za RHEL i Alpine je pripremljen, ali nije testiran.
- Proxmox i ESXi su podržani kao pojedinačan host (bez klastera i vCenter-a sa više hostova).
- SNMP čita univerzalne MIB-ove (IF-MIB, SNMPv2-MIB); podaci specifični za proizvođača dolaze
  kasnije.
- UPS samo preko NUT-a i ViewPower-a (bez SNMP kartice).
- Prijava preko LDAP-a / Active Directory-ja nije podržana.
- Interfejs je samo na srpskom.

## [0.9.0] — 2026-12-03

Uvedeno verzionisanje (`backend/app/version.py`, verzija na prijavi i na `/health`). Sve pre toga
razvijalo se kao jedna verzija bez oznake.
