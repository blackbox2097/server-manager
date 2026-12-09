# 1. Prvi koraci

## Prijava

Aplikacija se otvara u browseru na adresi servera na kome je instalirana (npr.
`http://192.168.1.10`). Prijava ide korisničkim imenom i lozinkom.

- Posle **5 neuspešnih pokušaja u 15 minuta** prijava za to korisničko ime je blokirana 15 minuta.
- Ostaješ prijavljen dok se ne odjaviš, najduže 30 dana od prijave.
- Lozinka se menja u korisničkom meniju (gore desno) → „Promeni lozinku“.
- Posle instalacije postoji samo nalog `superadmin` sa lozinkom `ChangeMe123!`. Lozinku treba
  promeniti odmah.

## Jezik

Interfejs je na **engleskom** (podrazumevano) i **srpskom**. Jezik se bira u korisničkom meniju
(EN / SR) ili na stranici za prijavu. Pamti se po korisniku, pa važi na svakom računaru. Superadmin
može da podesi i jezik operatera (Admin → Operateri).

- Format datuma i vremena je isti na oba jezika (`9. 12. 2026. 14:05`); po jeziku se menjaju samo
  nazivi dana i meseci.
- Poruke o greškama, razlozi upozorenja (npr. „CPU 95% (prag 90%)“) i dijagnoze patchinga
  prikazuju se na jeziku korisnika, i za starije zapise.
- Mejlovi se šalju na jeziku izabranom za svakog primaoca (poglavlje „Alarmi, mejlovi i logovi“).

## Tenanti

Tenant je jedan klijent ili jedna celina (firma, lokacija). Serveri, mrežni uređaji, UPS-ovi, NAS-ovi,
skripte, rasporedi i primaoci mejlova pripadaju tenantu.

- Aktivni tenant se bira u vrhu stranice. Skoro sve stranice prikazuju podatke samo za izabrani
  tenant; promena tenanta odmah osvežava stranicu.
- Dashboard je izuzetak: prikazuje sve tenante kojima korisnik ima pristup.
- Tenante pravi superadmin (Admin → Tenanti). Svaki tenant ima boju, koja se vidi kao tačka uz
  naziv.

## Dashboard

Dashboard daje pregled stanja kroz sve dostupne tenante.

- **Semafori:** po jedan red za servere, mrežne uređaje, UPS-ove i NAS-ove, sa brojem uređaja po statusu
  (online, upozorenje, offline). Klik na broj otvara listu tih uređaja.
- **Problematični serveri** i **Problematični mrežni uređaji:** samo uređaji koji su trenutno u
  upozorenju ili offline, grupisani po tenantu. Klik na red otvara taj tenant.
- **Sakrivanje problema:** dugme za sakrivanje uklanja uređaj sa liste samo za tebe. Uređaj se
  ponovo pojavljuje pri sledećoj promeni statusa.
- **Poslednja izvršavanja** skripti i **Poslednje aktivnosti** (iz audit loga).
- Opterećenje samog Server Manager servera (CPU i RAM).

## Statusi

| Status | Značenje |
|---|---|
| **Online** | Uređaj odgovara i sve je u granicama |
| **Upozorenje** | Uređaj odgovara, ali nešto nije u redu: server je preko praga za CPU, RAM ili disk; mrežni uređaj ima greške na portu; UPS je u stanju upozorenja; NAS ima problem sa pool-om, diskom, popunjenošću ili temperaturom. Razlog se vidi uz status |
| **Offline** | Uređaj ne odgovara, ili prijava na njega ne uspeva |
| **Nepoznato** | Uređaj je tek dodat i još nije proveren |

Status se ne menja na prvi znak problema. Promena se potvrđuje tek kada se ponovi u dve uzastopne
provere, da kratak zastoj ne bi pravio lažne alarme. Zato se pad uređaja u aplikaciji vidi sa
kašnjenjem od jednog do dva intervala provere (za servere podrazumevano 30 s).

Svaka potvrđena promena statusa:
- upisuje se u logove
- šalje se mejlom, u zbirnom mejlu tenanta (vidi poglavlje „Alarmi, mejlovi i logovi“)
- može da pokrene pravilo automatizacije

## Rad sa listama

Sve liste imaju isti raspored:

- Naslov i broj stavki su gore levo. Kada je uključen filter, broj glasi „X od Y“.
- Filteri, pretraga i dugme za dodavanje su gore desno.
- Klik na naslov kolone sortira listu; drugi klik obrće redosled.
- Širina kolone se menja prevlačenjem desne ivice njenog naslova; dupli klik na ivicu je sužava
  na najmanju širinu u koju sadržaj staje. Kolona ne može biti uža od najšireg sadržaja. Širine
  se pamte u pregledaču; dugme sa ikonicom kolona (u traci iznad liste ili u zaglavlju poslednje
  kolone) vraća podrazumevane.
- Akcije za svaku stavku su ikonice na kraju reda; opis se vidi kada se pokazivač zadrži na
  ikonici.
- Brisanje uvek traži potvrdu.
- Podaci o stanju uređaja osvežavaju se sami, bez ponovnog učitavanja stranice.
