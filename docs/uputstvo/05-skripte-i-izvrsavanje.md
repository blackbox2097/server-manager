# 5. Skripte i izvršavanje

Meni **Operacije** sadrži Skripte (biblioteku sačuvanih skripti) i Izvršavanje (pokretanje skripti
na serverima).

| Šta | Potrebna dozvola |
|---|---|
| Pokretanje skripti | Pokretanje skripti |
| Dodavanje, izmena i brisanje skripti | Upravljanje skriptama |

## Biblioteka skripti

Skripte → **Nova skripta**:
- **Naziv**, **Opis**.
- **OS tip** — Linux (bash) ili Windows (PowerShell). Filter iznad liste prikazuje skripte po OS-u.
- **Maks. vreme izvršavanja (min)** — prazno = 15 min, najviše 60. Posle tog vremena izvršavanje se
  prekida i dobija status „istekla (timeout)“.
- **Sadržaj skripte**.

U listi: ikonica ▶ otvara Izvršavanje sa učitanom skriptom. Ugrađene skripte ne mogu da se menjaju
ni brišu. Pretraga traži po nazivu, opisu, autoru i sadržaju.

## Izvršavanje

1. Upiši skriptu, ili je učitaj: **Učitaj predložak** (iz biblioteke) ili **Brzi predlošci** (npr.
   zauzeće diska, pregled memorije, status servisa, aktivne konekcije).
2. Po potrebi promeni maksimalno vreme izvršavanja.
3. **Odaberi servere** — filter Svi / Linux / Windows; „Sve“ i „Ništa“ za brz izbor.
4. **Pokreni na N servera.**

Skripta se izvršava na svim izabranim serverima istovremeno. Za svaki server se vidi:
- status (u toku, uspešno, greška)
- izlaz uživo, dok skripta radi
- izlazni kod i trajanje

Skripte se izvršavaju sa pravima korisnika iz forme servera. Linux skripta može da koristi `sudo`
ako je u formi servera upisana sudo lozinka. Na Windows serverima skripta se izvršava kao
PowerShell.

### Otkazivanje

Dugme **Otkaži** prekida sva izvršavanja te skripte koja su još u toku. Prekida se i proces na
serveru, ne samo veza sa njim, pa skripta zaista staje. Prekinuta izvršavanja dobijaju status
„otkazana“.

### Statusi izvršavanja

| Status | Značenje |
|---|---|
| U toku | Skripta se izvršava |
| Uspešno | Završena sa izlaznim kodom 0 |
| Greška | Završena sa izlaznim kodom različitim od 0, ili server nije dostupan |
| Istekla (timeout) | Prekoračeno maksimalno vreme izvršavanja |
| Otkazana | Korisnik je prekinuo izvršavanje |

## Gde se vide ranija izvršavanja

- **Dashboard → Poslednja izvršavanja**, sa dugmetom za slanje izveštaja mejlom.
- **Logovi**, filter „Skripte“: ko je, kada i na kojim serverima pokrenuo skriptu, i sa kojim
  ishodom.

## Mejlovi

Na stranici **Alarmi**, u delu „Izvršavanje skripti“, po tenantu se uključuje:
- **Neuspešno izvršavanje skripte** — mejl kada skripta ne uspe na nekom serveru
- **Izveštaj posle svakog izvršavanja** — mejl sa rezultatom svakog pokretanja

Zakazane skripte imaju sopstveno podešavanje mejla (vidi poglavlje „Zakazivanje“).

## Saveti

- Skripta treba da radi bez pitanja (bez interaktivnog unosa). Na Linuxu je
  `DEBIAN_FRONTEND=noninteractive` već postavljen, pa `apt` ne čeka odgovor.
- Pre pokretanja na mnogo servera probaj skriptu na jednom.
- Za duge poslove (npr. backup) podigni maksimalno vreme izvršavanja.
- Za ponavljanje u određeno vreme koristi Zakazivanje, a za pokretanje na događaj (npr. kada server
  ode offline) Automatizaciju.
