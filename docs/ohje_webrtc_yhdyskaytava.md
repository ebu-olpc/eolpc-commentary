<!--
SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
SPDX-License-Identifier: CC-BY-4.0
-->

# WebRTC-yhdyskäytävän sopimus (SMPTE 2110 ⇄ WHIP/WHEP)

Mitä etänä toimivan yhdyskäytävän (gateway) on tarjottava, jotta selostajasivu voi käyttää sitä samaan tapaan kuin
SRT-tuotantoa: yhdyskäytävä ottaa 2110-tuotannon, päättää mitkä signaalit lähtevät ulos WebRTC:nä, ja muuttaa
takaisin tulevan selostuksen 2110:ksi. Selostajan selain yhdistää **suoraan yhdyskäytävään**: ei Local commentarya,
eikä mitään asennettavaa selostajan tietokoneelle.

Selostajan puoli ottaa aina yhteyden ulospäin; yhdyskäytävä on palvelin kumpaankin suuntaan. Siksi se toimii
selostajalle minkä tahansa koti- tai toimisto-NATin takaa.

```
2110-20/-30 ──► yhdyskäytävä ──WHEP──► selostajasivu     tuleva striimi (kuva + ääni), useita katsojia
2110-20     ──► yhdyskäytävä ──WHEP──► selostajasivu     PGM kuva kuvassa -näkymään (valinnainen)
2110-30     ◄── yhdyskäytävä ◄──WHIP── selostajasivu     selostus, yksi päätepiste kutakin selostajapaikkaa kohti
```

Tila: sovelluksen puoli on rakennettu (tuotantotyyppi **WebRTC gateway**, *EOLPC:n* ja *Local SRT:n* rinnalla) ja
testattu korvaavaa yhdyskäytävää vasten, [test/fake-gateway.mjs](../test/fake-gateway.mjs). Ei vielä kokeiltu oikealla
yhdyskäytävällä. Isoilla kirjoitetut sanat (MUST = on pakko, SHOULD = pitäisi, MAY = saa) kuten RFC 2119:ssä.

---

## 1. Päätepisteet

Sovellus tallentaa **täydet URL-osoitteet**, jotka tuottaja syöttää tuotantokohtaisesti, joten polut ovat yhdyskäytävän
päätettävissä. Tämä rakenne on ehdotus:

| Tarkoitus                  | Metodi + URL                          | Suunta                  | Istuntoja yhtä aikaa |
|----------------------------|---------------------------------------|-------------------------|----------------------|
| Tuleva striimi             | `POST /whep/program`                  | yhdyskäytävä → sivu     | monta (yksi kutakin selostajaa kohti, plus varalla) |
| PGM (valinnainen)          | `POST /whep/pgm`                      | yhdyskäytävä → sivu     | monta                |
| Selostus, paikka *n*       | `POST /whip/commentary/<n>`           | sivu → yhdyskäytävä     | **yksi** (katso §4)  |
| Istunnon lopetus           | `DELETE <POSTin Location>`            |                         |                      |
| Trickle ICE (valinnainen)  | `PATCH <Location>`                    |                         |                      |
| Terveystila (valinnainen)  | `GET /health` → `200 {"ok":true}`     |                         |                      |

Yhdyskäytävä, joka ajaa useita tuotantoja yhtä aikaa, antaa kullekin omat URL-osoitteensa (esim. `/p/<tuotanto>/whep/program`).

## 2. Signalointi: mitä sivu lähettää

WHIP on RFC 9725, WHEP on draft-ietf-wish-whep. Sivun asiakas ([src/whip-whep.ts](../src/whip-whep.ts)):

- `POST`, jossa `Content-Type: application/sdp` ja runkona **täydellinen SDP-tarjous**. Sivu odottaa ICE-kandidaattien
  keräämistä (enintään 2 s) eikä käytä tricklea, joten kaikki sen kandidaatit ovat tarjouksessa. Yhdyskäytävän MUST
  hyväksyä tarjoukset ilman tricklea; PATCH-tuki on valinnainen.
- `Authorization: Bearer <token>`, kun tuottaja on syöttänyt tokenin kyseiselle URL:lle.
- Odottaa vastausta **`201 Created`**, jossa `Content-Type: application/sdp`, **SDP-vastaus** rungossa ja
  **`Location`**-otsake (absoluuttinen tai suhteellinen), joka nimeää istunnon. Mikä tahansa muu kuin 2xx-tila on
  virhe, ja vastauksen runko näytetään selostajalle, joten tee siitä lyhyt luettava syy.
- Poistuttaessa: `DELETE <Location>` samalla bearer-tokenilla. Sivu myös vain sulkee peer-yhteyden, kun välilehti
  kuolee, joten yhdyskäytävän MUST päättää istunnot itse aikakatkaisulla (ICE consent freshness, RFC 7675, tai ei
  RTP:tä ~10 sekuntiin).
- WHEP-tarjouksissa on kaksi `recvonly`-transceiveria, **ensin video, sitten ääni**, `bundlePolicy: max-bundle`.
- WHIP-tarjouksissa on yksi `sendonly`-ääniraita, plus yksi `sendonly`-videoraita, kun selostajalla on web-kamera
  päällä. Yhdyskäytävän MUST hyväksyä molemmat muodot.
- Sivu lähettää POSTin uudelleen virheen tai katkoksen jälkeen (uusi istunto, uusi `Location`); yhdyskäytävä ei saa
  (MUST NOT) vaatia DELETEä ennen uutta POSTia.

### Virheet

| Tila   | Milloin                                                       |
|--------|---------------------------------------------------------------|
| 401    | token puuttuu tai on väärä                                    |
| 404    | tuntematon päätepiste (esim. tuotantoa ei ole ladattu)        |
| 409    | WHIP-päätepiste varattu, vain jos päätät hylätä korvaamisen sijaan (§4) |
| 503    | lähdettä ei ole (ei 2110-virtaa) — sivu yrittää uudelleen      |

## 3. Selaimen näkemä HTTP

Selostajasivu tarjotaan **https**:n yli (tuotannossa `https://…osaas.io`, kehityksessä `http://localhost:8080`).
Siksi:

- Yhdyskäytävän MUST tarjota **HTTPS selainten luottamalla varmenteella** (ei itse allekirjoitettua). https-sivu ei
  voi kutsua pelkkää http-yhdyskäytävää (mixed content), ja kutsut yksityisiin osoitteisiin laukaisevat Chromen
  Local Network Access -kyselyn.
- **CORS** jokaisessa päätepisteessä ja jokaisessa `Location`-URL:ssa:
  - vastaa `OPTIONS`-esikyselyyn tilalla `204`
  - `Access-Control-Allow-Origin`: sovelluksen origin (määriteltävä lista; minkä tahansa originin heijastaminen on
    hyväksyttävää, kun bearer-tokenit ovat pakollisia)
  - `Access-Control-Allow-Methods: POST, PATCH, DELETE, OPTIONS`
  - `Access-Control-Allow-Headers: Authorization, Content-Type, If-Match`
  - `Access-Control-Expose-Headers: Location, Link, ETag`

## 4. Istunnot

- **WHEP**: kuinka monta katsojaa tahansa päätepistettä kohti; kaikki saavat saman enkoodauksen (enkoodaa kerran,
  jaa monelle; ei katsojakohtaista transkoodausta).
- **WHIP-selostus**: yksi julkaisija paikkaa kohti. Uusi POST samalle paikalle **korvaa** aiemman istunnon (sulkee
  sen) sen sijaan, että hylkäisi uuden: sivun uudelleen lataavan selostajan on päästävä heti takaisin lähetykseen, ja
  vanha istunto voi vielä näyttää elävältä useita sekunteja.
- WHIP-istunnon päättyminen ei saa (MUST NOT) pysäyttää 2110-30-lähtöä: kun kukaan ei julkaise, yhdyskäytävä lähettää
  selostusvirtaan **hiljaisuutta** (ja mustaa / slaten videona, jos sillä on videolähtö).

## 5. Media

### Sivulle (WHEP)

| | Vaatimus |
|---|---|
| Videokoodekki | **H.264**, constrained baseline tai main, **ei B-kehyksiä**, `packetization-mode=1`. VP8:aa MAY tarjota lisäksi. Ei HEVC/AV1 (kaikki selaimet eivät pura niitä). |
| Videoformaatti | Oletuksena 1280×720, valinnaisesti 1920×1080, progressiivinen, 25 tai 50 fps (1080i lomitus purettuna). |
| Avainkehykset | GOP ≤ 1 s, ja **IDR** yhden kehyksen sisällä PLI/FIR-pyynnöstä (uuden katsojan on nähtävä kuva heti). Oikeita IDR-kehyksiä, ei pelkkiä I-kehyksiä. |
| Bittinopeus | noin 2–4 Mb/s 720p:llä, 4–8 Mb/s 1080p:llä (tuleva); noin 1–1,5 Mb/s 360p:llä (PGM). |
| Ääni | **Opus 48 kHz**, stereo, 20 ms kehykset (10 ms SHOULD olla tuettu), `useinbandfec=1`, ei DTX:ää. |
| A/V-synkronointi | RTCP sender reportit yhteisellä NTP-kellolla äänelle ja videolle (muuten huulisynkka ajelehtii). |
| Äänilähde | ne 2110-30-kanavat, jotka yhdyskäytävän asetukset valitsevat tälle striimille. |
| PGM | vain video, ei koskaan ääntä (pienen kuvan ääni sekoittaisi selostajaa). Sivun WHEP-tarjouksessa PGM:lle on vain yksi `recvonly`-videorivi eikä äänirivia lainkaan; vastaa pelkällä videolla. |

### Sivulta (WHIP)

| | Mitä saapuu |
|---|---|
| Ääni | Opus 48 kHz. Sivu pyytää oletuksena monoa (`stereo=0` tarjouksessa), in-band FEC, ei DTX:ää, enintään 128 kb/s. Vastauksen SHOULD säilyttää `stereo=0`, jos yhdyskäytävä haluaa monoa; muuten palauta Opus ilman sitä. **Älä** vastaa toisella koodekilla. |
| Video | vain web-kameran kanssa: mitä Chrome/Edge/Firefox valitsevat vastauksesi listasta; hyväksy **VP8 ja H.264**. Enintään 1280×720 kameran kuvanopeudella. |
| 2110-30:een | 48 kHz L24, kanava-asettelu yhdyskäytävän valinnan mukaan (mono, tai mono kopioituna L/R-kanaville). Pakettiaika 1 ms (tai 125 µs) ST 2110-30 -yhdenmukaisuustason mukaan. |
| Ajoitus | yhdyskäytävä uudelleennäytteistää PTP-lukittuun 2110-kelloon (asynkroninen näytetaajuusmuunnos) ja pitää jitter-puskurinsa pienenä: tavoite **≤ 60 ms**, mukautuva, mieluummin pudottaa kuin kasvaa. |
| Aukot | pakettihäviö → Opus PLC/FEC; julkaisija poissa → hiljaisuus (§4). |

## 6. ICE ja verkko

- Yhdyskäytävällä MUST olla kandidaatteja, joihin avoin internet ylettyy: **julkinen IP** (tai 1:1-NAT, jonka julkinen
  osoite ilmoitetaan host-kandidaattina). ICE-lite riittää palvelimelle.
- Sen SHOULD tarjota myös **ICE over TCP** kiinteässä portissa (mieluiten 443) selostajille, joiden verkko estää UDP:n;
  sivun selaimet käyttävät TCP-kandidaatteja.
- Jos kumpikaan ei toimi jossain paikassa, tuottaja voi syöttää sovellukseen **TURN**-palvelimen (suunniteltu, katso §9);
  yhdyskäytävän ei itse tarvitse tietää siitä.
- Pidä kaikki media pienellä kiinteällä UDP-porttialueella (tai yhdessä multipleksatussa portissa), jotta palomuurit
  voidaan avata sille.
- DTLS-SRTP kuten missä tahansa WebRTC-pinossa. Yhdyskäytävä MAY lähettää `Link: <turn:…>; rel="ice-server"`
  -otsakkeita (RFC 9725 §4.6); sivu jättää ne toistaiseksi huomiotta.

## 7. Viive

Tavoitteet 2110-essenssistä selostajan korviin ja takaisin (ilman verkkomatkaa):

| Polku | Tavoite |
|---|---|
| 2110 → enkoodaus → paketointi (tuleva striimi) | ≤ 100 ms |
| WebRTC → dekoodaus → 2110-30 (selostus) | ≤ 80 ms (jitter-puskuri mukaan lukien) |

Vertailuksi: Local SRT -ketju mittaa noin 0,45 s päästä päähän 200 ms:n SRT-latenssilla.

Sovelluksen mittaustyökalut toimivat sellaisinaan:
- selostajasivun **testiääni** (1 kHz piippaus seinäkellon joka 10. sekunnilla) ja **testikuva** (valkoinen välähdys
  joka 10. sekunnilla);
- palvelimen **`/clock`** ja `/time` (NTP-tyylinen synkronointi).

Yhdyskäytävä, joka polttaa tulevaan striimiin seinäkellon (valinnainen), tekee tulevan viiveen luettavaksi yhdestä
kuvakaappauksesta.

## 8. Tietoturva

- Jokaisen päätepisteen SHOULD vaatia bearer-token. Sovellus säilyttää tokenit palvelimella ja antaa ne vain
  selostajasivuille, joilla on voimassa oleva linkki, joten yksi token tuotantoa kohti (tai paikkaa kohti WHIPille) riittää.
- Tokeneita verrataan vakioajassa; virheet eivät kerro, mikä osa oli väärin.
- Ei tunnuksia URL-osoitteissa (ne päätyvät lokeihin ja selainhistoriaan).

## 9. Mitä sovellus tekee

- Uusi siirtotapa **WebRTC (WHIP/WHEP)** tuottajan lomakkeella: tulevan striimin WHEP-URL + token, valinnainen PGM:n
  WHEP-URL + token, selostuksen WHIP-URL + token kullekin paikalle (uusi paikka kopioi edellisen seuraavalla numerolla),
  valinnainen TURN-palvelin, esikatselu-/dekooderiviive kuten SRT-lomakkeella.
- Intercom, kuva kuvassa, koko näyttö, Stop, tilat (*Running* heti kun sivu vastaanottaa tulevan striimin), testiääni,
  testikuva ja `/clock` toimivat kuten Local SRT:ssä.
- Jokainen osuus (tuleva, PGM, selostus) yhdistää itse uudelleen odottaen yritysten välillä 1, 2, 4 … enintään 10 s;
  yhteys, joka on ollut "disconnected"-tilassa 5 s, avataan uudelleen.
- Korvaava yhdyskäytävä, [test/fake-gateway.mjs](../test/fake-gateway.mjs) (`npm run fake-gateway`), noudattaa tätä
  sopimusta yhdellä tietokoneella; `npm run test:webrtc-gateway` ajaa sivun sitä vasten oikeassa selaimessa. Korvaava
  yhdyskäytävä on myös toimiva esimerkki signalointipuolesta (CORS, token, Location, 503 ilman signaalia).
- Ei vielä tehty: `--check` (esitarkistus), joka kutsuisi yhdyskäytävän `GET /health`-päätepistettä.

## 10. Yhdyskäytävän testaaminen ennen kuin sovellus tukee sitä

- **Sovellusta vasten yhdellä tietokoneella:** aja palvelinta paikallisesti, suunnittele *WebRTC gateway* -tuotanto
  `http://localhost:…`-osoitteilla (hyväksytään vain localhostille) ja avaa selostajalinkki muodossa `http://localhost:…`.
- **WHEP ulos:** mikä tahansa WHEP-soitin, esim. `gst-launch-1.0 whepsrc whep-endpoint=… ! decodebin ! autovideosink`,
  tai selainsivu, joka käyttää samoja kutsuja kuin [src/whip-whep.ts](../src/whip-whep.ts). Tarkista CORS ajamalla
  sivua toisesta originista.
- **WHIP sisään:** OBS 30+ (*Stream → WHIP*, bearer-token), GStreamerin `whipclientsink` tai ffmpegin WHIP-muxer;
  tarkista, että toinen julkaisu samalle paikalle korvaa ensimmäisen.
- Tarkista muodot, joita sivu oikeasti lähettää: pelkkä ääni, ääni + VP8, ääni + H.264, kaikki ilman tricklea.
