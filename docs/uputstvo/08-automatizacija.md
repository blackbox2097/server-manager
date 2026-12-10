# 8. Automatizacija

Stranica **Operacije → Automatizacija** sadrži pravila koja sama pokreću skriptu kada se nešto
desi na serveru. Primeri: kada disk pređe 90 %, pokreni čišćenje; kada se server oporavi, pokreni
proveru servisa.

Za pravljenje i izmenu pravila potrebna je dozvola „Upravljanje skriptama“.

Dugme **Kopiraj** u listi otvara formu za novo pravilo sa podešavanjima postojećeg (naziv dobija
„(kopija)“); pravilo se pravi tek klikom na „Sačuvaj“.

## Pravilo

Automatizacija → **Novo pravilo**:
- **Naziv pravila**.
- **Događaj na serveru** — jedan server ili **Svi serveri** tenanta.
- **Trigger** — događaj koji pokreće pravilo (vidi tabelu).
- **Prag (%)** — za CPU, RAM i disk (podrazumevano 90).
- **Skripta** iz biblioteke.
- **Izvrši skriptu na** — na kom serveru se skripta izvršava:
  - **serveru na kome se desio događaj** (podrazumevano), npr. čišćenje diska na serveru čiji je
    disk pun
  - **izabranom serveru**, npr. kada server ode offline, skripta na drugom serveru proverava
    mrežu, šalje obaveštenje u drugi sistem ili pokreće rezervni servis
- **Cooldown (minuta)** — najmanje vreme između dva pokretanja istog pravila na istom serveru
  (podrazumevano 15).

| Trigger | Kada se pokreće |
|---|---|
| Server otišao offline | Potvrđen prelazak servera u offline |
| Server se oporavio | Server se vratio iz upozorenja ili offline |
| CPU visok / RAM visok / Disk visok | Vrednost u merenju je na pragu ili iznad njega |
| Ad-hoc izvršavanje neuspešno | Ručno pokrenuta skripta nije uspela na serveru |
| Zakazano izvršavanje neuspešno | Zakazana skripta nije uspela na serveru |

Za trigger **„Server otišao offline“** treba izabrati drugi server u polju „Izvrši skriptu na“:
server koji je pao obično nije dostupan ni za skriptu.

Kada je izabran drugi server, naziv izvršavanja u istoriji i logovima sadrži i server na kome se
desio događaj, npr. „[Automatizacija] Provera mreže (događaj: web-01)“.

Ako se obriše server na kome se pravilo izvršava ili server čiji se događaj prati, pravilo se
briše zajedno sa njim.

## Pravila ponašanja

- Pravila za CPU, RAM i disk proveravaju se pri svakom merenju, nezavisno od statusa servera.
  Dok je vrednost iznad praga, pravilo se ponavlja najviše jednom u toku cooldown-a.
- Cooldown se računa po serveru na kome se desio događaj: pravilo za „Svi serveri“ može da se
  pokrene za više servera zaredom, i kada se skripta izvršava na istom izabranom serveru.
- Izvršavanje koje je pokrenula automatizacija ne može da pokrene drugo pravilo (nema petlji).
- Za vreme patchinga servera pravila za taj server se ne pokreću: ni „offline“ i „oporavio se“
  (restart posle ažuriranja), ni CPU, RAM i disk (povišena potrošnja tokom ažuriranja je
  očekivana).
- Pravilo može da se privremeno **isključi** i ponovo **uključi** bez brisanja.

## Istorija

U listi pravila kolone **Događaj na** i **Izvršava se na** pokazuju koji server se prati i gde se
skripta izvršava.

Tab **Istorija** prikazuje izvršavanja pokrenuta pravilima: pravilo, skripta, vreme i ishod. Ova izvršavanja se vide i u Logovima, sa oznakom „[Automatizacija]“ u nazivu skripte.
