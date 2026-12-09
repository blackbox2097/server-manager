# 11. Administracija

Admin deo vidi samo **superadmin**. Sadrži Tenante, Operatere, SMTP, Logove svih tenanata i Backup.
Modeli uređaja su u meniju Infrastruktura, takođe samo za superadmina.

## Tenanti

Admin → **Tenanti → Novi tenant**:
- **Naziv**, **Slug** (kratak naziv za adrese, samo mala slova, brojevi i crtice, npr.
  `acme-corp`), **Opis**.
- **Boja** — tačka uz naziv tenanta u biraču i listama, za lakše razlikovanje.

Lista prikazuje broj servera i operatera po tenantu. Obrisan tenant postaje neaktivan i više se ne
prikazuje; njegovi podaci ostaju u bazi.

Podešavanja mejlova tenanta (primaoci, prekidači) su na stranici **Alarmi** kada je taj tenant
izabran (poglavlje 9).

## Operateri

Admin → **Operateri → Novi operater**:
- **Username** (obavezno), **Puno ime**, **Email**, **Jezik** interfejsa (operater ga posle može
  i sam da promeni u korisničkom meniju).
- **Lozinka** — najmanje 10 karaktera.
- **Tenanti i dozvole** — za svaki tenant koji operater treba da vidi, uključuju se dozvole (tabela
  u sadržaju uputstva, „Ko šta vidi“). Bez dodeljenog tenanta operater posle prijave ne vidi ništa.

Ostalo:
- **Promeni lozinku** (ikonica u listi) — superadmin postavlja novu lozinku operateru.
- Lista prikazuje dodeljene tenante, status i poslednju prijavu.
- Obrisan operater postaje neaktivan i ne može da se prijavi; njegove akcije ostaju u logovima.

Svi operateri koriste lokalni nalog (korisničko ime i lozinka u aplikaciji). Prijava preko
LDAP-a / Active Directory-ja još nije podržana.

Superadmin nalog se ne pravi kroz ovu stranicu; postoji jedan, napravljen pri instalaciji.

## SMTP

Admin → **SMTP** — server preko koga aplikacija šalje sve mejlove (alarmi, izveštaji). Podešavanje
je zajedničko za sve tenante.

- **SMTP host**, **Port**, **Korisničko ime** i lozinka (prazno pri izmeni = ostaje stara).
- **Šalje sa (email)** i **Šalje kao (naziv)** — adresa i ime pošiljaoca.
- **Koristi TLS** (preporučeno, port 587).
- **Test slanje** — upiši svoju adresu i pošalji test mejl, da proveriš podešavanje. Test mejl je
  na jeziku tvog interfejsa.

## Logovi (svi tenanti)

Isto kao stranica Logovi (poglavlje 9), ali za sve tenante zajedno. Ovde su i događaji koji ne
pripadaju nijednom tenantu (npr. prijave i izmene operatera).

## Backup

Admin → **Backup** — ručno pravljenje i vraćanje cele baze.

**Backup lozinka.** Pre prvog backup-a podesi backup lozinku (najmanje 12 karaktera; traži se i
lozinka tvog naloga). Backup sadrži i ključ kojim su šifrovane lozinke servera, zaštićen ovom
lozinkom. Bez nje backup ne bi mogao da se vrati na drugoj instalaciji. Promena lozinke važi za
nove backup-e; stari ostaju zaštićeni lozinkom koja je tada važila. **Backup lozinku čuvaj na
sigurnom mestu van aplikacije.**

**Pravljenje:** **Napravi backup sada**. Backup se pojavljuje u listi, odakle može da se
**preuzme** ili obriše. Preporučuje se da se backup redovno preuzima i čuva van servera.

Oznake u listi:
- backup sa bazom i ključem (normalan)
- backup napravljen sa drugim ključem — restore traži backup lozinku iz tog vremena
- stari format — samo baza, bez ključa

**Vraćanje (restore):**
1. Za backup sa drugog servera ili ranije preuzet: **Otpremi backup fajl**.
2. Ikonica za vraćanje uz backup u listi.
3. Upiši backup lozinku iz vremena kad je backup napravljen.
4. Pregledaj šta je trenutno u bazi (tenanti, serveri, korisnici…) — sve to biće zamenjeno.
5. Upiši `RESTORE` i potvrdi.

Restore **briše sve trenutne podatke**. Dok traje, aplikacija je zaključana za sve korisnike i
prikazuje napredak (na jeziku interfejsa svakog korisnika). Ako restore ne uspe, automatski se vraća stanje od pre restore-a.

Restore radi i na novoj instalaciji (npr. prelazak na drugi server): instaliraj aplikaciju, prijavi
se kao superadmin i vrati backup.

## Modeli uređaja

Infrastruktura → **Modeli uređaja** (samo superadmin):
- **Biblioteka** — svi modeli sa izgledom prednje ploče, filter po tipu i pretraga.
- **Prepoznavanje** — koji model je aplikacija prepoznala za svaki mrežni uređaj iz nadzora (preko
  SNMP podataka). Klik prikazuje ploču sa trenutnim stanjem portova, pa se vidi da li raspored
  portova u modelu odgovara stvarnom uređaju.

Modeli se dodaju kao definicije u kodu aplikacije (`backend/app/device_models/`). Kada uređaj nema
odgovarajući model, javi to administratoru aplikacije, uz model uređaja i sliku prednje ploče.
Nazivi modela u biblioteci su onakvi kako su upisani u definicijama (neki pasivni modeli imaju
srpske nazive).
