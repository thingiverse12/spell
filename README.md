# NäraTV

Slumpmässig videochatt i webbläsaren. Du trycker på TV-ikonen, ger kameran
åtkomst och matchas med en främling. Inget konto, inget att installera.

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
src/ui.js             DOM-hjälpare, bottenark, toast
server.mjs            statisk server + /ws
server/ws.mjs         WebSocket-protokollet för hand (inga beroenden)
server/hall.mjs       matchning
tests/                hall, ws (riktig server), session, boot (jsdom)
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
  i minnet under samtalet.
