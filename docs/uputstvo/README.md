# Server Manager — korisničko uputstvo

Uputstvo je namenjeno korisnicima aplikacije: superadminima i operaterima. Opisuje šta koja
stranica radi i kako se obavljaju uobičajeni poslovi. Instalacija je opisana u `README.md` u
korenu projekta. Uputstvo na engleskom je u `docs/uputstvo/en/`.

## Sadržaj

1. [Prvi koraci](01-prvi-koraci.md) — prijava, jezik, tenanti, Dashboard, statusi
2. [Serveri](02-serveri.md) — dodavanje, nadzor, terminal, procesi, pragovi, web interfejs, SSH ključevi
3. [Mrežni uređaji](03-mrezni-uredjaji.md) — SNMP, upozorenja po portu, web interfejs uređaja
4. [UPS](04-ups.md) — NUT i ViewPower, statusi, hitna obaveštenja
5. [Skripte i izvršavanje](05-skripte-i-izvrsavanje.md) — biblioteka skripti, pokretanje, otkazivanje
6. [Patching](06-patching.md) — provera, primena, restart, odobrenje, politike
7. [Zakazivanje](07-zakazivanje.md) — rasporedi skripti i patchinga, kalendar, pravila politika
8. [Automatizacija](08-automatizacija.md) — pravila koja pokreću skripte na događaje
9. [Alarmi, mejlovi i logovi](09-alarmi-i-logovi.md) — primaoci, prekidači, zbirni mejl, logovi
10. [Lokacije i rackovi](10-lokacije-i-rackovi.md) — lokacije, prostorije, rackovi, pečovanje
11. [Administracija](11-administracija.md) — tenanti, operateri, SMTP, backup i restore, modeli uređaja (superadmin)
12. [NAS](12-nas.md) — TrueNAS Core (API ključ) i Synology (SNMP), pool-ovi i volumeni, diskovi, hitna obaveštenja

## Ko šta vidi

- **Superadmin** vidi sve tenante i ima pristup admin delu (tenanti, operateri, SMTP, backup,
  modeli uređaja).
- **Operater** vidi samo tenante koje mu je superadmin dodelio i radi samo ono za šta ima dozvolu
  u tom tenantu. Dugmad za akcije bez dozvole se ne prikazuju.

Operateru se tenant dodeljuje u Admin → Operateri. Dodeljen tenant uvek može da se pregleda, a
ostale dozvole se uključuju po potrebi:

| Dozvola | Šta omogućava |
|---|---|
| Pokretanje skripti | Izvršavanje skripti na serverima |
| Upravljanje skriptama | Dodavanje i izmena skripti, zakazivanje skripti |
| Upravljanje serverima | Dodavanje, izmena i brisanje servera, patching i njegovo zakazivanje, web interfejs servera |
| SSH ključevi | SSH ključevi tenanta |
| Upravljanje mrežnim uređajima | Mrežni uređaji i njihov web interfejs |
| Upravljanje UPS uređajima | UPS uređaji |
| Upravljanje NAS uređajima | NAS uređaji |

## Pomoć u aplikaciji

Na stranicama sa pravilima koja nisu očigledna nalazi se sklopivi blok „ⓘ Kako ovo radi?“. Tekst u
njemu i ovo uputstvo opisuju isto ponašanje.
