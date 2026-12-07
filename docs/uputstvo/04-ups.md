# 4. UPS

Stranica **UPS** prikazuje stanje UPS uređaja: da li rade na mreži ili na bateriji, stanje baterije
i opterećenje. Za dodavanje i izmenu potrebna je dozvola „Upravljanje UPS uređajima“.

## Izvori podataka

Server Manager čita podatke sa softvera koji već nadzire UPS ili sa mrežne kartice samog UPS-a:

| Izvor | Kada se koristi |
|---|---|
| **NUT server** (Synology, QNAP, Linux) | UPS je USB kablom povezan na NAS ili Linux računar sa NUT-om (port 3493) |
| **ViewPower** (Windows) | UPS je povezan na Windows računar sa Voltronic ViewPower softverom (port 15178) |
| **SNMP** | UPS ima mrežnu karticu sa standardnim UPS-MIB-om (RFC 1628), ili je USB/serijskim kablom povezan na MikroTik ruter (port 161) |

Za MikroTik: na ruteru treba da postoji UPS (`/system ups`) i uključen SNMP (`/snmp set
enabled=yes`, uz community dozvoljen sa adrese Server Managera). Aplikacija MikroTik prepoznaje
sama.

Na NAS-u treba uključiti mrežni UPS server (na Synology-ju: „Enable network UPS server“) i dozvoliti
adresu Server Managera.

## Dodavanje UPS-a

UPS → **Dodaj UPS**.

- **Naziv**, Lokacija, Opis.
- **Izvor podataka:** NUT server, ViewPower ili SNMP, pa adresa i port računara sa izvorom
  (za SNMP: adresa kartice ili rutera).
- **NUT:** **Ime UPS-a na serveru** (najčešće `ups`), opciono korisnik i lozinka.
- **ViewPower:** **portName uređaja** — dugme **Pronađi** ga sam pronalazi; može i ručno (npr.
  `USB160CD9D7`).
- **SNMP:** verzija (v2c ili v3) i community, odnosno v3 korisnik i lozinke — ista polja kao kod
  mrežnih uređaja. Dugme **Testiraj konekciju** prikazuje i prepoznat profil (RFC 1628 ili
  MikroTik).
- **Interval osvežavanja** — podrazumevano 15 s.
- **Čuvanje istorije:** detaljni podaci 72 sata, zatim petominutni proseci 90 dana.

## Lista

Kolone: Naziv, Izvor, Status, Opterećenje, Baterija, Napon baterije, Autonomija (procena rada na
bateriji pri trenutnom opterećenju), Ulaz / Izlaz (napon), Temperatura, Model. Oznaka **Zameni
bateriju** se pojavljuje kada je UPS javi.

Klik na UPS otvara sve podatke koje izvor daje. Dugme „Osveži odmah“ odmah čita stanje.

## Statusi

| Status | Značenje |
|---|---|
| **Online** | UPS radi na mreži |
| **Na bateriji** | Nestalo je struje, UPS radi na bateriji |
| **Prazna baterija** | UPS je na bateriji i baterija je skoro prazna (za ViewPower i MikroTik: 20 % ili manje) |
| **Upozorenje** | Treba zameniti bateriju, UPS je preopterećen ili je u bypass režimu |
| **Offline** | Izvor (NAS, Windows računar, SNMP kartica ili ruter) ne odgovara |

## Obaveštenja

UPS obaveštenja su hitna i **ne čekaju zbirni mejl**:
- prelazak na bateriju i prazna baterija šalju mejl odmah
- povratak struje (sa baterije na mrežu) šalje mejl odmah
- **kratak prekid napajanja** koji se desio između dve provere: ViewPower ga beleži u svom
  dnevniku, pa Server Manager naknadno šalje jedan mejl („kratak prekid napajanja u HH:MM, trajao
  ~N s“)

Naslov mejla kaže o čemu se radi, npr. „[Server Manager] [Tenant] Sažetak: 1 na bateriji“.

Ostale promene (upozorenje, offline, oporavak) idu u zbirnom mejlu tenanta. Koja se obaveštenja
šalju, podešava se po tenantu na stranici **Alarmi**.

Dnevni automatski test baterije (ViewPower) se ne prijavljuje kao prekid; UPS za to vreme ostaje
Online.

**Ograničenja za MikroTik (SNMP):**
- RouterOS ne javlja preko SNMP-a da li je UPS na bateriji, pa aplikacija to zaključuje iz ulaznog
  napona: ispod 100 V znači „na bateriji“. Ako UPS sam pređe na bateriju zbog niskog, ali ne
  nultog napona (npr. 160–170 V), to se neće videti.
- RouterOS nema dnevnik događaja, pa se **kratak prekid** kraći od intervala osvežavanja ne
  prijavljuje.

## Česte situacije

**UPS je Offline.** Ne odgovara računar sa izvorom, a ne nužno UPS. Proveri da li NAS ili Windows
računar radi, da li NUT/ViewPower servis radi i da li firewall propušta port (3493 / 15178). Za
SNMP: da li je SNMP uključen na kartici ili ruteru, da li je community tačan i dozvoljen sa adrese
Server Managera i da li firewall propušta UDP 161.

**Prazna kolona Autonomija ili Temperatura.** Ne daju svi UPS-ovi sve podatke; aplikacija prikazuje
ono što izvor pošalje.
