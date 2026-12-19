# NäraTV

Slumpmässig videochatt i webbläsaren. Du trycker på TV-ikonen, ger kameran
åtkomst och matchas med en främling. Inget konto, inget att installera.

**Live:** https://naratv-livid.vercel.app

Designen följer mobilskissen: brusig mörk bakgrund, TV-logotyp, grön
räknare med antal personer online, två filter (`JAG ÄR`, `LAND`),
kameraförhandsvisning med regler-texten och en vit flikrad längst ner.

```
npm start     # http://localhost:4173 – inga beroenden behövs
npm install   # bara för testerna (jsdom)
npm test      # matchning, websocket, samtalsflöde och boot i jsdom
```

## Testa själv

1. Öppna sidan.
2. Godkänn reglerna och tryck på TV-ikonen i mitten av flikraden.
3. Öppna samma adress i **en flik till** (eller på mobilen i samma nätverk)
   och gör likadant – de två flikarna matchas med varandra.

Är kameran blockerad (till exempel i en inbäddad förhandsvisning) erbjuder
felrutan **testläge**: en animerad bild skickas i stället för kamera, så att
hela flödet går att prova ändå. Det finns också en knapp för att öppna sidan i
en egen flik.

## Så funkar det

| Del | Vad den gör |
| --- | --- |
| `JAG ÄR` | Kön och vem du vill träffa. Används bara för matchning, sparas lokalt. |
| `LAND` | Land du helst vill prata med. Hittar vi ingen där letar vi i hela världen efter 4 sekunder. |
| TV-ikonen | Startar sökningen. Ett tryck till avslutar. |
| `Nästa` | Hoppar vidare till en ny person direkt. |
| Chatt | Textmeddelanden till personen du pratar med (max 300 tecken). |
| Rapportera | Avslutar samtalet direkt och visar en bekräftelse. |
| Mikrofon / kamera | Stänger av spår utan att avbryta samtalet. |

Video och ljud går **direkt mellan de två webbläsarna** (WebRTC). Servern
skickar bara själva handskakningen och håller reda på kön – den ser aldrig
bild eller ljud.

## Matchningen

`server/hall.mjs` är ren logik och testas separat:

* två personer som söker samtidigt paras ihop, en blir `caller` och en `callee`
* samma land först, hela världen efter 4 sekunder
* kön/filter respekteras åt båda håll
* den du just hoppade över paras inte ihop med dig igen på 8 sekunder
* hoppar du får den andra veta det och hamnar i kön igen
* stänger du fliken får partnern `peer-left` och räknaren uppdateras

## Säkerhet och moderering

Två saker kontrolleras: vad som **skrivs** och vad som **syns i bild**.

### Chatten

`src/moderation.js` är en liten, beroendefri ordlista som läser samma
meddelande på flera sätt, så att enkel kryptering inte hjälper:

| Sätt | Vad det gör | Exempel som fastnar |
| --- | --- | --- |
| `plain` | leet avkodas (`@`→a, `1`→i, `3`→e), allt som inte är bokstäver tas bort | `f!tt@n`, `f1tta`, `fiiiiittan` |
| `strict` | symboler och siffror blir **avgränsare** i stället för bokstäver | `k@?u?k`, `k@?u?k?e?n`, `k.u.k` |
| `fuzzy` | enstaka bokstäver i ett ord får hoppas över, och enskilda bokstäver limmas ihop | `k.a.u.k`, `k@a@u@k`, `k a u k`, `f1iitt4`, `suxg mig` |
| `runs` | dubblade bokstäver och brus kollapsar | `kuuuk`, `ssnnoopppp`, `kaaauuuk` |
| `varannan` | ordet läses i varannan bokstav | `kauak`, `sanaoapap`, `vaaagaianaa` |
| `accent` | `å`, `ä`, `ö` behåller sina punkter och matchas som helt ord | `bög`, `rövhål`, `kåt`, `k@?u?k`-varianten `r.ö.v.h.å.l` |

Korta ord (`kuk`, `hora`, `rape` …) matchas från **början av ett ord**, så att
`horan` och `kuken` fastnar men `grape` inte blir `rape`. Några ord (`stånd`,
`transa`, `mongo`) räknas bara som **eget ord**, så att `förstånd`,
`transaktion` och `mongodb` går fria. En liten vitlista (`kruka`, `klunk`,
`dricka`, `nacken`, `bogen`, `höra`, `negera`) ser till att vanliga svenska
ord inte fastnar. Ordlistan har också byggts ut med böjningar och synonymer på
både svenska och engelska.

Filtret är en heuristik, inte en garanti. Det som ändå slinker igenom – till
exempel en brusbokstav mellan **varje** bokstav i en fras (`taaa aaava adaiag`)
– fångas av **Rapportera personen**, som är den riktiga backstoppen.

Den delas av klienten och servern:

* **Klienten** kontrollerar texten innan den skickas och visar en röd rad i
  chatten: *"Meddelandet skickades inte. Sexuellt innehåll är inte tillåtet här."*
  Ingenting skickas och ingen bubbla skapas.
* **Servern** (`server/hall.mjs`) kontrollerar igen och är den som bestämmer.
  Ett meddelande som bryter mot reglerna skickas **aldrig vidare** – partnern
  får bara `chat-blocked` och ser en rad om att ett meddelande stoppades.
* Tre överträdelser i rad ger **60 sekunders paus**: samtalet avslutas, och
  `find` nekas med `cooldown` tills pausen gått ut. Ingen kan fastna i kön.

Kategorier: sexuellt innehåll (vikt 2), begäran om nakenhet (2), hat (3) och
hot (3). Vikt ≥ 2 betyder stopp.

### Bilden

Nakenhet går inte att skicka till en server utan att skicka bilder, så
kontrollen sker **lokalt i webbläsaren** (`src/visual-guard.js`):

* var 700:e ms kopieras den inkommande videon till en 64×48-canvas,
* hudfärgade pixlar i mitten av bilden räknas (YCbCr-filter),
* små mörka områden inuti huden (ögon, mun) räknas som ansikte och släpper
  igenom – annars skulle alla närbilder på ansikten döljas,
* fyra dåliga rutor i rad (knappt 3 sekunder) krävs innan bilden döljs, så
  att en kort rörelse eller en hand i bild inte räcker.

Då blurras videon och en ruta visas: *"Bilden är dold"* med knapparna
**Nästa person**, **Rapportera personen** och **Visa bilden ändå**. Inga
bildrutor lämnar någonsin telefonen, och samtalet fortsätter fungera – det är
bara bilden som döljs. Din egen kamera kontrolleras också, men bara med en
vänlig påminnelse.

**Ärligt om träffsäkerheten:** hudfärg + storlek är en heuristik, inte en
klassificerare. Den kan missa nakenhet (till exempel i mörka rum eller vid
konstigt ljus) och den kan ibland dölja en axel eller en hudfärgad tröja.
Därför blurras bilden i stället för att någon anklagas, därför finns
**Rapportera** kvar, och därför skrivs det ut i reglerna. Vill du ha en
riktig bildklassificering måste bildrutor skickas till en extern
modererings-API – det kostar pengar och bryter mot löftet att bilden stannar
hos användaren.

### Testerna

```bash
npm test    # hall → ws → session → moderation → visual-guard → funktion → boot
```

`tests/moderation.mjs` testar obfuskering (`k@?u?k`, `k.a.u.k`, `k a u k`,
`k@?u?k?e?n`, `n?i?g?g?e?r`, `kuuuk`, `kauak`, `naxken`, `@+n+u+5`, `bög`,
`kxåt`, `r.ö.v.h.å.l`) och att **varje ord i listan** fastnar i klartext. Lika
viktigt: att vanliga meningar som "vi ses om sex minuter", "jag dricker
kaffe", "kruka med blommor", "bogen och nacken", "förstånd", "jag hör
dig", "I am eating a cucumber" och "the count is wrong" **inte** fastnar. `tests/visual-guard.mjs` ritar syntetiska rutor:
en bar överkropp ska flaggas, ett ansikte i närbild ska släppas igenom.

## Publicera på Vercel

Sajten ligger färdig för Vercel: statiska filer i roten plus **en enda
funktion** som kör samma WebSocket-gateway som den lokala servern.

* `vercel.json` – statisk output från roten (`installCommand: echo skip`,
  `buildCommand: echo static`) och en rewrite `/ws → /api/ws`.
* `api/ws.js` – exporterar en `http.Server` med gatewayen påkopplad. Vercel
  tar emot WebSocket-uppgraderingar på Node-funktioner (GA sedan 20 oktober
  2026) och skickar `upgrade`-händelsen till servern, precis som `ws` gör.
* `server/gateway.mjs` – delas av `server.mjs` och funktionen, så lokalt och
  publikt beteende är identiskt.

Två saker att känna till med Vercel:

1. En anslutning stängs när funktionen når sin maxtid (300 s på Hobby).
   Klienten återansluter automatiskt, men ett pågående samtal bryts. Vill du
   ha längre samtal behöver signaleringen flytta till en egen server.
2. `Hall` håller kön i minnet och en anslutning är knuten till en instans. Vid
   lite trafik landar alla på samma instans; skalar det behöver kön och
   närvaron flytta till t.ex. Redis eller Vercel KV.

```bash
npx vercel --prod     # eller koppla repot i Vercel-dashboarden
```

## Filer

```
index.html            markup för alla vyer
css/style.css         hela designen (mobil först, 560 px kolumn på dator)
src/main.js           all UI-logik: knappar, sheets, chatt, tangentbord
src/session.js        samtalsläget: idle → requesting → searching → connected
src/peer.js           RTCPeerConnection-wrapper med ICE-buffert
src/signaling.js      WebSocket-klient med återuppkoppling
src/media.js          kamera/mikrofon, svenska felmeddelanden, testläge
src/countries.js      länder, kön och filter
src/store.js          sparade val i localStorage
src/moderation.js     chattfiltret (delas av klient och server)
src/visual-guard.js   nakenhetskontroll på enheten + blurr + skydd
src/ui.js             DOM-hjälpare, bottenark, toast
server.mjs            statisk server + /ws (lokal drift)
api/ws.js             samma gateway som Vercel-funktion
server/gateway.mjs    kopplar ihop http-servern med kön och protokollet
server/ws.mjs         WebSocket-protokollet för hand (inga beroenden)
server/hall.mjs       matchning
vercel.json           statisk output + rewrite för /ws
tests/                hall, ws, session, moderation, visual-guard, funktion, boot
```

## Bra att veta

* Kameran kräver **https** (eller localhost). Förhandsvisningen i Arena kör
  över https, så det fungerar där.
* Matchningen är ärlig: räknaren visar hur många som faktiskt är inne just nu.
  Är ni två som testar står det 2.
* Servern har ingen TURN-relä. Inom samma nätverk och i de flesta hemnät
  räcker STUN, men bakom strikta företagsbrandväggar kan samtalet inte kopplas
  upp. Vill du kunna nå alla behöver du lägga till en TURN-server i
  `DEFAULT_ICE` i `src/peer.js`.
* Ingen databas och inga konton: inget sparas på servern, chatten finns bara
  i minnet under samtalet. En paus (60 s) räknas per anslutning – laddar du om
  sidan börjar du på noll igen.
* Modereringen är ordlistebaserad. Den tar symboler, siffror, mellanslag,
  upprepade bokstäver och enstaka insmugna tecken, men den kan fortfarande
  kringgås av någon som verkligen vill (till exempel genom att byta ut
  bokstäver mot helt andra bokstäver). **Rapportera** är det som faktiskt tar
  bort en person ur samtalet.
