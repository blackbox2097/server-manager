# 4. UPS

Stranica **UPS** prikazuje stanje UPS uređaja: da li rade na mreži ili na bateriji, stanje baterije
i opterećenje. Za dodavanje i izmenu potrebna je dozvola „Upravljanje UPS uređajima“.

## Izvori podataka

Server Manager ne razgovara sa UPS-om direktno, već čita podatke sa softvera koji ga već nadzire:

| Izvor | Kada se koristi |
|---|---|
| **NUT server** (Synology, QNAP, Linux) | UPS je USB kablom povezan na NAS ili Linux računar sa NUT-om (port 3493) |
| **ViewPower** (Windows) | UPS je povezan na Windows računar sa Voltronic ViewPower softverom (port 15178) |

Na NAS-u treba uključiti mrežni UPS server (na Synology-ju: „Enable network UPS server“) i dozvoliti
adresu Server Managera.

## Dodavanje UPS-a

UPS → **Dodaj UPS**.

- **Naziv**, Lokacija, Opis.
- **Izvor podataka:** NUT server ili ViewPower, pa adresa i port računara sa izvorom.
- **NUT:** **Ime UPS-a na serveru** (najčešće `ups`), opciono korisnik i lozinka.
- **ViewPower:** **portName uređaja** — dugme **Pronađi** ga sam pronalazi; može i ručno (npr.
  `USB160CD9D7`).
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
| **Prazna baterija** | UPS je na bateriji i baterija je skoro prazna (za ViewPower: ispod 20 %) |
| **Upozorenje** | Treba zameniti bateriju, UPS je preopterećen ili je u bypass režimu |
| **Offline** | Izvor (NAS ili Windows računar) ne odgovara |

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

## Česte situacije

**UPS je Offline.** Ne odgovara računar sa izvorom, a ne nužno UPS. Proveri da li NAS ili Windows
računar radi, da li NUT/ViewPower servis radi i da li firewall propušta port (3493 / 15178).

**Prazna kolona Autonomija ili Temperatura.** Ne daju svi UPS-ovi sve podatke; aplikacija prikazuje
ono što izvor pošalje.
