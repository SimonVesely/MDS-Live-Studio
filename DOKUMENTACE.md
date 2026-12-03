# MDS Live Studio – dokumentace kódu

Tahle dokumentace vysvětluje, **jak a proč** funguje každý důležitý soubor projektu. Je psaná pro někoho, kdo kód vidí poprvé a nemusí znát JavaScript, Node.js ani streamovací protokoly. Jak projekt spustit, popisuje [README.md](README.md). Tady jde o to, co se děje uvnitř.

## Obsah

1. [Celkový obraz](#1-celkový-obraz)
2. [Pojmy, bez kterých to nejde](#2-pojmy-bez-kterých-to-nejde)
3. [Rychlokurz JavaScriptu pro čtení tohoto kódu](#3-rychlokurz-javascriptu-pro-čtení-tohoto-kódu)
4. [Backend: `nodejs-backend/server.js`](#4-backend-nodejs-backendserverjs)
5. [Režie: `nginx/site/director.html`](#5-režie-nginxsitedirectorhtml)
6. [Divácká stránka: `nginx/site/index.html`](#6-divácká-stránka-nginxsiteindexhtml)
7. [nginx: `nginx/conf/nginx.conf`](#7-nginx-nginxconfnginxconf)
8. [Vzhled: `nginx/site/style.css`](#8-vzhled-nginxsitestylecss)
9. [Testovací řečníci: `zdroje/recnici.py` a `recnici.bat`](#9-testovací-řečníci-zdrojerecnicipy-a-recnicibat)
10. [Co se děje během jednoho vysílání (časová osa)](#10-co-se-děje-během-jednoho-vysílání-časová-osa)
11. [Když něco nefunguje](#11-když-něco-nefunguje)

---

## 1. Celkový obraz

Projekt je **televizní studio v počítači**. Řečníci jsou na různých místech a posílají obraz. V centru se z nich střihá jeden program a ten se šíří divákům do prohlížeče.

```
 ŘEČNÍCI                    CENTRÁLNÍ POČÍTAČ                                    DIVÁCI
 (OBS / FFmpeg / mobil)
                      ┌──────────────┐   RTMP    ┌───────────────────────┐
 src1 ──SRT :9001───▶ │              │ ────────▶ │ nginx                 │
 src2 ──SRT :9002───▶ │  OBS Studio  │           │  app "program"        │──callback──┐
 src3 ──SRT :9003───▶ │  (střižna)   │           │  app "hls"  ◀── 3×RTMP┼──┐         │
                      └──────▲───────┘           │  HTTPS :443           │  │         ▼
                             │ WebSocket :4455   └───────┬───────────────┘  │  ┌─────────────┐
                             │                           │ /api/            └──│  FFmpeg     │
                      ┌──────┴───────┐   HTTP :3000      │                     │ (transkodér)│
                      │  server.js   │◀──────────────────┘                     └──────▲──────┘
                      │  (backend)   │──────────── spouští ───────────────────────────┘
                      └──────────────┘
                                                 HTTPS (HLS)          ┌──────────────────┐
                              nginx ─────────────────────────────────▶│ index.html       │
                                                                      │ (divák, Video.js)│
                              nginx ◀──── HTTPS /api/ ────────────────│ director.html    │
                                                                      │ (režisér)        │
                                                                      └──────────────────┘
```

Celý projekt má **čtyři programy, které spolu mluví**:

| Program | Co je | Úloha |
|---|---|---|
| **OBS Studio** | běžná aplikace pro vysílání | Přijímá obraz od řečníků, skládá z něj scény a vysílá jeden program. |
| **server.js** | náš program v Node.js | „Mozek“: ovládá OBS na dálku, hlídá výpadky, spouští převod do kvalit, odpovídá režii. |
| **nginx** | webový a streamovací server | „Rozbočovač“: přijímá stream z OBS, vyrábí z něj HLS pro diváky, servíruje web a přeposílá dotazy režie na backend. |
| **FFmpeg** | nástroj na převod videa | Převede jeden stream na tři kvality (1080p, 720p, 480p). Spouští ho backend. |

A dvě **webové stránky**, které běží v prohlížeči:

| Stránka | Kdo ji používá | Co dělá |
|---|---|---|
| `director.html` | režisér | Ukazuje scény a náhledy, přepíná program, přidává řečníky, mění lištu. |
| `index.html` | diváci | Přehrává stream, nechá vybrat kvalitu. |

**Důležitá myšlenka:** prohlížeč režiséra **nikdy nemluví přímo s OBS**. Vždy se ptá backendu (`server.js`) a backend teprve ovládá OBS. Má to tři důvody:

1. Heslo k OBS zůstane jen na serveru, prohlížeč ho nezná.
2. Hlídání výpadků (failover) běží v backendu, takže funguje, i když režii nikdo nemá otevřenou.
3. Všichni režiséři vidí stejný stav, protože ho drží jedno místo.

---

## 2. Pojmy, bez kterých to nejde

### Protokoly pro video

- **SRT** (Secure Reliable Transport): protokol pro posílání živého videa přes internet. Umí šifrování (AES), a proto ho používáme od řečníků. Má dvě role: **listener** čeká na spojení (to je OBS u nás) a **caller** se připojuje (to je řečník). Připojení je adresa jako `srt://192.168.1.50:9001?passphrase=abc...&pbkeylen=32`:
  - `passphrase` je heslo (klíč), ze kterého se odvodí šifrování,
  - `pbkeylen=32` znamená 32bajtový klíč, tedy AES-256.
- **RTMP** (Real-Time Messaging Protocol): starší, ale velmi rozšířený protokol, kterým OBS posílá hotový program do nginx. U nás běží jen uvnitř jednoho počítače (`127.0.0.1`).
- **HLS** (HTTP Live Streaming): způsob, jak doručit živé video do prohlížeče. Video se rozseká na krátké soubory (segmenty `.ts`, u nás po 2 sekundách) a k nim existuje textový seznam, **playlist** `.m3u8`. Prohlížeč si playlist pořád dokola stahuje a přehrává nové segmenty.
- **Master playlist** (`live.m3u8`): seznam playlistů jednotlivých kvalit. Přehrávač si podle rychlosti internetu vybere, kterou kvalitu stahovat. Tomu se říká **adaptivní streamování (ABR)**.
- **Klíčový snímek (keyframe)**: snímek, který jde dekódovat sám o sobě (ostatní snímky obsahují jen změny oproti předchozím). Segment HLS musí začínat klíčovým snímkem. Proto je klíčový snímek každé 2 s (`-g 60` při 30 fps) a segment má taky 2 s.

### Webové pojmy

- **HTTP / HTTPS**: protokol, kterým prohlížeč žádá o stránky a data. HTTPS je šifrovaná verze. Žádost má **metodu** (`GET` = dej mi, `POST` = udělej něco) a **cestu** (`/api/state`).
- **API**: sada adres, na které může jiný program posílat požadavky. Náš backend má API pod `/api/...`. Například `GET /api/state` vrátí stav, `POST /api/program` přepne scénu.
- **JSON**: textový formát dat, např. `{"program": "src1", "obs": true}`. Prohlížeč a backend si v něm posílají data.
- **WebSocket**: trvalé obousměrné spojení. OBS má v sobě WebSocket server (`obs-websocket`, port 4455), přes který ho jde ovládat programem: „přepni scénu“, „vytvoř zdroj“, „pošli screenshot“.
- **Reverzní proxy**: server, který přijme požadavek a přepošle ho jinam. nginx přeposílá `/api/...` na backend na portu 3000. Backend tak nemusí být vidět zvenku.
- **localhost / 127.0.0.1**: adresa „tento počítač“. Co poslouchá jen na 127.0.0.1, není dostupné ze sítě.
- **Port**: číslo, podle kterého počítač pozná, kterému programu patří příchozí spojení (443 = HTTPS, 3000 = náš backend…).

### Pojmy z OBS

- **Scéna**: jedna „obrazovka“, kterou můžeš vysílat. U nás `src1`, `src2`… pro řečníky, `INFO` pro grafiku a `Lista` pro textovou lištu.
- **Zdroj (source / input)**: něco, co je ve scéně: obraz, text, kamera… Řečníka v OBS představuje zdroj typu **Media Source** (interně `ffmpeg_source`) nastavený jako SRT listener.
- **Program**: scéna, která se právě vysílá.
- **Vnořená scéna**: scénu jde vložit do jiné scény jako zdroj. Scéna `Lista` je vložená do všech ostatních, takže změna jejího textu se projeví všude najednou.

---

## 3. Rychlokurz JavaScriptu pro čtení tohoto kódu

Backend (`server.js`) i obě stránky jsou napsané v JavaScriptu. Backend běží v **Node.js** (JavaScript mimo prohlížeč), stránky v prohlížeči. Jazyk je stejný. Tady jsou všechny konstrukce, které v kódu potkáš.

### Proměnné

```js
const PORT = 3000;      // const = hodnota se už nezmění
let downSince = null;   // let = hodnota se může měnit
```

`null` znamená „žádná hodnota“. `undefined` je „nenastaveno“ (třeba když se ptáš na neexistující vlastnost objektu).

### Objekty a pole

```js
const zdroj = { id: 'src1', port: 9001 };   // objekt = sada pojmenovaných hodnot
zdroj.id                                    // 'src1'
const scény = ['INFO', 'src1', 'src2'];     // pole = seznam
scény.length                                // 3
```

### Funkce a šipkové funkce

```js
function soucet(a, b) { return a + b; }   // klasická funkce
const soucet = (a, b) => a + b;           // šipková funkce, totéž kratším zápisem
const $ = (id) => document.getElementById(id);   // z kódu režie: $('program') najde prvek s id="program"
```

U šipkové funkce bez složených závorek se výsledek výrazu vrací automaticky.

### Šablonové řetězce

```js
const port = 9001;
`srt://0.0.0.0:${port}`   // → "srt://0.0.0.0:9001"
```

Řetězec ve zpětných apostrofech (`` ` ``) může obsahovat `${výraz}`. Na jeho místo se dosadí hodnota. Tak se v kódu skládají URL i celé kusy HTML.

### Podmínka v jednom výrazu (ternární operátor)

```js
on ? 'Vysílá' : 'Vysílat'   // když je on pravdivé → 'Vysílá', jinak 'Vysílat'
```

### Moderní zkratky, které kód hojně používá

| Zápis | Význam | Příklad z kódu |
|---|---|---|
| `a?.b` | „vezmi `b`, ale jen když `a` existuje“, jinak `undefined` místo chyby | `ffmpeg?.kill()` – zabij FFmpeg, jen když běží |
| `a ?? b` | „`a`, a když je `null`/`undefined`, tak `b`“ | `live.get(id) ?? false` |
| `a ??= b` | „když je `a` prázdné, nastav ho na `b`“ | `downSince ??= Date.now()` – zapamatuj si čas začátku výpadku jen poprvé |
| `const { a, b } = obj` | **destrukturalizace**: vytáhni z objektu vlastnosti do proměnných | `const { scenes } = await obs.call('GetSceneList')` |
| `{ ...obj, x: 1 }` | **spread**: zkopíruj obsah objektu/pole a něco přidej | `{ ...SRT_SETTINGS, input: url }` |
| `pole.map(f)` | nové pole, kde je každý prvek prohnaný funkcí `f` | `scenes.map((s) => s.sceneName)` |
| `pole.filter(f)` | nové pole jen s prvky, pro které `f` vrátí pravdu | `.filter(isSource)` |
| `pole.find(f)` | první prvek, pro který `f` vrátí pravdu | `sceneItems.find((i) => i.inputKind === 'ffmpeg_source')` |
| `pole.some(f)` | je v poli aspoň jeden prvek, pro který `f` platí? | `sceneItems.some((i) => i.sourceName === TICKER)` |

### Regulární výrazy

`/^src\d+$/` je vzor pro text: `^` začátek, `src` doslova, `\d+` jedna nebo víc číslic, `$` konec. `.test('src12')` vrátí `true`, `.test('INFO')` vrátí `false`. Metoda `.match()` vrací nalezené kousky:

```js
'srt://0.0.0.0:9001?passphrase=abc'.match(/:(\d+)\?/)   // [':9001?', '9001'] → [1] je číslo v závorce
```

### Asynchronní kód: `async`, `await`, Promise

Tohle je **nejdůležitější věc** pro pochopení backendu. Spousta operací trvá: dotaz na OBS, stažení dat ze serveru. JavaScript na ně nečeká „zamrzlý“. Operace vrátí **Promise** (slib), že výsledek přijde později.

```js
async function sourceScenes() {                          // async = funkce uvnitř používá await a sama vrací Promise
  const { scenes } = await obs.call('GetSceneList');      // await = počkej na výsledek, mezitím může běžet jiný kód
  return scenes.map((s) => s.sceneName);
}
```

- `await` jde použít jen uvnitř funkce označené `async`.
- `Promise.all([p1, p2, p3])` počká na **všechny** sliby najednou (paralelně) a vrátí pole výsledků.
- `.catch(() => ...)` říká, co dělat, když slib skončí chybou. Např. `.catch(() => ({}))` znamená „když to selže, vrať prázdný objekt“.
- `try { ... } catch { ... } finally { ... }`: zkus kód, při chybě proveď `catch`, a ať to dopadne jakkoli, proveď `finally`.

### Časovače

```js
setInterval(funkce, 1000);   // spouštěj funkci každých 1000 ms (každou sekundu), pořád dokola
setTimeout(funkce, 500);     // spusť funkci jednou, za 500 ms
Date.now();                  // aktuální čas v milisekundách od roku 1970, hodí se na měření, jak dlouho něco trvá
```

### Map

```js
const live = new Map();     // slovník klíč → hodnota
live.set('src1', true);
live.get('src1');           // true
live.has('src2');           // false
```

### Moduly (`import`)

```js
import express from 'express';             // knihovna nainstalovaná přes npm (složka node_modules)
import { spawn } from 'node:child_process'; // vestavěná část Node.js
```

Knihovny, které backend potřebuje, jsou v `nodejs-backend/package.json`. Nainstaluje je `npm install`.

---

## 4. Backend: `nodejs-backend/server.js`

**Co to je:** program v Node.js, který běží pořád na pozadí (`node server.js`) a poslouchá na `127.0.0.1:3000`. Má čtyři úkoly:

1. **Drží spojení s OBS** a ovládá ho (vytváří scény, přepíná program, mění lištu, bere náhledy).
2. **Hlídá řečníky** a při výpadku vysílaného řečníka přepne na scénu `INFO` (failover).
3. **Odpovídá režii**: API pod `/api/...`.
4. **Spouští FFmpeg**, když OBS začne vysílat (na pokyn od nginx).

Soubor je čtený shora dolů. Části se definují postupně a na konci se spustí webový server. Projdeme ho ve stejném pořadí.

### 4.1 Importy a nastavení

```js
import express from 'express';               // knihovna pro webový server (API)
import OBSWebSocket from 'obs-websocket-js'; // knihovna pro ovládání OBS přes WebSocket
import { spawn } from 'node:child_process';  // spouštění jiných programů (FFmpeg)
import { randomBytes } from 'node:crypto';   // kryptograficky náhodná data (klíče řečníků)
import { rmSync } from 'node:fs';            // mazání souborů (playlist po konci vysílání)

const OBS_PASSWORD = 'heslo1234';   // heslo WebSocket serveru v OBS
const PUBLIC_IP = '192.168.1.50';   // adresa tohoto PC, kterou dostanou řečníci v pokynech
const INFO = 'INFO';                // název scény s grafikou
const TICKER = 'Lista';             // název scény s lištou
const FIRST_PORT = 9000;            // řečník srcN poslouchá na portu 9000 + N
const FAILOVER_MS = 15000;          // po kolika ms bez signálu se přepne na INFO
```

Všechno, co se dá měnit, je nahoře na jednom místě. `PUBLIC_IP` je potřeba přepsat na skutečnou IP počítače, jinak řečníci dostanou špatnou adresu.

```js
const SRT_SETTINGS = {
  is_local_file: false, input_format: 'mpegts', reconnect_delay_sec: 1,
  close_when_inactive: false, restart_on_activate: false,
};
```

Tohle je **nastavení Media Source v OBS** pro každého řečníka:

- `is_local_file: false`: nečte se soubor, ale síťová adresa.
- `input_format: 'mpegts'`: SRT nese video ve formátu MPEG-TS.
- `reconnect_delay_sec: 1`: když se řečník odpojí, OBS za 1 s znovu otevře listener a čeká na něj.
- `close_when_inactive: false`: listener běží, i když scéna zrovna není vidět. Jinak by nefungovaly náhledy a hlídání signálu.
- `restart_on_activate: false`: **velmi důležité**. Ve výchozím stavu OBS zdroj restartuje pokaždé, když se jeho scéna stane aktivní, tedy při každém kliknutí na „Vysílat“. Restart zavře SRT spojení a řečníkovi spadne vysílání. Tohle nastavení to vypíná.

```js
const obs = new OBSWebSocket();   // objekt, přes který mluvíme s OBS: obs.call('NázevPříkazu', {data})
let downSince = null;             // od kdy je vysílaný řečník bez signálu (null = signál je)
let ffmpeg = null;                // běžící proces FFmpeg (null = neběží)
```

### 4.2 Jak se mluví s OBS

Každý příkaz pro OBS vypadá takhle:

```js
const odpověď = await obs.call('NázevPožadavku', { parametry });
```

Knihovna `obs-websocket-js` pošle zprávu přes WebSocket a počká na odpověď. Názvy požadavků (`GetSceneList`, `CreateScene`, `SetCurrentProgramScene`…) jsou definované protokolem obs-websocket verze 5. Když OBS požadavek odmítne (třeba scéna neexistuje), `await` vyhodí chybu.

### 4.3 Pomocné funkce nad OBS

```js
const isSource = (name) => /^src\d+$/.test(name);
```

Je to scéna řečníka? Platí pro `src1`, `src2`, `src15`…, ne pro `INFO` nebo `Lista`. **Celý systém pozná řečníky jen podle jména scény.** Nikde jinde se seznam řečníků neukládá.

```js
async function sourceScenes() {
  const { scenes } = await obs.call('GetSceneList');
  return scenes.map((s) => s.sceneName).filter(isSource)
    .sort((a, b) => a.slice(3) - b.slice(3));
}
```

Vrátí seřazený seznam scén řečníků, např. `['src1', 'src2', 'src3']`:

1. `GetSceneList` vrátí všechny scény v OBS.
2. `.map(...)` z každé vezme jen název.
3. `.filter(isSource)` nechá jen `srcN`.
4. `.sort(...)` seřadí podle čísla: `a.slice(3)` z `'src12'` udělá `'12'` a odečtení řetězců převede na čísla, takže `src2` je před `src12`.

```js
async function srtInput(scene) {
  const { sceneItems } = await obs.call('GetSceneItemList', { sceneName: scene });
  return sceneItems.find((i) => i.inputKind === 'ffmpeg_source')?.sourceName;
}
```

Najde ve scéně řečníka jeho Media Source a vrátí jeho jméno. Hledá **podle typu** (`ffmpeg_source`), ne podle jména. Díky tomu funguje i scéna, kterou někdo vytvořil v OBS ručně a zdroj pojmenoval po svém. `?.sourceName` zajistí, že když ve scéně žádný Media Source není, vrátí se `undefined` místo chyby.

```js
async function tickerInput() { ... find((i) => i.inputKind?.startsWith('text_')) ... }
```

Totéž pro lištu: najde ve scéně `Lista` textový zdroj. Typ začíná `text_`, protože na macOS je to `text_ft2_source` (FreeType 2) a na Windows `text_gdiplus…`.

```js
async function ensureTicker(scene) {
  const { sceneItems } = await obs.call('GetSceneItemList', { sceneName: scene });
  if (!sceneItems.some((i) => i.sourceName === TICKER)) {
    await obs.call('CreateSceneItem', { sceneName: scene, sourceName: TICKER });
  }
}
```

Pokud ve scéně ještě není vnořená scéna `Lista`, vloží ji. Nová položka se v OBS přidá **navrch**, takže lišta je vždy přes obraz řečníka.

### 4.4 Jak backend pozná, že řečník vysílá (`checkLive`)

Tohle je nejzáludnější část celého projektu.

**Problém:** OBS u každého zdroje hlásí stav (`mediaState`). Člověk by čekal, že po odpojení řečníka přestane hlásit `OBS_MEDIA_STATE_PLAYING`. **Neudělá to.** SRT listener po odpojení hned začne čekat na nové spojení a stav zůstává `PLAYING`. Ověřili jsme to na skutečném OBS 30.

**Řešení:** OBS hlásí i `mediaCursor`, čas přehrávání v milisekundách. Když řečník vysílá, čas roste (1000, 2000, 3000…). Po odpojení spadne na 0 a stojí. Řečník má tedy signál, jen když **se mu čas posouvá**.

```js
const LIVE_WINDOW_MS = 3000;
const live = new Map();        // scéna → má signál? (true/false)
const lastCursor = new Map();  // vstup → čas přehrávání při minulé kontrole
const lastMove = new Map();    // vstup → kdy jsme naposledy viděli, že se čas posunul

async function checkLive(input) {
  const s = await obs.call('GetMediaInputStatus', { inputName: input }).catch(() => ({}));
  const playing = s.mediaState === 'OBS_MEDIA_STATE_PLAYING' && s.mediaCursor > 0;
  if (playing && s.mediaCursor !== lastCursor.get(input)) lastMove.set(input, Date.now());
  lastCursor.set(input, s.mediaCursor);
  return playing && Date.now() - (lastMove.get(input) ?? 0) < LIVE_WINDOW_MS;
}
```

Řádek po řádku:

1. Zeptá se OBS na stav zdroje. Když dotaz selže, `.catch(() => ({}))` vrátí prázdný objekt a zdroj se bere jako bez signálu.
2. `playing` platí, jen když je stav PLAYING **a zároveň** je čas větší než 0. Tím se okamžitě pozná řádné odpojení (čas spadne na 0).
3. Když se čas od minulé kontroly změnil, zapamatuje si „teď se pohnul“.
4. Uloží si aktuální čas pro příští porovnání.
5. Signál je, když zdroj přehrává a čas se pohnul **během posledních 3 sekund**.

**Proč 3 sekundy a ne „od minulé kontroly“?** Když je počítač vytížený, OBS občas mezi dvěma měřeními (1 s) čas neposune. Bez tolerance by řečník v režii „blikal“ mezi signálem a výpadkem. Tři sekundy jsou proti 15s failoveru zanedbatelné.

Příklad průběhu (kontrola každou sekundu):

| Čas | mediaCursor | Pohnul se? | Výsledek |
|---|---|---|---|
| 0 s | 41 000 | ano | signál |
| 1 s | 42 000 | ano | signál |
| 2 s | 42 000 | ne (zakolísání) | pořád signál (pohnul se před 1 s) |
| 3 s | 43 500 | ano | signál |
| 4 s | 0 | řečník se odpojil | **bez signálu** (cursor = 0) |

### 4.5 Čtení řečníka z OBS (`getSource`)

```js
async function getSource(id) {
  const input = await srtInput(id);
  const url = input ? (await obs.call('GetInputSettings', { inputName: input })).inputSettings.input ?? '' : '';
  const port = Number(url.match(/:(\d+)\?/)?.[1]) || null;
  const key = url.match(/passphrase=([^&]+)/)?.[1] ?? null;
  return {
    id, port, key,
    live: live.get(id) ?? false,
    url: port && key ? `srt://${PUBLIC_IP}:${port}?passphrase=${key}&pbkeylen=32` : null,
  };
}
```

Backend si **nikde neukládá** porty ani klíče řečníků. Když je potřebuje, přečte si z OBS nastavení Media Source, tedy adresu `srt://0.0.0.0:9001?mode=listener&passphrase=1c15f0…&pbkeylen=32`, a regulárními výrazy z ní vytáhne:

- `/:(\d+)\?/`: číslo mezi `:` a `?`, tedy port,
- `/passphrase=([^&]+)/`: všechno za `passphrase=` až do dalšího `&`, tedy klíč.

Z toho poskládá adresu **pro řečníka**: místo `0.0.0.0` (OBS poslouchá na všech síťových kartách) dá `PUBLIC_IP` a vynechá `mode=listener`, protože řečník je caller.

**Proč to takhle?** Jediný zdroj pravdy je OBS. Restart backendu nic nerozbije a scénu řečníka jde vytvořit i ručně v OBS. Backend ji najde stejně.

### 4.6 Příprava OBS po připojení (`prepareObs`)

```js
async function prepareObs() {
  for (const scene of [INFO, ...(await sourceScenes())]) {
    await ensureTicker(scene).catch((e) => console.warn(`Lišta do ${scene}: ${e.message}`));
  }
  for (const id of await sourceScenes()) {
    const input = await srtInput(id);
    if (input) await obs.call('SetInputSettings', { inputName: input, inputSettings: { restart_on_activate: false, close_when_inactive: false } });
  }
}
```

Spustí se po každém připojení k OBS a „dorovná“ ho do stavu, který systém potřebuje:

1. Do `INFO` a do všech scén řečníků vloží lištu (zadání chce lištu ve všech scénách). `[INFO, ...pole]` vytvoří nové pole s `INFO` na začátku.
2. U všech řečníků vypne restart při aktivaci. Opraví tak i ručně vytvořené scény, kde je restart ve výchozím stavu zapnutý.

### 4.7 Připojení a znovupřipojení k OBS

```js
let connecting = false;
setInterval(async () => {
  if (obs.identified || connecting) return;
  connecting = true;
  try {
    await obs.connect('ws://127.0.0.1:4455', OBS_PASSWORD);
    console.log('OBS připojeno');
    await prepareObs();
  } catch {} finally { connecting = false; }
}, 3000);
```

Každé 3 sekundy se zkontroluje, jestli je backend připojený (`obs.identified`). Když ne, zkusí se připojit:

- `connecting` brání tomu, aby se spustily dva pokusy najednou (pokud by jeden trval přes 3 s).
- `catch {}` chybu potichu spolkne (OBS třeba ještě neběží) a za 3 s se to zkusí znovu.
- Díky tomu je jedno, jestli spustíš dřív OBS, nebo backend. Když OBS spadne a znovu se zapne, backend se sám připojí.

`obs.connect` udělá přihlášení: OBS pošle náhodnou výzvu, knihovna z ní a z hesla spočítá hash a pošle ho zpátky. Heslo samotné po síti nikdy nejde.

### 4.8 Failover: hlídání výpadků

```js
setInterval(async () => {
  try {
    if (!obs.identified) return;
    for (const id of await sourceScenes()) {                    // ① změř všechny řečníky
      const input = await srtInput(id);
      const now = input ? await checkLive(input) : false;
      if (live.has(id) && live.get(id) !== now) console.log(`${id}: ${now ? 'signál je' : 'bez signálu'}`);
      live.set(id, now);
    }
    const { currentProgramSceneName: program } = await obs.call('GetCurrentProgramScene');  // ② co se vysílá?
    if (!isSource(program) || live.get(program)) return (downSince = null);                 // ③ vše v pořádku
    downSince ??= Date.now();                                                               // ④ začátek výpadku
    if (Date.now() - downSince > FAILOVER_MS) {                                             // ⑤ 15 s uplynulo
      await obs.call('SetCurrentProgramScene', { sceneName: INFO });
      console.log(`FAILOVER: ${program} je ${FAILOVER_MS / 1000} s bez signálu → ${INFO}`);
      downSince = null;
    }
  } catch {}
}, 1000);
```

Běží **každou sekundu, pořád, v backendu**. Proto failover funguje, i když nikdo nemá otevřenou režii.

1. Pro každého řečníka zjistí, jestli má signál, a uloží to do `live`. Při změně to vypíše do terminálu. `live.has(id)` zabrání výpisu při úplně prvním měření.
2. Zjistí, která scéna je v programu.
3. Když se nevysílá řečník (třeba `INFO`), nebo vysílaný řečník signál má, je vše v pořádku a vynuluje se `downSince`. Zápis `return (downSince = null)` nastaví proměnnou a zároveň ukončí funkci.
4. Jinak je výpadek. `??=` zapíše čas začátku jen poprvé, při dalších kontrolách už hodnotu nemění.
5. Když výpadek trvá přes 15 s, přepne program na `INFO`.

Pokud se řečník do 15 s vrátí, krok 3 vynuluje `downSince` a nic se nepřepne. Režie zobrazuje odpočet, protože API vrací `failoverIn`, viz dál.

### 4.9 Webový server a API (Express)

```js
const app = express();
app.use(express.json());                          // těla požadavků ve formátu JSON (od režie) převeď na objekt req.body
app.use(express.urlencoded({ extended: false })); // těla ve formátu formuláře (od nginx-rtmp) taky
```

**Express** je knihovna pro webový server. Každá „cesta“ se zaregistruje funkcí:

```js
app.get('/api/state', (req, res) => { ... });   // na GET /api/state zavolej tuhle funkci
```

`req` (request) je příchozí požadavek, `res` (response) je odpověď. Odpovídá se pomocí `res.json(objekt)` (pošli JSON), `res.sendStatus(204)` (jen stavový kód: 204 = hotovo, bez obsahu) nebo `res.status(400).json({...})` (chyba).

```js
const h = (fn) => (req, res) => fn(req, res).catch((e) => res.status(500).json({ error: e.message }));
```

**Obal pro async funkce.** Express 4 neumí zachytit chybu z `async` funkce. Kdyby třeba OBS odmítl přepnout na neexistující scénu, chyba by shodila celý backend. `h(...)` vezme naši funkci a připojí k ní `.catch`, který chybu pošle prohlížeči jako odpověď `500 {"error": "..."}`. Režie ji pak může ukázat. Proto jsou všechny `/api/` cesty zabalené v `h(...)`.

#### Přehled API

| Metoda a cesta | Co přijme | Co udělá | Co vrátí |
|---|---|---|---|
| `GET /api/state` | nic | přečte celý stav | JSON se stavem (níže) |
| `POST /api/add` | nic | založí nového řečníka | údaje nového řečníka |
| `POST /api/remove` | `{ id: 'src2' }` | smaže řečníka | 204 |
| `POST /api/program` | `{ scene: 'src1' }` | přepne program | 204 |
| `POST /api/ticker` | `{ text: '...' }` | změní text lišty | 204 |
| `GET /api/shot/:scene?w=320` | jméno scény v adrese | screenshot scény z OBS | obrázek JPEG |
| `POST /rtmp/start` | formulář od nginx | spustí FFmpeg | 200 |
| `POST /rtmp/stop` | formulář od nginx | zastaví FFmpeg | 200 |

#### `GET /api/state`: celý stav pro režii

```js
app.get('/api/state', h(async (req, res) => {
  if (!obs.identified) return res.json({ obs: false });
  const { currentProgramSceneName: program } = await obs.call('GetCurrentProgramScene');
  const sources = await Promise.all((await sourceScenes()).map(getSource));
  const ticker = await tickerInput().then((i) => i && obs.call('GetInputSettings', { inputName: i }))
    .then((r) => r?.inputSettings.text ?? '').catch(() => '');
  const failoverIn = downSince && Math.ceil((FAILOVER_MS - (Date.now() - downSince)) / 1000);
  res.json({ obs: true, program, info: INFO, sources, ticker, failoverIn, onAir });
}));
```

Režie se na tohle ptá **každou sekundu**. Odpověď vypadá třeba takhle:

```json
{
  "obs": true,
  "program": "src1",
  "info": "INFO",
  "sources": [
    { "id": "src1", "port": 9001, "key": "1c15f0…", "live": true,
      "url": "srt://192.168.1.50:9001?passphrase=1c15f0…&pbkeylen=32" }
  ],
  "ticker": "BPC-MDS --- Veselý --- Ručka --- Osička",
  "failoverIn": null,
  "onAir": true
}
```

- `const { currentProgramSceneName: program } = ...`: destrukturalizace s přejmenováním. Vezme vlastnost `currentProgramSceneName` a uloží ji do proměnné `program`.
- `Promise.all(... .map(getSource))` zjistí údaje všech řečníků **najednou**, ne jeden po druhém, takže je to rychlejší.
- Lišta: najde textový zdroj, přečte jeho nastavení a vezme `text`. Cokoliv selže, vrátí prázdný text.
- `failoverIn`: kolik celých sekund zbývá do přepnutí na INFO. Když výpadek není (`downSince` je `null`), operátor `&&` vrátí `null`.

#### `POST /api/add`: nový řečník

```js
app.post('/api/add', h(async (req, res) => {
  const used = (await sourceScenes()).map((s) => Number(s.slice(3)));
  let n = 1;
  while (used.includes(n)) n++;
  const id = `src${n}`;
  const key = randomBytes(12).toString('hex');
  ...
```

1. Zjistí obsazená čísla (`[1, 2, 3]`) a najde **první volné**. Když smažeš `src2`, další řečník dostane zase `src2` a port 9002.
2. `randomBytes(12).toString('hex')`: 12 náhodných bajtů zapsaných šestnáctkově dá 24 znaků, třeba `1c15f07024d2fb04d42f2f97`. SRT vyžaduje klíč dlouhý 10–79 znaků. `randomBytes` je kryptograficky bezpečný, na rozdíl od `Math.random()`.

```js
  await obs.call('RemoveInput', { inputName: `${id} SRT` }).catch(() => {});
  await obs.call('CreateScene', { sceneName: id });
  const { sceneItemId } = await obs.call('CreateInput', {
    sceneName: id, inputName: `${id} SRT`, inputKind: 'ffmpeg_source',
    inputSettings: { ...SRT_SETTINGS, input: `srt://0.0.0.0:${FIRST_PORT + n}?mode=listener&passphrase=${key}&pbkeylen=32` },
  });
```

3. Pro jistotu smaže osiřelý zdroj se stejným jménem (v OBS musí být jména zdrojů unikátní). Když neexistuje, chyba se ignoruje.
4. Vytvoří scénu `srcN`.
5. Vytvoří v ní Media Source se společným nastavením (`...SRT_SETTINGS`) a adresou listeneru na portu 9000+N s vygenerovaným klíčem.

```js
  const { baseWidth, baseHeight } = await obs.call('GetVideoSettings');
  await obs.call('SetSceneItemTransform', { sceneName: id, sceneItemId, sceneItemTransform:
    { boundsType: 'OBS_BOUNDS_SCALE_INNER', boundsWidth: baseWidth, boundsHeight: baseHeight } });
  await ensureTicker(id).catch(() => {});
  res.json(await getSource(id));
}));
```

6. Roztáhne obraz řečníka na celé plátno. Když řečník pošle 720p a plátno je 1080p, obraz se zvětší a zachová poměr stran (`SCALE_INNER`).
7. Vloží lištu.
8. Vrátí údaje nového řečníka. Režie z nich hned ukáže pokyny.

#### `POST /api/remove`: smazání řečníka

```js
  const { id } = req.body;
  if (!isSource(id)) return res.status(400).json({ error: 'Neplatné ID' });
  if (program === id) await obs.call('SetCurrentProgramScene', { sceneName: INFO });
  ...RemoveScene, RemoveInput
```

- **Kontrola vstupu:** smazat jde jen `srcN`. Přes API tak nikdo nesmaže `INFO` ani `Lista`.
- Když se mazaný řečník zrovna vysílá, nejdřív se přepne na `INFO`, aby divák neviděl prázdnou obrazovku.
- Smaže se scéna i její zdroj. Klíč tím přestane platit. Nový řečník na stejném portu dostane nový klíč.

#### `POST /api/program` a `POST /api/ticker`

Přepnutí programu je jediný příkaz OBS `SetCurrentProgramScene`. Lišta je `SetInputSettings` s novým `text` na textovém zdroji ve scéně `Lista`. Protože je scéna `Lista` vložená všude, změna se projeví ve všech scénách naráz.

#### `GET /api/shot/:scene`: náhledy

```js
app.get('/api/shot/:scene', h(async (req, res) => {
  const { imageData } = await obs.call('GetSourceScreenshot',
    { sourceName: req.params.scene, imageFormat: 'jpg', imageCompressionQuality: 60,
      imageWidth: Math.min(Number(req.query.w) || 320, 960) });
  res.type('jpg').send(Buffer.from(imageData.split(',')[1], 'base64'));
}));
```

- `:scene` v cestě je parametr: `/api/shot/src1` → `req.params.scene === 'src1'`.
- `?w=960` je dotazový parametr (`req.query.w`), šířka obrázku. Výchozí je 320 pro malé náhledy, PROGRAM monitor chce 960. `Math.min(..., 960)` nedovolí víc, aby si nikdo nevyžádal obří obrázek.
- OBS vrátí obrázek jako text `data:image/jpg;base64,/9j/4AAQ…`. Kód vezme část za čárkou, převede ji z base64 na bajty (`Buffer.from`) a pošle prohlížeči jako normální JPEG.

### 4.10 Transkódování: FFmpeg

```js
const variant = (height, kbps) => [
  '-map', '0:v', '-map', '0:a', '-vf', `scale=-2:${height}`, '-r', '30',
  '-c:v', 'libx264', '-preset', 'veryfast', '-b:v', `${kbps}k`, '-g', '60',
  '-c:a', 'aac', '-f', 'flv', `rtmp://127.0.0.1/hls/live_${height}p`,
];
```

Funkce vrátí **parametry FFmpegu pro jednu kvalitu**. FFmpeg umí z jednoho vstupu vyrobit víc výstupů najednou: každá skupina parametrů platí pro výstup, který za ní následuje.

| Parametr | Význam |
|---|---|
| `-map 0:v -map 0:a` | vezmi video a zvuk z prvního vstupu |
| `-vf scale=-2:1080` | změň výšku na 1080 px, šířku dopočítej (`-2` = sudé číslo podle poměru stran) |
| `-r 30` | 30 snímků za sekundu |
| `-c:v libx264 -preset veryfast` | kóduj video H.264, rychlé nastavení (živé vysílání nesmí zaostávat) |
| `-b:v 5000k` | datový tok 5000 kb/s |
| `-g 60` | klíčový snímek každých 60 snímků = 2 s = délka HLS segmentu |
| `-c:a aac` | zvuk v AAC |
| `-f flv rtmp://127.0.0.1/hls/live_1080p` | pošli výsledek přes RTMP zpět do nginx, aplikace `hls` |

```js
let onAir = false;

function startTranscoder() {
  const p = spawn('ffmpeg', ['-i', 'rtmp://127.0.0.1/program/live',
    ...variant(1080, 5000), ...variant(720, 2800), ...variant(480, 1200)], { stdio: ['pipe', 'ignore', 'ignore'] });
  p.stdin.on('error', () => {});
  p.on('exit', (code) => {
    if (ffmpeg !== p) return;
    ffmpeg = null;
    if (onAir) {
      console.log(`FFmpeg skončil (kód ${code}), spouštím znovu`);
      setTimeout(() => onAir && !ffmpeg && startTranscoder(), 2000);
    }
  });
  ffmpeg = p;
}
```

- `spawn('ffmpeg', [...])` spustí FFmpeg jako samostatný proces. Vstup (`-i`) je program, který OBS posílá do nginx. Spread `...variant(...)` vloží parametry všech tří kvalit za sebe do jednoho pole.
- `stdio: ['pipe', 'ignore', 'ignore']`: standardní vstup je propojený s backendem (aby mu šlo poslat `q`, viz dál), výstupy se zahazují.
- `p.stdin.on('error', () => {})`: kdyby backend psal do už ukončeného FFmpegu, nevznikne pád.
- **Automatický restart:** když FFmpeg skončí (`exit`) a OBS pořád vysílá (`onAir`), za 2 s ho spustí znovu. Podmínka `ffmpeg !== p` odliší schválné ukončení (při konci vysílání se `ffmpeg` nastaví na `null` dřív, než proces skončí).

#### Callbacky z nginx

```js
app.post('/rtmp/start', (req, res) => {
  res.sendStatus(200);
  onAir = true;
  setTimeout(() => { startTranscoder(); console.log('Vysílání běží, FFmpeg transkóduje'); }, 500);
});
```

Když OBS začne vysílat, nginx zavolá tuhle adresu (direktiva `on_publish`, viz kapitola 7). Pořadí je důležité:

1. **Nejdřív odpovědět** `200`. nginx čeká na odpověď a teprve pak stream přijme. Jiná odpověď než 2xx by vysílání odmítla.
2. Za půl sekundy spustit FFmpeg. Stream se v nginx zaregistruje až po naší odpovědi, takže kdyby se FFmpeg připojil hned, nic by tam nenašel.

```js
app.post('/rtmp/stop', (req, res) => {
  res.sendStatus(200);
  onAir = false;
  const p = ffmpeg;
  ffmpeg = null;
  p?.stdin.write('q');
  setTimeout(() => rmSync(new URL('../nginx/temp/hls/live.m3u8', import.meta.url), { force: true }), 3000);
  console.log('Vysílání skončilo');
});
```

Konec vysílání:

- `p?.stdin.write('q')`: pošle FFmpegu klávesu `q`, což je jeho povel ke korektnímu ukončení. Funguje stejně na macOS i Windows (posílání signálů se na Windows chová jinak).
- Po 3 s smaže master playlist `live.m3u8`. Divácká stránka podle jeho existence pozná, jestli se vysílá. Bez smazání by se divákům pořád ukazoval přehrávač. `new URL('../nginx/...', import.meta.url)` je cesta **relativní k souboru server.js**, ne k místu, odkud backend spouštíš.

### 4.11 Ukončení a start

```js
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { ffmpeg?.kill(); process.exit(0); });
}
app.listen(3000, '127.0.0.1', () => console.log('API běží – režie: https://localhost/director.html'));
```

- Při ukončení backendu (Ctrl+C = `SIGINT`, nebo `kill` = `SIGTERM`) se ukončí i FFmpeg. Jinak by zůstal viset, dál držel výstupní streamy v nginx a nový FFmpeg by se po restartu nemohl připojit.
- `app.listen(3000, '127.0.0.1')` spustí webový server **jen na localhostu**. Zvenku je backend dostupný jen přes nginx (HTTPS + heslo).

**Pozor na pořadí v souboru:** proměnná `onAir` je definovaná až dole, ale používá ji i `/api/state` výše. Funguje to, protože se k ní přistupuje až při požadavku. To je dávno po načtení celého souboru.

---

## 5. Režie: `nginx/site/director.html`

**Co to je:** webová stránka pro režiséra na `https://localhost/director.html`. Chráněná je heslem: nginx se zeptá na jméno a heslo z `nginx/conf/.htpasswd`. Je to jeden soubor: nahoře HTML (kostra stránky), dole `<script>` s JavaScriptem (chování).

Stránka **sama nic neví**. Všechno, co zobrazuje, zjistí z backendu přes `GET /api/state` a každou akci (kliknutí) pošle backendu jako `POST`.

### 5.1 Kostra stránky (HTML + Bootstrap)

Vzhled dělá knihovna **Bootstrap 5** (načtená z CDN jsdelivr) a barvy dodává náš `style.css`. Bootstrap funguje přes třídy v HTML: `class="card"` udělá kartu, `class="btn btn-primary"` modré tlačítko, `class="row"` + `class="col-lg-8"` mřížku (na širokém displeji zabere 8 z 12 sloupců, na mobilu celou šířku).

Hlavní části stránky (podle `id`, přes které je JavaScript najde):

| `id` | Co to je |
|---|---|
| `obsBadge`, `stream` | štítky v horní liště: připojení k OBS, jestli se vysílá |
| `alert`, `alertText`, `alertBar` | červené upozornění na výpadek s odpočtem a ukazatelem |
| `program`, `programShot` | velký PROGRAM monitor: název vysílané scény a její obrázek |
| `tickerForm`, `ticker` | formulář pro text lišty |
| `add` | tlačítko „Přidat zdroj“ |
| `stats` | malý přehled (kolik řečníků má signál, jestli běží HLS) |
| `cards` | sem JavaScript vykresluje karty scén |
| `dlg`, `dlgTitle`, `dlgText`, `copy` | vyskakovací okno s pokyny pro řečníka |

Atribut `hidden` prvek skryje. JavaScript ho přepíná (`$('alert').hidden = …`).

### 5.2 Pomocné funkce a stav

```js
const $ = (id) => document.getElementById(id);
```

Zkratka: `$('program')` najde prvek s `id="program"`. (Nesouvisí s knihovnou jQuery, jen podobně vypadá.)

```js
const post = (url, body) => fetch('/api/' + url, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
```

`fetch` je vestavěná funkce prohlížeče pro HTTP požadavky. `post('program', { scene: 'src1' })` pošle na `/api/program` tělo `{"scene":"src1"}`. `JSON.stringify` převede objekt na JSON text a hlavička `Content-Type` řekne serveru, že jde o JSON. Prohlížeč k požadavku **sám přidá přihlašovací údaje**, které uživatel zadal při otevření stránky. Proto projde i kontrola hesla v nginx.

```js
const shot = (scene, w = 320) => `/api/shot/${encodeURIComponent(scene)}?w=${w}&t=${shotTick}`;
```

Sestaví adresu náhledu scény. `w = 320` je výchozí hodnota parametru. `encodeURIComponent` ošetří znaky, které by v URL dělaly problém. **Proč `&t=…`?** Prohlížeč si obrázky pamatuje (cache): stejná adresa znamená „už ho mám, nestahuju znovu“. Přidáním času do adresy se vynutí nové stažení, ale jen když se `shotTick` změní, tedy jednou za 2 s.

```js
let state = {};            // poslední stav z backendu
let shotTick = Date.now(); // „verze“ náhledů, mění se každé 2 s
let lastHtml = '';         // naposledy vykreslené HTML karet
const modal = new bootstrap.Modal($('dlg'));  // ovladač vyskakovacího okna z Bootstrapu
```

### 5.3 `instructions(s)`: pokyny pro řečníka

Vrátí text s pokyny: ID, server, port, klíč, nastavení pro OBS a příkaz pro FFmpeg. Je to jeden víceřádkový šablonový řetězec. `s.url.split('//')[1].split(':')[0]` vytáhne z adresy `srt://192.168.1.50:9001?...` jen `192.168.1.50`:

1. `split('//')` rozdělí řetězec na `['srt:', '192.168.1.50:9001?...']`,
2. `[1]` vezme druhou část,
3. `split(':')[0]` z ní vezme všechno před první dvojtečkou.

Zadání vyžaduje, aby režie „generovala pokyny“ pro řečníky. Tohle je ta funkce.

### 5.4 `card(scene, s)`: jedna karta scény

```js
function card(scene, s) {
  const on = scene === state.program;
  return `<div class="col"><div class="card h-100 scene ${on ? 'on border-danger' : ''}"> ... `;
}
```

Vrátí **HTML jedné karty jako text**. `scene` je jméno scény, `s` jsou údaje řečníka (u scény `INFO` chybí, proto `s` je `undefined`). Uvnitř šablony se podle stavu rozhoduje:

- `on` (scéna je ve vysílání): červený rámeček, štítek ON AIR, tlačítko „Vysílá“ (vypnuté, `disabled`). Jinak modré tlačítko „Vysílat“.
- `s.live`: zelený štítek „signál“, nebo šedý „bez signálu“.
- `s ? … : ''`: tlačítka Pokyny a Smazat jen u řečníků, ne u INFO.

Tlačítka nemají vlastní `onclick`. Místo toho nesou **data atributy**: `data-program="src1"`, `data-info="src1"`, `data-remove="src1"`. Kliknutí zpracovává jedna společná funkce (5.6). Je to tak proto, že se karty pořád překreslují. Posluchače přidané na jednotlivá tlačítka by se s každým překreslením ztrácely.

### 5.5 `refresh()`: srdce režie

```js
async function refresh() {
  state = await fetch('/api/state').then((r) => r.json()).catch(() => ({}));
```

Stáhne stav z backendu. `.then((r) => r.json())` převede odpověď z JSON na objekt. Když backend neodpoví, `.catch` vrátí prázdný objekt (`state.obs` je pak `undefined`, tedy „nepřipojeno“).

```js
  badge($('obsBadge'), state.obs ? 'OBS připojeno' : 'OBS odpojeno', ...);
  if (!state.obs) { $('cards').innerHTML = lastHtml = ''; $('program').textContent = '—'; return; }
```

Nastaví štítek OBS. Když OBS není připojené, vymaže karty a skončí. `a = b = ''` nastaví obě proměnné najednou.

```js
  $('program').textContent = state.program;
  badge($('stream'), state.onAir ? 'vysílá' : 'nevysílá', ...);
  $('alert').hidden = !state.failoverIn;
  $('alertText').textContent = `Výpadek ${state.program} – přepnutí na ${state.info} za ${state.failoverIn} s`;
  $('alertBar').style.width = `${(state.failoverIn / 15) * 100}%`;
```

Horní lišta a upozornění na výpadek. Upozornění je vidět, jen když backend posílá `failoverIn` (číslo sekund). Ukazatel se zkracuje: 15 s = 100 %, 7 s ≈ 47 %… `textContent` vkládá **čistý text**. Kdyby v něm byly znaky `<` nebo `>`, nevyklají se jako HTML. Je to bezpečnější než `innerHTML`.

```js
  if (!$('ticker').dataset.loaded) { $('ticker').value = state.ticker; $('ticker').dataset.loaded = 1; }
```

Text lišty se do políčka načte **jen jednou**, po otevření stránky. Kdyby se přepisoval každou sekundu, režisér by nemohl psát: rozepsaný text by mu pořád mizel. `dataset.loaded` je atribut `data-loaded` na prvku, který slouží jako značka „už načteno“.

```js
  const html = state.sources.map((s) => card(s.id, s)).join('') + card(state.info);
  if (html !== lastHtml) $('cards').innerHTML = lastHtml = html;
```

Poskládá HTML všech karet: každý řečník plus karta INFO. **Do stránky ho vloží jen tehdy, když se liší od minula.** Kdyby se karty překreslovaly každou sekundu, obrázky by se pokaždé znovu načítaly a blikaly.

```js
  if (!$('programShot').dataset.scene || $('programShot').dataset.scene !== state.program) {
    $('programShot').dataset.scene = state.program;
    $('programShot').src = shot(state.program, 960);
  }
```

Když se změnila vysílaná scéna, PROGRAM monitor hned načte její obrázek ve větší šířce (960 px). Nečeká se na další dvousekundový cyklus.

### 5.6 Kliknutí: jeden posluchač pro všechna tlačítka

```js
document.addEventListener('click', async (e) => {
  const d = e.target.closest('button')?.dataset ?? {};
  if (d.program) await post('program', { scene: d.program });
  if (d.remove && confirm(`Smazat ${d.remove}? Jeho klíč přestane platit.`)) await post('remove', { id: d.remove });
  if (d.info) { ...; modal.show(); }
  if (d.program || d.remove) refresh();
});
```

Tomuhle se říká **delegování událostí**. Posluchač je jen jeden, na celém dokumentu. Při kliknutí kamkoli:

1. `e.target` je prvek, na který se kliklo. `.closest('button')` najde nejbližší tlačítko (samo sebe, nebo rodiče). `.dataset` jsou jeho `data-…` atributy. Když se nekliklo na tlačítko, vrátí se `{}`.
2. Podle toho, který atribut tlačítko má, se pošle příkaz backendu.
3. `confirm(...)` zobrazí potvrzovací okno prohlížeče. Smaže se, jen když uživatel klikne OK.
4. Po přepnutí nebo smazání se hned zavolá `refresh()`, aby stránka nečekala na další sekundu.

Pokyny (`d.info`) se nikam neposílají: najdou se v posledním stavu (`state.sources.find(...)`), vloží do okna a okno se otevře (`modal.show()`).

### 5.7 Ostatní ovládací prvky

```js
$('add').onclick = async () => {
  const s = await post('add').then((r) => r.json());
  if (s.error) return alert(s.error);
  await refresh();
  document.querySelector(`[data-info="${s.id}"]`)?.click();
};
```

„Přidat zdroj“: požádá backend o nového řečníka a překreslí stránku. Pak **programově klikne** na tlačítko Pokyny nového řečníka, takže se pokyny hned otevřou a jde je poslat dál.

```js
$('tickerForm').onsubmit = (e) => { e.preventDefault(); post('ticker', { text: $('ticker').value }); };
```

Odeslání formuláře lišty (tlačítko Uložit nebo Enter). `e.preventDefault()` zabrání výchozímu chování formuláře, tedy znovunačtení stránky.

```js
$('copy').onclick = () => navigator.clipboard.writeText($('dlgText').textContent);
```

Zkopíruje pokyny do schránky. Funguje jen na HTTPS, což náš web je.

### 5.8 Smyčky: co se děje pořád dokola

```js
setInterval(refresh, 1000);
setInterval(() => {
  shotTick = Date.now();
  document.querySelectorAll('img[data-shot]').forEach((img) => img.src = shot(img.dataset.shot));
  if (state.program) $('programShot').src = shot(state.program, 960);
  lastHtml = lastHtml.replace(/&t=\d+/g, `&t=${shotTick}`);
}, 2000);
refresh();
```

- **Každou sekundu** `refresh()`, tedy stav, štítky, odpočet.
- **Každé 2 sekundy** nové náhledy: posune `shotTick` a všem obrázkům s atributem `data-shot` nastaví novou adresu, takže se stáhnou znovu. Zadání chce náhledy, které nezatěžují OBS. Proto se obnovují jen každé 2 s a v malém rozlišení.
- Poslední řádek je drobný trik. V `lastHtml` jsou adresy obrázků se starým `t=`. Kdyby se nepřepsaly na nové, příští `refresh()` by si myslel, že se karty změnily, překreslil by je a obrázky by zablikaly.
- `refresh()` na konci se zavolá hned po načtení stránky, aby se na první data nečekala celá sekunda.

---

## 6. Divácká stránka: `nginx/site/index.html`

**Co to je:** veřejná stránka pro diváky (`https://localhost/`, bez hesla). Ukáže buď „Čekáme na zahájení vysílání“, nebo přehrávač.

### 6.1 Přehrávač Video.js

Prohlížeče (kromě Safari) neumí HLS přehrát samy. Proto stránka používá knihovnu **Video.js**. Ta si stahuje playlist a segmenty a vkládá je do přehrávače přes rozhraní prohlížeče MSE. Video.js 8 v sobě obsahuje i doplněk `qualityLevels`, přes který jde řídit kvalitu.

```html
<video id="v" class="video-js vjs-fluid vjs-big-play-centered" controls muted autoplay playsinline></video>
```

- `muted autoplay`: prohlížeče dovolí automatické přehrávání **jen bez zvuku**. Divák si zvuk zapne v přehrávači.
- `playsinline`: na iPhonu přehrávat ve stránce, ne přes celou obrazovku.
- `vjs-fluid`: přehrávač se přizpůsobí šířce stránky (mobil i počítač).

### 6.2 Zjištění, jestli se vysílá

```js
const SRC = '/hls/live.m3u8';
const player = videojs('v');
let playing = false;

setInterval(async () => {
  const live = (await fetch(SRC, { method: 'HEAD', cache: 'no-store' }).catch(() => ({}))).ok;
  if (live && !playing) player.src({ src: SRC, type: 'application/x-mpegURL' });
  if (!live && playing) player.reset();
  playing = live;
  $('stage').hidden = !live;
  $('wait').hidden = live;
  ...štítek „živě“ / „offline“
}, 3000);
```

Každé 3 s se stránka zeptá, jestli existuje master playlist:

- `method: 'HEAD'` se ptá jen „existuje to?“, obsah se nestahuje.
- `cache: 'no-store'` zajistí, že prohlížeč nepoužije zapamatovanou odpověď.
- `.ok` je `true`, když server odpověděl 2xx (soubor existuje). Při 404 nebo síťové chybě je to `false` nebo `undefined`.

Pak podle změny stavu:

- **Začalo vysílání** (`live && !playing`): přehrávači se nastaví zdroj a začne hrát.
- **Skončilo vysílání** (`!live && playing`): přehrávač se vyresetuje. Playlist zmizel, protože ho backend po konci vysílání smaže (kapitola 4.10).

Divák tedy nikdy nemusí obnovovat stránku.

### 6.3 Výběr kvality

```js
$('q').onchange = (e) => {
  const levels = player.qualityLevels();
  for (let i = 0; i < levels.length; i++) {
    levels[i].enabled = e.target.value === '0' || levels[i].height == e.target.value;
  }
};
```

`qualityLevels()` je seznam kvalit z master playlistu (1080p, 720p, 480p). Každá má vlastnost `enabled`:

- Při volbě **Auto** (`'0'`) jsou povolené všechny a přehrávač sám přepíná podle rychlosti sítě (ABR).
- Při volbě např. **480** je povolená jen kvalita s výškou 480, takže se přehrává jen ta. `==` (dvě rovnítka) porovná číslo `480` s textem `'480'` jako stejné.

```js
player.qualityLevels().on('change', function () {
  const l = this[this.selectedIndex];
  if (l) $('info').textContent = `Přehrává se ${l.height}p · ${Math.round(l.bitrate / 1000)} kb/s`;
});
```

Kdykoli přehrávač přepne kvalitu, pod videem se ukáže, co právě hraje. Je tu klasická `function`, ne šipková, protože Video.js do `this` předává seznam kvalit.

---

## 7. nginx: `nginx/conf/nginx.conf`

**Co to je:** konfigurace serveru nginx s modulem **nginx-rtmp-module** (běžný nginx RTMP neumí). Na macOS ho sestaví `nginx/build-macos.sh` (vznikne `nginx/nginx-mac`), na Windows je hotový `NGINX.exe` z e-learningu. Spouští se ze složky `nginx/` (`./nginx.sh` nebo `start-nginx.bat`). Všechny cesty v konfiguraci (`temp/hls`, `site`, `ssl/...`) jsou relativní k této složce.

Konfigurace má dva hlavní bloky: `rtmp { }` pro video a `http { }` pro web.

### 7.1 Obecné nastavení

```nginx
daemon off;
worker_processes 1;
events { worker_connections 1024; }
```

- `daemon off`: nginx běží v popředí terminálu a Ctrl+C ho ukončí. Na Windows se ignoruje.
- `worker_processes 1`: **musí být 1**. Živý stream existuje jen v paměti procesu, který ho přijal. S více procesy by se FFmpeg mohl připojit k procesu, kde stream není.

### 7.2 RTMP: příjem z OBS a výroba HLS

```nginx
rtmp {
    server {
        listen 127.0.0.1:1935;
```

RTMP poslouchá **jen na localhostu**. OBS i FFmpeg běží na stejném počítači, zvenku sem nikdo vysílat nemůže.

```nginx
        application program {
            live on;
            wait_key on;
            wait_video on;
            on_publish      http://127.0.0.1:3000/rtmp/start;
            on_publish_done http://127.0.0.1:3000/rtmp/stop;
        }
```

**Aplikace `program`** je adresa, kam vysílá OBS: `rtmp://127.0.0.1/program`, klíč `live`, takže celý stream je `program/live`.

- `live on`: živý stream (ne soubor).
- `on_publish`: když OBS začne vysílat, nginx pošle požadavek na backend (`/rtmp/start`). Backend spustí FFmpeg. Když backend neodpoví `2xx`, nginx vysílání **odmítne**. Proto musí backend běžet dřív, než v OBS klikneš na Spustit vysílání.
- `on_publish_done`: konec vysílání znamená `/rtmp/stop`.
- `wait_key on; wait_video on`: kdo se k proudu připojí (u nás FFmpeg), dostane data až od **prvního klíčového videosnímku**. Bez toho se FFmpeg občas připojil ve chvíli, kdy dorazil jen zvuk, nenašel video, skončil chybou a HLS nevzniklo. Tuhle chybu jsme našli při testování.

```nginx
        application hls {
            live on;
            hls on;
            hls_path temp/hls;
            hls_nested on;
            hls_fragment 2s;
            hls_variant _1080p BANDWIDTH=5300000,RESOLUTION=1920x1080;
            hls_variant _720p  BANDWIDTH=3000000,RESOLUTION=1280x720;
            hls_variant _480p  BANDWIDTH=1350000,RESOLUTION=854x480;
        }
```

**Aplikace `hls`** přijímá od FFmpegu tři streamy (`live_1080p`, `live_720p`, `live_480p`) a dělá z nich HLS:

- `hls_path temp/hls`: kam se zapisují soubory.
- `hls_nested on`: každá kvalita má vlastní složku (`temp/hls/live_720p/index.m3u8` + segmenty `1.ts`, `2.ts`…).
- `hls_fragment 2s`: segment je dlouhý 2 s. Proto FFmpeg dělá klíčový snímek každé 2 s.
- `hls_variant`: z názvů se stejným základem (`live` + přípona) nginx vytvoří **master playlist** `temp/hls/live.m3u8`, který odkazuje na všechny tři kvality. `BANDWIDTH` (bity za sekundu) a `RESOLUTION` jsou informace pro přehrávač: podle nich vybírá kvalitu.

Výsledná struktura na disku:

```
nginx/temp/hls/
├── live.m3u8               ← master playlist (odkazy na 3 kvality)
├── live_1080p/index.m3u8   ← playlist jedné kvality + segmenty 12.ts, 13.ts…
├── live_720p/…
└── live_480p/…
```

### 7.3 HTTP: web, HLS a API

```nginx
http {
    include mime.types;
    server {
        listen 443 ssl;
        ssl_certificate     ssl/cert.pem;
        ssl_certificate_key ssl/key.pem;
        root site;
```

- `include mime.types`: tabulka typů souborů (`.css` → `text/css`, `.m3u8` → `application/vnd.apple.mpegurl`…). Prohlížeč podle typu pozná, co dostal.
- `listen 443 ssl`: HTTPS na standardním portu. Certifikát je **self-signed** (podepsaný sám sebou), proto prohlížeč poprvé zobrazí varování a je potřeba ho potvrdit.
- `root site`: soubory webu jsou ve složce `nginx/site/`. `https://localhost/` vrátí `site/index.html`, `/style.css` vrátí `site/style.css`.

```nginx
        location /hls/ {
            root temp;
            add_header Cache-Control no-cache;
        }
```

Adresy začínající `/hls/` se čtou ze složky `temp`, takže `/hls/live.m3u8` je soubor `temp/hls/live.m3u8`. `Cache-Control: no-cache` zakáže prohlížeči pamatovat si playlist. Mění se každé 2 s a starý by zastavil přehrávání.

```nginx
        location = /director.html {
            auth_basic           "Rezie";
            auth_basic_user_file .htpasswd;
        }
        location /api/ {
            auth_basic           "Rezie";
            auth_basic_user_file .htpasswd;
            proxy_pass http://127.0.0.1:3000;
        }
```

- Režie (`= /director.html`, přesně tahle adresa) i API vyžadují **jméno a heslo** (HTTP Basic Auth). Účty jsou v `nginx/conf/.htpasswd` ve formátu `jmeno:{PLAIN}heslo`.
- `proxy_pass` přepošle `/api/...` na backend. Backend tak zvenku není vidět a heslo za něj kontroluje nginx.
- Cesty `/rtmp/start` a `/rtmp/stop` se **nepřeposílají**. Volá je nginx-rtmp přímo na `127.0.0.1:3000`, takže zvenku je nikdo spustit nemůže.

---

## 8. Vzhled: `nginx/site/style.css`

Jeden styl pro obě stránky. Stránky stojí na **Bootstrapu 5** a barvy jsou z palety **Catppuccin Latte** (světlá varianta).

### 8.1 Jak se barvy dostanou do Bootstrapu

Bootstrap 5 má barvy uložené v **CSS proměnných** (`--bs-body-bg`, `--bs-primary`…). Proměnná se definuje jednou a používá kdekoli přes `var(--nazev)`:

```css
:root[data-ctp="latte"] {        /* platí, když má <html> atribut data-ctp="latte" */
  --ctp-base: #eff1f5;           /* naše paleta: pojmenované barvy Catppuccin */
  --ctp-blue: #1e66f5;
  ...
}
:root[data-ctp] {
  --bs-body-bg: var(--ctp-base); /* Bootstrap: pozadí stránky = base z palety */
  --bs-primary: var(--ctp-blue); /* Bootstrap: hlavní barva = modrá z palety */
  ...
}
```

Soubor má dvě vrstvy:

1. **Paleta** (`--ctp-…`): konkrétní barvy Catppuccin Latte.
2. **Napojení** (`--bs-… : var(--ctp-…)`): říká Bootstrapu, kterou barvu z palety použít na co.

Díky tomu stačí na jiný vzhled (např. tmavou variantu Mocha) změnit jen hodnoty v paletě. Na `<html>` obou stránek je `data-ctp="latte"` a `data-bs-theme="light"`.

### 8.2 Proč se tlačítka nastavují zvlášť

Bootstrap má barvy tlačítek „zapečené“ přímo v každé třídě (`.btn-primary` má vlastní `--bs-btn-bg`), nepřebírá je z `--bs-primary`. Proto má každý typ tlačítka (`.btn-primary`, `.btn-danger`, `.btn-outline-…`) vlastní řádek s paletou. Totéž platí pro štítky `.text-bg-danger` a další.

### 8.3 Naše vlastní třídy

| Třída | Kde | Co dělá |
|---|---|---|
| `.preview`, `.monitor` | náhledy scén, PROGRAM monitor | poměr 16:9, obrázek celý vidět (`contain`), podklad pro prázdný stav |
| `.scene.on` | karta vysílané scény | červený rámeček |
| `.scene .btn-danger:disabled` | tlačítko „Vysílá“ | zrušené zašednutí vypnutého tlačítka, má zůstat výrazné |
| `pre.instructions` | okno s pokyny | zalamování dlouhých adres, písmo s pevnou šířkou |
| `#stage .video-js` | přehrávač | zakulacené horní rohy jako karta |

---

## 9. Testovací řečníci: `zdroje/recnici.py` a `recnici.bat`

Řečníci nemusí být lidé s kamerou. Tyhle skripty vyrobí obraz **přímo ve FFmpegu** (vestavěné testovací zdroje) a pošlou ho do OBS stejně, jako by to udělal skutečný řečník.

### 9.1 `recnici.py` (macOS, Windows, Linux)

Spuštění: `python3 zdroje/recnici.py`. Musí běžet OBS a `node server.js`. Potřebuje jen Python 3 a FFmpeg, žádné další knihovny.

**Zdroje obrazu:**

```python
SOURCES = [
    ('testsrc2=size=1280x720:rate=30', 'sine=frequency=440'),     # barevný obrazec s časem + tón 440 Hz
    ('smptehdbars=size=1280x720:rate=30', 'sine=frequency=880'),  # televizní barevné pruhy + tón
    ('life=size=320x180:...,scale=1280:720:flags=neighbor', 'anullsrc=r=48000:cl=stereo'),  # Hra života + ticho
]
```

Každý řádek je dvojice (obraz, zvuk) pro FFmpeg filtr `lavfi`. Ten umí generovat obraz a zvuk bez vstupního souboru.

**`find_ffmpeg()`:** najde FFmpeg, který umí SRT. Homebrew balíček `ffmpeg` na macOS SRT **nemá**, `ffmpeg-full` ano. Ten se ale nepřidá do PATH, takže ho funkce hledá i na jeho pevných cestách (`/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg`). U každého kandidáta spustí `ffmpeg -protocols` a hledá v seznamu `srt`. Když nic nenajde, skončí s návodem, co nainstalovat.

**`api()` a `get_urls()`:** zeptají se backendu (`/api/state`) na řečníky. Když jsou v režii méně než 3, založí chybějící (`/api/add`). Z adres řečníků vymění server za `127.0.0.1`, protože skript běží na stejném počítači jako OBS. Regulární výraz `//[^:/]+:` najde `//192.168.1.50:` a nahradí ho `//127.0.0.1:`.

**`start(i, url)`:** spustí jeden FFmpeg (jednoho řečníka):

| Parametr | Význam |
|---|---|
| `-re` | posílat v reálném čase. Bez toho by FFmpeg generoval video, co nejrychleji to jde. |
| `-f lavfi -i …` | obraz a zvuk z vestavěných generátorů |
| `-c:v libx264 -preset veryfast -tune zerolatency -b:v 2500k` | H.264 s minimálním zpožděním |
| `-g 60` | klíčový snímek každé 2 s, takže se OBS rychle chytí |
| `-f mpegts srt://…` | MPEG-TS přes SRT na port a s klíčem řečníka |

**`main()`:** hlavní smyčka:

1. Spustí všechny tři řečníky.
2. Spustí **hlídače** (`watchdog`) ve vedlejším vlákně (`threading.Thread`). Ten každé 2 s kontroluje, jestli některý FFmpeg neskončil (`p.poll()` vrací `None`, dokud proces běží). Když skončil a uživatel ho nevypnul, připojí ho znovu. Hláška o výpadku se vypíše jen jednou (pole `down`).
3. V hlavním vlákně vypisuje stav a čeká na klávesu: `1`/`2`/`3` přepne řečníka (vypnutím se testuje failover), `q` ukončí skript.
4. Při ukončení (`q`, Ctrl+C) zastaví všechny FFmpegy (`finally` blok proběhne vždy).

Pole `wanted` drží, kterého řečníka má uživatel zapnutého. Podle toho hlídač ví, jestli má spadlé spojení obnovit.

### 9.2 `recnici.bat` (Windows)

Stejný účel pro Windows dvojklikem. Každého řečníka otevře ve **vlastním okně PowerShellu**:

1. Přes PowerShell (`irm` = Invoke-RestMethod, stažení JSON) zajistí, že v režii jsou aspoň 3 zdroje.
2. Podprogram `:recnik` (volá se přes `call :recnik ČÍSLO OBRAZ ZVUK`) otevře okno, vezme z režie adresu řečníka a ve smyčce `while ($true)` spouští FFmpeg. Když spojení spadne, za 2 s ho spustí znovu.
3. Řečník se vypne zavřením jeho okna.

`%~1`, `%~2`, `%~3` jsou parametry podprogramu bez uvozovek. `sources[%~1-1]` vybere řečníka podle pořadí: PowerShell spočítá `1-1 = 0`, tedy první prvek.

### 9.3 Spouštěcí skripty nginx

- `nginx/nginx.sh` (macOS/Linux): najde nginx s RTMP modulem (`nginx-mac`, jinak z PATH), vytvoří složky `logs` a `temp/hls` a spustí ho s naší konfigurací. Umí i `stop`, `reload` a `test`.
- `nginx/build-macos.sh`: jednorázově stáhne zdrojáky nginx 1.25.3 a nginx-rtmp-module a sestaví `nginx-mac`. Homebrew nginx RTMP modul nemá.
- `nginx/start-nginx.bat`, `stop-nginx.bat`, `test-config.bat` (Windows): spustí, zastaví a otestuje `NGINX.exe` z e-learningu.

---

## 10. Co se děje během jednoho vysílání (časová osa)

Celý průběh od spuštění po failover, aby bylo vidět, jak do sebe části zapadají:

| # | Kdo | Co se stane |
|---|---|---|
| 1 | ty | Spustíš OBS. WebSocket server v OBS poslouchá na 4455. |
| 2 | ty | `node server.js`: backend se do 3 s připojí k OBS, vypíše `OBS připojeno` a v `prepareObs()` vloží lištu do INFO. |
| 3 | ty | `./nginx.sh`: nginx poslouchá na 1935 (RTMP) a 443 (HTTPS). |
| 4 | režisér | Otevře `https://localhost/director.html`, zadá heslo. Stránka začne každou sekundu volat `/api/state`. |
| 5 | režisér / `recnici.py` | „Přidat zdroj“ (`/api/add`): backend vytvoří v OBS scénu `src1` se SRT listenerem na 9001 a náhodným klíčem. Režie ukáže pokyny. |
| 6 | řečník | Připojí se jako SRT caller na `srt://IP:9001?passphrase=…`. OBS spojení přijme a dešifruje, obraz je ve scéně `src1`. |
| 7 | backend | Ve smyčce failoveru `checkLive` uvidí, že roste `mediaCursor`, a vypíše `src1: signál je`. Režie ukáže zelený štítek a náhled. |
| 8 | ty | V OBS klikneš na „Spustit vysílání“. OBS pošle program přes RTMP do `program/live`. |
| 9 | nginx | `on_publish` zavolá `/rtmp/start`, backend odpoví 200 a za 0,5 s spustí FFmpeg. |
| 10 | FFmpeg | Stáhne `program/live` (od klíčového snímku díky `wait_key`), vyrobí 3 kvality a pošle je do `hls/live_1080p`, `_720p`, `_480p`. |
| 11 | nginx | Z variant dělá 2s segmenty a playlisty v `temp/hls/`, včetně master playlistu `live.m3u8`. |
| 12 | divák | `index.html` do 3 s zjistí, že `live.m3u8` existuje, a Video.js začne přehrávat. Zpoždění oproti realitě je zhruba 6–15 s (vyrovnávací paměť HLS). |
| 13 | režisér | Klikne „Vysílat“ u `src1` (`/api/program`). OBS přepne program a divák to uvidí s HLS zpožděním. |
| 14 | režisér | Změní lištu (`/api/ticker`). Text se změní ve scéně `Lista`, a tím ve všech scénách. |
| 15 | řečník | Vypadne. `mediaCursor` spadne na 0, backend vypíše `src1: bez signálu` a začne odpočítávat. Režie ukáže červené upozornění. |
| 16 | backend | Po 15 s bez signálu přepne program na `INFO` a vypíše `FAILOVER: …`. Funguje, i když je režie zavřená. |
| 17 | ty | V OBS ukončíš vysílání. `on_publish_done` zavolá `/rtmp/stop`, FFmpeg dostane `q` a backend po 3 s smaže `live.m3u8`. Divácká stránka se vrátí do čekání. |

---

## 11. Když něco nefunguje

| Příznak | Pravděpodobná příčina | Kde hledat |
|---|---|---|
| Backend pořád nevypíše `OBS připojeno` | OBS neběží, vypnutý WebSocket server, nebo jiné heslo než `OBS_PASSWORD` | OBS → Nástroje → Nastavení WebSocket serveru |
| OBS při startu vysílání hlásí chybu připojení | neběží backend, takže nginx `on_publish` selže a nginx vysílání odmítne | spusť `node server.js` dřív než vysílání |
| Režie ukazuje „OBS odpojeno“ | backend neběží, nebo se nepřipojil k OBS | výpis backendu v terminálu |
| Řečník se nepřipojí | špatný port nebo klíč, firewall blokuje UDP, nebo `PUBLIC_IP` není IP tohoto PC | pokyny v režii, firewall, `server.js` nahoře |
| `recnici.py`: „Nenašel jsem ffmpeg s podporou SRT“ | na macOS chybí `ffmpeg-full` | `brew install ffmpeg-full` |
| Divák pořád „čeká“ | OBS nevysílá, nebo neběží FFmpeg (backend by vypsal `FFmpeg skončil…`) | výpis backendu, `ls nginx/temp/hls` |
| Lišta se nemění | ve scéně `Lista` není textový zdroj | OBS, scéna `Lista` |
| Řečník „bliká“ mezi signálem a výpadkem | přetížený počítač, OBS nestíhá | zátěž CPU, nižší rozlišení řečníků |
| Prohlížeč hlásí nebezpečné připojení | self-signed certifikát, to je v pořádku | potvrdit výjimku |
