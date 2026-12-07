# 12. NAS

Stranica **NAS** prikazuje stanje mrežnih skladišta: zdravlje pool-ova, popunjenost, diskove (stanje,
greške, temperaturu) i alarme koje javlja sam NAS. Za dodavanje i izmenu potrebna je dozvola
„Upravljanje NAS uređajima“.

## Izvori podataka

| Izvor | Kako se čita |
|---|---|
| **TrueNAS** (CORE i SCALE) | REST API (`/api/v2.0`) sa API ključem; SSH na NAS-u ne mora biti uključen |

Podrška za Synology i QNAP je planirana kao sledeći izvori.

## Dodavanje NAS-a

Prvo na TrueNAS-u napravi API ključ: ikonica podešavanja gore desno → **API Keys → Add**. Ključ
kopiraj odmah, jer se prikazuje samo jednom.

Zatim NAS → **Dodaj NAS**:
- **Naziv**, Lokacija, Opis.
- **Šema, adresa i port** NAS-a (podrazumevano https, port 443).
- **API ključ.** Pri izmeni, prazno polje znači da ostaje postojeći ključ.
- **Proveravaj TLS sertifikat** — isključeno po podrazumevanju, jer TrueNAS najčešće ima
  self-signed sertifikat.
- **Interval osvežavanja** — podrazumevano 60 s.
- **Pragovi:** popunjenost pool-a (%) i temperatura diska (°C). Prazno polje znači globalni prag
  (80 % i 50 °C), a 0 znači da se ta vrednost ne prati.
- **Mejl za upozorenja** — gasi samo mejlove za upozorenja tog NAS-a (vidi „Obaveštenja“).
- **Čuvanje istorije:** detaljni podaci 72 sata, zatim proseci po satu 365 dana.

Dugme **Testiraj konekciju** proverava adresu i ključ pre čuvanja i prikazuje verziju, pool-ove i
broj diskova.

## Lista

Kolone: Naziv, Izvor (adresa i verzija), Status (uz razlog i oznaku **Pool** kad postoji problem sa
pool-om), Pool-ovi (stanje i popunjenost), Diskovi (broj, najviša temperatura, broj diskova sa
problemom), Load / uptime.

Klik na NAS otvara detalje: sistem (verzija, ploča, CPU, RAM, uptime), tabelu pool-ova (stanje,
raspored, veličina, popunjenost, poslednji scrub), tabelu diskova (model, serijski broj, pool,
stanje, greške čitanja/pisanja/checksum, temperatura) i aktivne alarme sa NAS-a.

Popunjenost pool-a je sirova, kao `zpool list` (uključuje prostor za paritet), pa je veća od
iskorišćenog prostora koji TrueNAS prikazuje po dataset-ovima.

## Statusi

| Status | Značenje |
|---|---|
| **Online** | NAS odgovara i sve je u redu |
| **Upozorenje** | Problem sa pool-om, greške na disku ili pri scrub-u, popunjenost ili temperatura preko praga, ili aktivan alarm sa NAS-a nivoa WARNING ili višeg. Razlog se vidi uz status |
| **Offline** | API ne odgovara (NAS ugašen, pogrešna adresa ili ključ) |

**Problem sa pool-om** je pool koji nije ONLINE (npr. DEGRADED) ili disk u pool-u koji nije ONLINE
(FAULTED, REMOVED…). Označen je i posebnim crvenim bedžom **Pool**.

Temperatura ima histerezu od 2 °C, a popunjenost od 1 %: upozorenje se skida tek kada vrednost
padne malo ispod praga, da mejlovi ne bi stizali naizmenično.

Greške diska (R/W/C) se broje dok se na NAS-u ne obrišu (`zpool clear`), pa upozorenje traje do tada.

## Obaveštenja

- **Problem sa pool-om** šalje mejl **odmah**, mimo zbirnog mejla, i to **jednom** kada nastane.
  Kada se pool popravi, stiže jedan mejl o oporavku. Dok problem traje, novi mejlovi ne stižu.
- **Novi alarm sa NAS-a** nivoa WARNING ili višeg (npr. neuspela replikacija, neplaniran restart)
  upisuje se u Logove i ide u zbirni mejl. Alarmi koji su na NAS-u već postojali kad je dodat ne
  šalju se. INFO alarmi (uspešne replikacije i slično) se ignorišu.
- Upozorenje, offline i oporavak idu u zbirni mejl tenanta, kao kod servera.

Koja se obaveštenja šalju, podešava se po tenantu na stranici **Alarmi** (grupa „NAS“).

## Česte situacije

**NAS je Offline sa „API ključ odbijen (401)“.** Ključ je obrisan ili pogrešno unet; napravi novi
na TrueNAS-u i unesi ga u izmeni NAS-a.

**Alarm se i dalje prikazuje iako je rešen.** Aktivni alarmi dolaze sa samog NAS-a. Kada ga
TrueNAS ukloni ili ga ti ukloniš (dismiss) u TrueNAS-u, nestaje i ovde.

**Prazna kolona temperature.** Neki diskovi (ili diskovi u standby-ju) ne javljaju temperaturu.
