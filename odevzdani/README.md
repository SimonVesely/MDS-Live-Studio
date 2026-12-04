# MDS Live Studio

Platforma pro živé vysílání se vzdálenými řečníky. Týmový projekt předmětu BPC-MDS 2026/27.

```
Řečníci ──SRT──> OBS ──RTMP──> nginx + FFmpeg ──HLS──> Diváci
                  ^
                  │ obs-websocket
            Backend (Node.js) <── Režie (web)
```

- Řečníci posílají obraz a zvuk šifrovaně přes SRT. Každý má své ID, port a klíč.
- OBS skládá program ze scén řečníků, scény `INFO` a textové lišty.
- Režisér ovládá OBS z webové režie přes backend.
- FFmpeg převede program do 3 kvalit (1080p, 720p, 480p) a nginx z nich vytvoří HLS.
- Když vysílaný řečník vypadne na 15 s, program se sám přepne na scénu `INFO`.

## Tým

- Simon Veselý (vedoucí): Node.js/OBS
- Jan Ručka: nginx/recnici
- David Osička: HTML/CSS

## Spuštění

### 1. Instalace

- Node.js, OBS Studio 30+, FFmpeg s podporou SRT.
- macOS: `brew install ffmpeg-full` (běžný `ffmpeg` z Homebrew SRT neumí).
- Windows: FFmpeg build od Gyana (SRT obsahuje).

### 2. OBS

1. *Nástroje → Nastavení WebSocket serveru*: zapnout, port `4455`, heslo `heslo1234`.
2. *Kolekce scén → Importovat*: `OBS/MDS-Live-Sceny.json`.
3. *Profil → Importovat*: `OBS/MDS-Live-Profil` (výstup na `rtmp://127.0.0.1/program`, klíč `live`, 1920×1080, 30 fps).

### 3. Backend

```bash
cd nodejs-backend
npm i
node server.js
```

Počkat na výpis `OBS připojeno`. Pokud se řečníci připojují z jiného počítače, nastavit v `server.js` `PUBLIC_IP` na IP tohoto počítače.

### 4. nginx

- macOS: `cd nginx && ./build-macos.sh && ./nginx.sh`
- Windows: `nginx\start-nginx.bat`

### 5. Řečníci a vysílání

- Testovací řečníci: `python3 recnici/recnici.py` (macOS, Linux) nebo `recnici\recnici.bat` (Windows). Skript sám přidá v režii 3 zdroje a začne do nich vysílat.
- V OBS kliknout na **Spustit vysílání**.
- Režie: <https://localhost/director.html>, jméno `rezie`, heslo `heslo1234`.
- Diváci: <https://localhost/>.

Certifikát je self-signed, prohlížeč na to upozorní.

## Návod pro řečníky

Režisér v režii klikne na Přidat zdroj. Režie sama vytvoří v OBS novou scénu se SRT vstupem a zobrazí pokyny pro řečníka: ID, server, port a klíč.

```
srt://<server>:<port>?passphrase=<klíč>&pbkeylen=32
```

**Ukázkový řečník pomocí FFmpeg:**

```bash
ffmpeg -re -f lavfi -i testsrc2=size=1280x720:rate=30 -f lavfi -i sine \
  -c:v libx264 -preset veryfast -tune zerolatency -g 60 -pix_fmt yuv420p \
  -c:a aac -f mpegts "srt://<server>:<port>?passphrase=<klíč>&pbkeylen=32"
```

## Struktura

```
nodejs-backend/server.js   backend: ovládání OBS, failover, spouštění FFmpeg pro HLS segmenty
nginx/conf/nginx.conf      RTMP, HLS, HTTPS, heslo do režie
nginx/site/                diváci (index.html), režie (director.html), style.css
recnici/                    testovací řečníci (Python, BAT)
OBS/                       export kolekce scén a profilu
```
