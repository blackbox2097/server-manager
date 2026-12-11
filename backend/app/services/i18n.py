# app/services/i18n.py -- I18N_V1 (backend): prevod poruka koje API vraca korisniku.
#
# Kod i dalje baca HTTPException / ValueError sa srpskom porukom (kao do sada). Handler u main.py
# pre slanja odgovora prevodi poruku po jeziku iz zaglavlja Accept-Language (frontend ga salje
# uz svaki zahtev): 'en' -> engleski tekst, 'sr' -> isti srpski tekst sa ispravnom dijakritikom.
# Poruka koje nema u katalogu prolazi neizmenjena (npr. greske sa servera/uredjaja -- str(e)).
#
# Nova poruka u kodu = nov red u EXACT (ili PATTERNS ako ima promenljivi deo).
import re

LANGUAGES = ("en", "sr")


def lang_of(request) -> str:
    """Jezik iz Accept-Language: 'sr…' -> sr, sve ostalo (i bez zaglavlja) -> en."""
    h = (request.headers.get("accept-language") or "").strip().lower()
    return "sr" if h.startswith("sr") else "en"


# srpska poruka u kodu -> (srpski sa dijakritikom ili None = isti, engleski)
EXACT: dict[str, tuple[str | None, str]] = {
    # -- prijava / nalozi
    "Previse neuspesnih pokusaja prijave. Pokusaj ponovo za 15 minuta.":
        ("Previše neuspešnih pokušaja prijave. Pokušaj ponovo za 15 minuta.", "Too many failed login attempts. Try again in 15 minutes."),
    "Pogresan username ili password": ("Pogrešan username ili lozinka", "Wrong username or password"),
    "Koristite LDAP login": ("Koristi LDAP prijavu", "Use the LDAP login"),
    "Nevazeci refresh token": ("Nevažeći refresh token", "Invalid refresh token"),
    "LDAP korisnici ne mogu mijenjati lozinku ovdje": ("LDAP korisnici ne mogu ovde da menjaju lozinku", "LDAP users cannot change the password here"),
    "Trenutna lozinka nije ispravna": (None, "The current password is not correct"),
    "Korisnik nije pronadjen": ("Korisnik nije pronađen", "User not found"),
    "Nepodrzan jezik": ("Nepodržan jezik", "Unsupported language"),
    "Nepoznat jezik": (None, "Unknown language"),
    "Token je istekao": (None, "The token has expired"),
    "Nevazeci token": ("Nevažeći token", "Invalid token"),
    "Korisnik ne postoji ili je deaktiviran": (None, "The user does not exist or is deactivated"),
    "Samo superadmin moze ovo": ("Samo superadmin može ovo", "Only a superadmin can do this"),
    "Nemate pristup ovom tenantu": (None, "You do not have access to this tenant"),
    "Nemate pristup ovom serveru": (None, "You do not have access to this server"),
    "Nemate pristup ovom uredjaju": ("Nemate pristup ovom uređaju", "You do not have access to this device"),
    # -- admin
    "Tenant nije pronadjen": ("Tenant nije pronađen", "Tenant not found"),
    "Tenant vec postoji": ("Tenant već postoji", "The tenant already exists"),
    "Neispravan slug format": (None, "Invalid slug format"),
    "username je obavezan": ("Username je obavezan", "Username is required"),
    "password je obavezan": ("Lozinka je obavezna", "Password is required"),
    "Minimum 10 karaktera": (None, "At least 10 characters"),
    "Username vec postoji": ("Username već postoji", "The username already exists"),
    "Operater nije pronadjen": ("Operater nije pronađen", "Operator not found"),
    "LDAP prijava još nije podržana -- koristi lokalni nalog": (None, "LDAP login is not supported yet -- use a local account"),
    "Slanje nije uspelo — proveri SMTP podešavanja i logove servera": (None, "Sending failed — check the SMTP settings and the server logs"),
    "Primalac nije pronadjen": ("Primalac nije pronađen", "Recipient not found"),
    "Ova email adresa je vec dodata": ("Ova email adresa je već dodata", "This email address has already been added"),
    "Nema definisanih primalaca za ovaj tenant": (None, "No recipients are defined for this tenant"),
    # -- backup
    "Backup lozinka mora imati najmanje 12 karaktera": (None, "The backup password must have at least 12 characters"),
    "Lozinka tvog naloga nije ispravna": (None, "Your account password is not correct"),
    "Fajl deluje prazan ili nevalidan": (None, "The file seems empty or invalid"),
    'Potrebno je uneti tacno "RESTORE" da potvrdis ovu akciju': ('Potrebno je uneti tačno "RESTORE" da potvrdiš ovu akciju', 'Type exactly "RESTORE" to confirm this action'),
    "Kljuc iz backup-a nije ispravan": ("Ključ iz backup-a nije ispravan", "The key in the backup is not valid"),
    "Pogresna backup lozinka": ("Pogrešna backup lozinka", "Wrong backup password"),
    "Backup lozinka nije podesena -- bez nje backup ne moze da sadrzi kljuc za sifrovanje (ENCRYPTION_KEY). Podesi je na stranici Backup.":
        ("Backup lozinka nije podešena -- bez nje backup ne može da sadrži ključ za šifrovanje (ENCRYPTION_KEY). Podesi je na stranici Backup.",
         "The backup password is not set -- without it the backup cannot contain the encryption key (ENCRYPTION_KEY). Set it on the Backup page."),
    "Backup lozinka je podesena za drugi ENCRYPTION_KEY -- podesi je ponovo.":
        ("Backup lozinka je podešena za drugi ENCRYPTION_KEY -- podesi je ponovo.", "The backup password was set for a different ENCRYPTION_KEY -- set it again."),
    "Neispravno ime backup fajla": (None, "Invalid backup file name"),
    "Backup fajl nije pronadjen": ("Backup fajl nije pronađen", "Backup file not found"),
    "Ovaj backup je napravljen sa drugim kljucem za sifrovanje -- unesi backup lozinku koja je vazila kad je backup napravljen.":
        ("Ovaj backup je napravljen sa drugim ključem za šifrovanje -- unesi backup lozinku koja je važila kad je backup napravljen.",
         "This backup was created with a different encryption key -- enter the backup password that was valid when the backup was created."),
    # -- serveri
    "Server nije pronadjen": ("Server nije pronađen", "Server not found"),
    "Server vec postoji u ovom tenantu": ("Server već postoji u ovom tenantu", "The server already exists in this tenant"),
    "Server vise ne postoji": ("Server više ne postoji", "The server no longer exists"),
    "Nevazeci status": ("Nevažeći status", "Invalid status"),
    "VM nije pronadjena u ovom tenantu": ("VM nije pronađena u ovom tenantu", "VM not found in this tenant"),
    "Server ne moze biti povezan sa VM na samom sebi": ("Server ne može biti povezan sa VM na samom sebi", "A server cannot be linked to a VM on itself"),
    "Ta VM je vec povezana sa drugim serverom": ("Ta VM je već povezana sa drugim serverom", "That VM is already linked to another server"),
    "kind mora biti server ili mgmt": (None, "kind must be server or mgmt"),
    "Automatska generacija SSH kljuca trenutno je podrzana samo za Linux servere":
        ("Automatsko generisanje SSH ključa trenutno je podržano samo za Linux servere", "Automatic SSH key generation is currently supported only for Linux servers"),
    "Server mora biti konfigurisan sa lozinkom (password ili key_and_password)":
        (None, "The server must be configured with a password (password or key_and_password)"),
    "Server nema sacuvanu SSH lozinku": ("Server nema sačuvanu SSH lozinku", "The server has no saved SSH password"),
    "Restart komanda nije potvrdjena od strane servera": ("Server nije potvrdio restart komandu", "The server did not confirm the restart command"),
    "Docker host nije pronadjen": ("Docker host nije pronađen", "Docker host not found"),
    "Kontejner nije pronadjen": ("Kontejner nije pronađen", "Container not found"),
    "Kljuc nije pronadjen": ("Ključ nije pronađen", "Key not found"),
    "Kljuc vec postoji": ("Ključ već postoji", "The key already exists"),
    "Potreban je kljuc ili putanja": ("Potreban je ključ ili putanja", "A key or a path is required"),
    "Upravljacka kartica (iLO/iDRAC) nije podesena u formi servera":
        ("Upravljačka kartica (iLO/iDRAC) nije podešena u formi servera", "The management card (iLO/iDRAC) is not set in the server form"),
    "Web interfejs servera nije podesen u formi servera": ("Web interfejs servera nije podešen u formi servera", "The server web interface is not set in the server form"),
    "sema mora biti http ili https": ("Šema mora biti http ili https", "The scheme must be http or https"),
    "Prag mora biti 0-100 (0 = ne prati)": (None, "The threshold must be 0-100 (0 = not monitored)"),
    "linux, windows, proxmox, esxi ili hyperv": (None, "linux, windows, proxmox, esxi or hyperv"),
    "auto, ssh ili winrm": (None, "auto, ssh or winrm"),
    "Neispravna IP adresa upravljacke kartice": ("Neispravna IP adresa upravljačke kartice", "Invalid IP address of the management card"),
    "Nijedan server nije dostupan": (None, "No server is reachable"),
    # -- mrezni uredjaji / UPS / NAS / web proxy
    "Uredjaj nije pronadjen": ("Uređaj nije pronađen", "Device not found"),
    "Uredjaj sa tim imenom vec postoji": ("Uređaj sa tim imenom već postoji", "A device with that name already exists"),
    "webScheme mora biti http ili https": (None, "webScheme must be http or https"),
    "Web port mora biti 1-65535": (None, "The web port must be 1-65535"),
    "Minimalni interval osvezavanja je 10 sekundi": ("Minimalni interval osvežavanja je 10 sekundi", "The minimum refresh interval is 10 seconds"),
    "Autodetekcija je trenutno podrzana samo za ViewPower": ("Autodetekcija je trenutno podržana samo za ViewPower", "Auto-detection is currently supported only for ViewPower"),
    "ViewPower nije vratio nijedan UPS": (None, "ViewPower returned no UPS"),
    "UPS nije pronadjen": ("UPS nije pronađen", "UPS not found"),
    "Izvor mora biti nut, viewpower ili snmp": (None, "The source must be nut, viewpower or snmp"),
    "NAS nije pronadjen": ("NAS nije pronađen", "NAS not found"),
    "API ključ je obavezan": (None, "The API key is required"),
    "snmpVersion mora biti v2c ili v3": (None, "snmpVersion must be v2c or v3"),
    "Polje je obavezno": (None, "The field is required"),
    "Šema mora biti http ili https": (None, "The scheme must be http or https"),
    "Port mora biti 1-65535": (None, "The port must be 1-65535"),
    "Minimalni interval osvežavanja je 15 sekundi": (None, "The minimum refresh interval is 15 seconds"),
    "Prag popunjenosti mora biti 0-100 %": (None, "The usage threshold must be 0-100 %"),
    "Prag temperature mora biti 0-100 °C": (None, "The temperature threshold must be 0-100 °C"),
    "Web proxy nije podesen na serveru (WEBPROXY_SECRET)": ("Web proxy nije podešen na serveru (WEBPROXY_SECRET)", "The web proxy is not set up on the server (WEBPROXY_SECRET)"),
    "CA sertifikat ne postoji -- koristi se sopstveni sertifikat ili https portovi jos nisu podeseni (scripts/webproxy-nginx.sh)":
        ("CA sertifikat ne postoji -- koristi se sopstveni sertifikat ili https portovi još nisu podešeni (scripts/webproxy-nginx.sh)",
         "The CA certificate does not exist -- a custom certificate is used or the https ports are not set up yet (scripts/webproxy-nginx.sh)"),
    "Svi proxy portovi su zauzeti -- pokusaj ponovo za par minuta": ("Svi proxy portovi su zauzeti -- pokušaj ponovo za par minuta", "All proxy ports are taken -- try again in a few minutes"),
    # -- skripte / izvrsavanje / automatizacija
    "Skripta nije pronadjena": ("Skripta nije pronađena", "Script not found"),
    "Skripta nije pronadjena u ovom tenantu": ("Skripta nije pronađena u ovom tenantu", "Script not found in this tenant"),
    "Skripta nije pronadjena ili je sistemska": ("Skripta nije pronađena ili je sistemska", "The script was not found or is a system script"),
    "Skripta vec postoji": ("Skripta već postoji", "The script already exists"),
    "Nisi odabrao nijedan server": (None, "No server selected"),
    "Sadrzaj skripte je prazan": ("Sadržaj skripte je prazan", "The script content is empty"),
    "Execution nije pronadjen": ("Izvršavanje nije pronađeno", "Execution not found"),
    "Nema aktivnih rezultata za otkazivanje (izvrsavanje je vec zavrseno)":
        ("Nema aktivnih rezultata za otkazivanje (izvršavanje je već završeno)", "Nothing active to cancel (the execution has already finished)"),
    "Prag (thresholdPercent) je obavezan za ovaj tip trigera": ("Prag (thresholdPercent) je obavezan za ovaj tip okidača", "The threshold (thresholdPercent) is required for this trigger type"),
    "Prag mora biti izmedju 1 i 100": ("Prag mora biti između 1 i 100", "The threshold must be between 1 and 100"),
    "Pravilo nije pronadjeno": ("Pravilo nije pronađeno", "Rule not found"),
    # AUTO_EVENTS_V1
    "Nepoznat dogadjaj": ("Nepoznat događaj", "Unknown event"),
    "Jedan ili vise izabranih resursa ne postoji": ("Jedan ili više izabranih resursa ne postoji", "One or more selected resources do not exist"),
    "Pravilo mora imati bar jednu akciju": (None, "The rule must have at least one action"),
    "Grupa nije pronadjena": ("Grupa nije pronađena", "Group not found"),
    # AUTO_EVENTS_V2
    "Za ovaj dogadjaj nije moguc uslov 'traje duze od'": ("Za ovaj događaj nije moguć uslov „traje duže od“", "The condition 'lasts longer than' is not possible for this event"),
    "Trajanje mora biti od 1 do 1440 min": (None, "The duration must be from 1 to 1440 min"),
    "Neispravan vremenski prozor": (None, "Invalid time window"),
    "Najduze cekanje mora biti od 1 do 240 min": ("Najduže čekanje mora biti od 1 do 240 min", "The longest wait must be from 1 to 240 min"),
    "Grupa sa tim nazivom vec postoji": ("Grupa sa tim nazivom već postoji", "A group with that name already exists"),
    "Server za izvrsavanje nije pronadjen u ovom tenantu": ("Server za izvršavanje nije pronađen u ovom tenantu", "The server to run on was not found in this tenant"),
    "Dogadjaj nije na serveru -- izaberi server na kome se skripta izvrsava": ("Događaj nije na serveru — izaberi server na kome se skripta izvršava", "The event is not on a server — choose the server the script runs on"),
    "cooldown ne moze biti negativan": ("Cooldown ne može biti negativan", "The cooldown cannot be negative"),
    # AUTO_STEPS_V1
    "Dogadjaj nije na serveru -- izaberi servere na kojima se korak izvrsava": ("Događaj nije na serveru — izaberi servere na kojima se korak izvršava", "The event is not on a server — choose the servers the step runs on"),
    "Izaberi bar jedan server za korak": (None, "Choose at least one server for the step"),
    "Jedan ili vise izabranih servera ne postoji": ("Jedan ili više izabranih servera ne postoji", "One or more selected servers do not exist"),
    "Ogranicenje mora biti od 1 do 1000 okidanja na sat": ("Ograničenje mora biti od 1 do 1000 okidanja na sat", "The limit must be from 1 to 1000 runs per hour"),
    "Previse koraka u pravilu": ("Previše koraka u pravilu", "Too many steps in the rule"),
    "Korak 'Sacekaj' ne moze biti poslednji": ("Korak „Sačekaj“ ne može biti poslednji", "The 'Wait' step cannot be the last one"),
    "Pravilo sa restartom ili gasenjem moze da menja samo superadmin": ("Pravilo sa restartom ili gašenjem može da menja samo superadmin", "Only a superadmin can change a rule with a restart or shutdown"),
    "Cekanje mora biti od 1 do 1440 min": ("Čekanje mora biti od 1 do 1440 min", "The wait must be from 1 to 1440 min"),
    "Neispravan URL webhook-a": (None, "Invalid webhook URL"),
    "URL webhook-a je obavezan": (None, "The webhook URL is required"),
    "Neispravan naziv zaglavlja": (None, "Invalid header name"),
    "Vrednost zaglavlja je obavezna": ("Vrednost zaglavlja je obavezna", "The header value is required"),
    "Tekst je predugacak": ("Tekst je predugačak", "The text is too long"),
    "Telo webhook-a nije ispravan JSON": (None, "The webhook body is not valid JSON"),
    "Neispravna email adresa": (None, "Invalid email address"),
    # -- patching
    "Patching nije podrzan za ovaj tip servera": ("Patching nije podržan za ovaj tip servera", "Patching is not supported for this server type"),
    "Pokretanje nije pronadjeno": ("Pokretanje nije pronađeno", "Run not found"),
    "Stanje se u medjuvremenu promenilo -- osvezi": ("Stanje se u međuvremenu promenilo -- osveži", "The state has changed in the meantime -- refresh"),
    "Azuriranje moze da se primeni samo posle provere koja je nasla azuriranja":
        ("Ažuriranje može da se primeni samo posle provere koja je našla ažuriranja", "Updates can be applied only after a check that found updates"),
    "Za server je u toku restart ili zahtev za restart -- sacekaj ga ili ga otkazi":
        ("Za server je u toku restart ili zahtev za restart -- sačekaj ga ili ga otkaži", "A restart or a restart request is in progress for the server -- wait for it or cancel it"),
    "Samo superadmin odobrava azuriranja": ("Samo superadmin odobrava ažuriranja", "Only a superadmin approves updates"),
    "Ovo azuriranje ne ceka odobrenje": ("Ovo ažuriranje ne čeka odobrenje", "This update is not waiting for approval"),
    "Moze se otkazati samo provera ili zahtev koji ceka odobrenje":
        ("Može se otkazati samo provera ili zahtev koji čeka odobrenje", "Only a check or a request waiting for approval can be cancelled"),
    "Na serveru upravo traje provera, azuriranje ili restart": ("Na serveru upravo traje provera, ažuriranje ili restart", "A check, an update or a restart is running on the server right now"),
    "Restart je vec u toku": ("Restart je već u toku", "A restart is already in progress"),
    "Sacekaj da se zavrsi provera ili azuriranje": ("Sačekaj da se završi provera ili ažuriranje", "Wait for the check or the update to finish"),
    "Server ne prijavljuje da treba restart": (None, "The server does not report that a restart is needed"),
    "Restart vec ceka odobrenje ili je u toku": ("Restart već čeka odobrenje ili je u toku", "A restart is already waiting for approval or in progress"),
    "Samo superadmin odobrava restart": (None, "Only a superadmin approves a restart"),
    "Restart ne ceka odobrenje": ("Restart ne čeka odobrenje", "The restart is not waiting for approval"),
    "Moze se otkazati samo restart koji ceka odobrenje": ("Može se otkazati samo restart koji čeka odobrenje", "Only a restart waiting for approval can be cancelled"),
    "Za ovaj server vec traje provera ili azuriranje": ("Za ovaj server već traje provera ili ažuriranje", "A check or an update is already running for this server"),
    "Nista nije izabrano": ("Ništa nije izabrano", "Nothing selected"),
    "Za patching treba root pristup: SSH korisnik root ili sudo lozinka u formi servera":
        (None, "Patching needs root access: the SSH user root or a sudo password in the server form"),
    "Nepodrzan OS (podrzani: Debian/Ubuntu, RHEL/Fedora, Alpine, Windows)":
        ("Nepodržan OS (podržani: Debian/Ubuntu, RHEL/Fedora, Alpine, Windows)", "Unsupported OS (supported: Debian/Ubuntu, RHEL/Fedora, Alpine, Windows)"),
    "Nema poznatih updater jedinica": (None, "No known updater units"),
    "Neispravan ID azuriranja": ("Neispravan ID ažuriranja", "Invalid update ID"),
    "Politika je upravo pokrenuta -- pokusaj ponovo za minut": ("Politika je upravo pokrenuta -- pokušaj ponovo za minut", "The policy has just been started -- try again in a minute"),
    # -- zakazivanje
    "Izaberi raspored: ponavljanje (cron) ili jednokratno vreme": (None, "Choose a schedule: recurring (cron) or a one-time run"),
    "Nepoznata kategorija": (None, "Unknown category"),
    "Naziv je obavezan": (None, "The name is required"),
    "Vreme jednokratnog pokretanja je već prošlo": (None, "The one-time run time has already passed"),
    "Raspored nije pronadjen": ("Raspored nije pronađen", "Schedule not found"),
    "Vreme jednokratnog pokretanja je prošlo -- izmeni raspored": (None, "The one-time run time has passed -- edit the schedule"),
    "Opseg mora biti izmedju 1 dana i 62 dana": ("Opseg mora biti između 1 i 62 dana", "The range must be between 1 and 62 days"),
    "Odaberi skriptu iz ovog tenanta": (None, "Choose a script from this tenant"),
    "Odaberi bar jedan server": (None, "Choose at least one server"),
    "Jedan ili vise odabranih servera ne postoji u ovom tenantu": ("Jedan ili više odabranih servera ne postoji u ovom tenantu", "One or more selected servers do not exist in this tenant"),
    "Nepoznata akcija": (None, "Unknown action"),
    "Trajanje mora biti 15 min do 24 h": (None, "The duration must be 15 min to 24 h"),
    "Paralelno: 1 do 20 servera": (None, "In parallel: 1 to 20 servers"),
    "Server ne pripada ovom tenantu ili ne podrzava patching": ("Server ne pripada ovom tenantu ili ne podržava patching", "The server does not belong to this tenant or does not support patching"),
    "Jedan ili vise odabranih servera ne pripada ovom tenantu ili ne podrzava patching": ("Jedan ili više odabranih servera ne pripada ovom tenantu ili ne podržava patching", "One or more selected servers do not belong to this tenant or do not support patching"),   # PATCH_MULTI_V1
    "Kategorija rasporeda ne moze da se menja": ("Kategorija rasporeda ne može da se menja", "The schedule category cannot be changed"),
    "Raspored sa tim nazivom već postoji u ovom tenantu": (None, "A schedule with that name already exists in this tenant"),
    "Skripta rasporeda vise ne postoji": ("Skripta rasporeda više ne postoji", "The schedule's script no longer exists"),
    "Raspored nema nijedan server": (None, "The schedule has no servers"),
    "Raspored je upravo pokrenut -- pokusaj ponovo za minut": ("Raspored je upravo pokrenut -- pokušaj ponovo za minut", "The schedule has just been started -- try again in a minute"),
    "Cron izraz mora imati 5 polja: minut sat dan-u-mesecu mesec dan-u-nedelji":
        (None, "A cron expression must have 5 fields: minute hour day-of-month month day-of-week"),
    "prazno polje dana u nedelji": ("Prazno polje dana u nedelji", "Empty day-of-week field"),
    "korak mora biti >= 1": ("Korak mora biti >= 1", "The step must be >= 1"),
    # -- infrastruktura
    "Model nije pronadjen": ("Model nije pronađen", "Model not found"),
    "Imena portova se ponavljaju": (None, "Port names repeat"),
    "Visina uredjaja mora biti 1-60 U": ("Visina uređaja mora biti 1-60 U", "The device height must be 1-60 U"),
    "Visina racka mora biti 1-60 U": (None, "The rack height must be 1-60 U"),
    "Prostorija nije pronadjena": ("Prostorija nije pronađena", "Room not found"),
    "Lokacija nije pronadjena": ("Lokacija nije pronađena", "Site not found"),
    "Uredjaj moze biti povezan sa najvise jednom stavkom iz monitoringa":
        ("Uređaj može biti povezan sa najviše jednom stavkom iz monitoringa", "A device can be linked to at most one monitoring item"),
    "Uredjaj ne moze biti povezan sam sa sobom": ("Uređaj ne može biti povezan sam sa sobom", "A device cannot be linked to itself"),
    "Uredjaj za vezu nije pronadjen": ("Uređaj za vezu nije pronađen", "The device to link was not found"),
    "Rack nije pronadjen": ("Rack nije pronađen", "Rack not found"),
    "Rack nije u istoj prostoriji kao uredjaj": ("Rack nije u istoj prostoriji kao uređaj", "The rack is not in the same room as the device"),
    "Ovaj model ne ide u rack": (None, "This model does not go into a rack"),
    "Pozicija mora biti >= 1": (None, "The position must be >= 1"),
    "Strana mora biti 'front' ili 'rear'": (None, "The side must be 'front' or 'rear'"),
    "Kabl ne moze da spaja port sam sa sobom": ("Kabl ne može da spaja port sam sa sobom", "A cable cannot connect a port to itself"),
    "Kabl nije pronadjen": ("Kabl nije pronađen", "Cable not found"),
    "Modul se unosi samo za SFP/QSFP slotove": (None, "A module can be entered only for SFP/QSFP slots"),
    "Port je u medjuvremenu povezan -- osvezi prikaz": ("Port je u međuvremenu povezan -- osveži prikaz", "The port was connected in the meantime -- refresh the view"),
    "Ime porta mora imati 1-40 znakova": (None, "The port name must have 1-40 characters"),
    "Ime porta ne sme sadrzati '@'": ("Ime porta ne sme sadržati '@'", "The port name must not contain '@'"),
    "Duzina mora biti pozitivna": ("Dužina mora biti pozitivna", "The length must be positive"),
    "Lokacija sa tim nazivom vec postoji": ("Lokacija sa tim nazivom već postoji", "A site with that name already exists"),
    "Prostorija sa tim nazivom vec postoji u ovoj lokaciji": ("Prostorija sa tim nazivom već postoji u ovoj lokaciji", "A room with that name already exists at this site"),
    "Rack sa tim nazivom vec postoji u ovoj prostoriji": ("Rack sa tim nazivom već postoji u ovoj prostoriji", "A rack with that name already exists in this room"),
    "Taj mrezni uredjaj je vec povezan sa drugim uredjajem u racku": ("Taj mrežni uređaj je već povezan sa drugim uređajem u racku", "That network device is already linked to another device in a rack"),
    "Taj server je vec povezan sa drugim uredjajem u racku": ("Taj server je već povezan sa drugim uređajem u racku", "That server is already linked to another device in a rack"),
    "Taj UPS je vec povezan sa drugim uredjajem u racku": ("Taj UPS je već povezan sa drugim uređajem u racku", "That UPS is already linked to another device in a rack"),
    "Zapis vec postoji": ("Zapis već postoji", "The record already exists"),
}

# reci koje se ubacuju u poruke sa promenljivim delom ({what}, {label})
WORDS: dict[str, tuple[str | None, str]] = {
    "Server": (None, "Server"), "Server za izvrsavanje": ("Server za izvršavanje", "Execution server"),
    "UPS": (None, "UPS"), "NAS": (None, "NAS"), "Mrezni uredjaj": ("Mrežni uređaj", "Network device"),
}

# poruke sa promenljivim delom: regex nad srpskom porukom -> (srpski sablon, engleski sablon)
# {0}, {1}... su grupe iz regexa; {w0} je grupa 0 prevedena preko WORDS
_P = [
    (r"(.+) nije pronadjen u ovom tenantu", "{w0} nije pronađen u ovom tenantu", "{w0} not found in this tenant"),
    (r"Nemate dozvolu: (.+)", "Nemate dozvolu: {0}", "Missing permission: {0}"),
    (r"(.+) nije u istoj prostoriji", "{0} nije u istoj prostoriji", "{0} is not in the same room"),
    (r"(.+) je i sam povezan sa drugim uredjajem -- veza ide samo na glavnu stavku",
     "{0} je i sam povezan sa drugim uređajem -- veza ide samo na glavnu stavku",
     "{0} is itself linked to another device -- link only to the main item"),
    (r"Uredjaj ne staje: zauzimao bi U(\d+)-U(\d+), a rack ima (\d+) U",
     "Uređaj ne staje: zauzimao bi U{0}-U{1}, a rack ima {2} U",
     "The device does not fit: it would take U{0}-U{1}, and the rack has {2} U"),
    (r"Mesto je zauzeto: (.+)", "Mesto je zauzeto: {0}", "The place is taken: {0}"),
    (r"Lokacija ima (\d+) prostorija -- prvo ih obrisi ili premesti",
     "Lokacija ima {0} prostorija -- prvo ih obriši ili premesti", "The site has {0} rooms -- delete or move them first"),
    (r"Prostorija ima (\d+) uredjaja -- prvo ih obrisi ili premesti",
     "Prostorija ima {0} uređaja -- prvo ih obriši ili premesti", "The room has {0} devices -- delete or move them first"),
    (r"(.+): uredjaj nema portove \(nema model ni mrezne portove\)",
     "{0}: uređaj nema portove (nema model ni mrežne portove)", "{0}: the device has no ports (no model and no network ports)"),
    (r"(.+): port '(.+)' ne postoji", "{0}: port '{1}' ne postoji", "{0}: port '{1}' does not exist"),
    (r"(.+): zadnja strana postoji samo kod panela", "{0}: zadnja strana postoji samo kod panela", "{0}: the rear side exists only on panels"),
    (r"Posle izmene ne postoje portovi na kojima su kablovi: (.+) -- prvo otkaci te kablove",
     "Posle izmene ne postoje portovi na kojima su kablovi: {0} -- prvo otkači te kablove",
     "After the change, the ports with cables would no longer exist: {0} -- unplug those cables first"),
    (r"Model '(.+)' ne postoji u biblioteci", "Model '{0}' ne postoji u biblioteci", "Model '{0}' does not exist in the library"),
    (r"Ovaj uredjaj vec ima povezane stavke \((.+)\) -- ne moze biti i sam povezan",
     "Ovaj uređaj već ima povezane stavke ({0}) -- ne može biti i sam povezan",
     "This device already has linked items ({0}) -- it cannot be linked itself"),
    (r"Rack ne moze biti nizi od (\d+) U: (.+) bi ostao van racka",
     "Rack ne može biti niži od {0} U: {1} bi ostao van racka", "The rack cannot be lower than {0} U: {1} would end up outside the rack"),
    (r"Nepoznat tip modula '(.+)'", "Nepoznat tip modula '{0}'", "Unknown module type '{0}'"),
    (r"(.+) je vec povezan \(sa (.+)\)", "{0} je već povezan (sa {1})", "{0} is already connected (to {1})"),
    (r"(.+): server se upravo restartuje", "{0}: server se upravo restartuje", "{0}: the server is restarting right now"),
    (r"(.+): provera ili azuriranje vec traje", "{0}: provera ili ažuriranje već traje", "{0}: a check or an update is already running"),
    (r"Na serveru (.+) je u toku ažuriranje \(patching\) -- skripta je pokrenuta, ali proveri da ne koristi apt/dnf ili restart\.",
     "Na serveru {0} je u toku ažuriranje (patching) -- skripta je pokrenuta, ali proveri da ne koristi apt/dnf ili restart.",
     "An update (patching) is running on {0} -- the script was started, but make sure it does not use apt/dnf or restart."),
    (r"Nije na listi provere: (.+)", "Nije na listi provere: {0}", "Not on the check list: {0}"),
    (r"Kljuc je u upotrebi na (\d+) servera", "Ključ je u upotrebi na {0} servera", "The key is in use on {0} servers"),
    (r"Generisanje/instalacija kljuca nije uspela: (.+)", "Generisanje/instalacija ključa nije uspela: {0}", "Generating/installing the key failed: {0}"),
    (r"Ne mogu da dobijem listu procesa: (.+)", "Ne mogu da dobijem listu procesa: {0}", "Cannot get the process list: {0}"),
    (r"trigger mora biti jedan od: (.+)", "Okidač mora biti jedan od: {0}", "The trigger must be one of: {0}"),
    (r"Tip porta mora biti jedan od: (.+)", "Tip porta mora biti jedan od: {0}", "The port type must be one of: {0}"),
    (r"Izvor mora biti jedan od: (.+)", "Izvor mora biti jedan od: {0}", "The source must be one of: {0}"),
    (r"Backup nije uspeo: (.+)", "Backup nije uspeo: {0}", "Backup failed: {0}"),
    (r"Fajl nije ispravan Server Manager backup \((.+)\)", "Fajl nije ispravan Server Manager backup ({0})", "The file is not a valid Server Manager backup ({0})"),
    (r"Neispravan cron izraz: (.+)", "Neispravan cron izraz: {0}", "Invalid cron expression: {0}"),
    (r"Neispravno ime paketa: (.+)", "Neispravno ime paketa: {0}", "Invalid package name: {0}"),
    (r"Uredjaj ne odgovara na web \((.+)\) -- podesi web port u formi uredjaja",
     "Uređaj ne odgovara na web ({0}) -- podesi web port u formi uređaja",
     "The device does not respond on the web ({0}) -- set the web port in the device form"),
]
PATTERNS = [(re.compile(rx, re.S), sr, en) for rx, sr, en in _P]


def _word(w: str, lang: str) -> str:
    sr, en = WORDS.get(w, (None, None))
    if en is None:
        return w
    return en if lang == "en" else (sr or w)


def translate(msg, lang: str):
    """Poruka iz koda (srpski) -> tekst na jeziku korisnika. Nepoznata poruka se vraca neizmenjena."""
    if not isinstance(msg, str) or not msg:
        return msg
    hit = EXACT.get(msg)
    if hit:
        sr, en = hit
        return en if lang == "en" else (sr or msg)
    for rx, sr_t, en_t in PATTERNS:
        m = rx.fullmatch(msg)
        if m:
            g = m.groups()
            return (en_t if lang == "en" else sr_t).format(*g, w0=_word(g[0], lang) if g else "")
    return msg


# ── tekstovi stanja / upozorenja (last_error, razlog u logu, mejl) ──────────────────────────
# Katalog je u app/status_messages.json -- isti fajl koristi i frontend (ucitava se pri build-u).
import json as _json
from pathlib import Path as _Path

_ST = _json.loads((_Path(__file__).resolve().parent.parent / "status_messages.json").read_text(encoding="utf-8"))
_ST_EXACT: dict = _ST["exact"]
_ST_WORDS: dict = _ST["words"]
_ST_PATTERNS = [(re.compile(rx, re.S), sr, en) for rx, sr, en in _ST["patterns"]]


def _st_fmt(tpl: str, groups: tuple, lang: str) -> str:
    w = {}
    for i, g in enumerate(groups):
        sr, en = _ST_WORDS.get(g, (None, None))
        w[f"w{i}"] = g if en is None else (en if lang == "en" else (sr or g))
        if f"{{t{i}}}" in tpl:
            w[f"t{i}"] = translate_text(g or "", lang)   # grupa koja je i sama tekst stanja
    return tpl.format(*groups, **w)


def _st_exact(s: str, lang: str):
    hit = _ST_EXACT.get(s)
    if hit:
        sr, en = hit
        return en if lang == "en" else (sr or s)
    return None


def _st_pattern(s: str, lang: str):
    for rx, sr_t, en_t in _ST_PATTERNS:
        m = rx.fullmatch(s)
        if m:
            return _st_fmt(en_t if lang == "en" else sr_t, m.groups(), lang)
    return None


def translate_text(s, lang: str):
    """Tekst stanja (moze biti spojen sa ' | ', '; ' ili ', ') -> jezik korisnika, deo po deo.
    Nepoznat deo ostaje kakav jeste (npr. poruka koju je vratio sam uredjaj)."""
    if not isinstance(s, str) or not s:
        return s
    r = _st_exact(s, lang)
    if r is not None:
        return r
    for sep in (" | ", "; "):
        if sep in s:
            return sep.join(translate_text(p, lang) for p in s.split(sep))
    if ", " in s:                       # lista poznatih delova ("CPU …, RAM …") -- pre sablona,
        parts = s.split(", ")           # da (.+) u sablonu ne proguta ostatak liste
        tr = [_st_exact(p, lang) or _st_pattern(p, lang) for p in parts]
        if all(x is not None for x in tr):
            return ", ".join(tr)
    r = _st_pattern(s, lang)
    return s if r is None else r
