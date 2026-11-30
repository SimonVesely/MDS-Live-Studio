# MDS Live Studio

## Spustění Live Studia

Když neběží backend (krok 3), nginx nepustí OBS vysílat.

### 1. Instalace nástrojů

Na macOS jsou potřeba obě verze ffmpeg: běžný `ffmpeg` z Homebrew neumí SRT, `ffmpeg-full` ano (skript pro řečníky si ho najde sám). Windows build od Gyana SRT obsahuje; ověření: `ffmpeg -protocols | findstr srt`.

### 2. Nastavení OBS

1. *Nástroje → Nastavení WebSocket serveru*: povolit, port `4455`, ověřování zapnuté, heslo `heslo1234` (musí sedět s `OBS_PASSWORD` v `nodejs-backend/server.js`).
2. *Kolekce scén → Importovat* → `OBS/MDS-LIVE.json`. Obsahuje scénu `INFO` (grafika pro failover) a scénu `Lista` (textová lišta). Názvy neměnit.
3. *Nastavení → Vysílání*: služba **Vlastní…**, server `rtmp://127.0.0.1/program`, klíč `live`.
4. *Nastavení → Video*: 1920×1080, 30 fps.

OBS nechat otevřené, vysílání zatím nespouštěj.

### 3. Spustění backendu

```bash
cd nodejs-backend
npm i
node server.js
```

Počkat na výpis `OBS připojeno`. Pokud se řečníci připojují z jiného počítače, nastavit v `server.js` `PUBLIC_IP` na IP tohoto počítače.

### 4. Spustění nginx serveru

- macOS: `cd nginx && ./nginx.sh`
- Windows: `nginx\start-nginx.bat`

### 5. Spuštění řečníků a zahájení vysílání

- macOS: `python3 zdroje/recnici.py`, Windows: `zdroje\recnici.bat`. Skript sám založí v režii 3 zdroje a začne do nich vysílat testovací obraz přes šifrované SRT.
- V OBS klikni na **Spustit vysílání**.
- Režie: <https://localhost/director.html> (jméno `rezie`, heslo `heslo1234`).
- Diváci: <https://localhost/>. Prohlížeč upozorní na self-signed certifikát.

---

**Platforma pro živé internetové vysílání se vzdálenými obrazovými zdroji**

Projekt předmětu **Multimediální služby (MDS) 2026/27**.

Vzdálení řečníci posílají obraz a zvuk šifrovaně přes **SRT**. Centrální **OBS Studio** z nich skládá program a **režisér** ho řídí z prohlížeče, takže OBS nemusí vůbec ovládat. Hotový program putuje přes **RTMP** do **nginx**. **FFmpeg** ho převede do tří kvalit a diváci ho sledují jako adaptivní **HLS** stream na responzivní webové stránce.

```
 Řečníci (FFmpeg) ──SRT──> Centrální OBS ──RTMP──> nginx + FFmpeg ──HLS──> Diváci
                                 ^
                                 │ obs-websocket
                        Režisérská aplikace (web)
```

---


## Funkce

| Oblast | Funkce |
|---|---|
| **Příjem zdrojů** | Současně ≥ 3 nezávislí vzdálení řečníci přes SRT. Každý má unikátní ID, vlastní port a vlastní šifrovací klíč (AES). |
| **Zpracování v OBS** | Scéna pro každý zdroj, statická scéna s informační grafikou a společná textová lišta ve všech scénách. |
| **Režisérské rozhraní** | Seznam zdrojů, živé náhledy, přepínání scén a informace o tom, co je právě ve vysílání. Umí přidávat a mazat zdroje (scény), generovat pokyny pro řečníky a měnit text lišty. |
| **Distribuce** | RTMP do nginx, FFmpeg transkóduje do 3 kvalit (1080p / 720p / 480p) a nginx z nich udělá adaptivní HLS. |
| **Divácká stránka** | Video.js přehrávač s automatickým i ručním výběrem kvality. Je responzivní a dokud se nevysílá, ukazuje hlášku „čekáme na zahájení vysílání“. |
| **Failover** | Výpadek vysílaného zdroje se automaticky detekuje a zobrazí režisérovi. Když se zdroj do **15 s** neobnoví, program se sám přepne na informační grafiku, i když režisér nemá aplikaci otevřenou. |
| **Bezpečnost** | HTTPS (self-signed), heslem chráněné obs-websocket, šifrované SRT, RTMP publish povolený jen z localhostu. |

---

## Architektura

### Celkový pohled

```mermaid
flowchart LR
    subgraph REMOTE["Vzdálení řečníci"]
        S1["Zdroj src-01<br/>OBS / FFmpeg"]
        S2["Zdroj src-02<br/>OBS / FFmpeg"]
        S3["Zdroj src-03<br/>OBS / FFmpeg"]
    end

    subgraph CENTRAL["Centrální stroj"]
        direction TB
        OBS["OBS Studio<br/>scény + lišta<br/>obs-websocket :4455"]
        BE["Backend režie<br/>Node.js :3000<br/>• správa zdrojů<br/>• náhledy<br/>• watchdog / failover"]

        subgraph NGINX["nginx + nginx-rtmp-module"]
            RTMP_IN["RTMP app <b>program</b><br/>:1935 (jen localhost)"]
            FF["FFmpeg<br/>exec_push<br/>3× transkódování"]
            RTMP_HLS["RTMP app <b>hls</b><br/>segmentace + master playlist"]
            HTTPS["HTTPS :443<br/>/ · /director · /hls · /api"]
        end
    end

    subgraph CLIENTS["Klienti"]
        DIR["Režisér<br/>prohlížeč"]
        VIEW["Diváci<br/>prohlížeč / mobil"]
    end

    S1 -- "SRT :9001<br/>AES" --> OBS
    S2 -- "SRT :9002<br/>AES" --> OBS
    S3 -- "SRT :9003<br/>AES" --> OBS

    OBS -- "RTMP program/live" --> RTMP_IN
    RTMP_IN --> FF
    FF -- "live_1080p<br/>live_720p<br/>live_480p" --> RTMP_HLS
    RTMP_HLS -- "*.m3u8 + *.ts" --> HTTPS

    BE <-- "WebSocket v5<br/>(heslo)" --> OBS
    HTTPS -- "proxy /api, /ws" --> BE

    DIR <-- "HTTPS + WSS" --> HTTPS
    VIEW <-- "HTTPS (HLS)" --> HTTPS
```

---

## Komponenty podrobně

### 1. Vzdálené zdroje (řečníci)

Řečník pošle obraz a zvuk z **OBS Studia** nebo **FFmpeg** jako SRT *caller* na přidělený port centrálního stroje.

- **ID zdroje** (`src-01`, `src-02`, …) se posílá jako `streamid` a v OBS i v režii identifikuje scénu.
- **Port** je pro každý zdroj vlastní (rozsah `9001–9010/UDP`).
- **Passphrase** je unikátní pro každého řečníka a zapíná AES šifrování (`pbkeylen=32` → AES-256).

### 2. Centrální OBS Studio

OBS je „střižna“. Každý vzdálený zdroj je v něm **Media Source** (`ffmpeg_source`) v režimu **SRT listener** na svém portu:

```
srt://0.0.0.0:9001?mode=listener&passphrase=<klíč>&pbkeylen=32&latency=200000
```

**Konvence pojmenování** (backend se na ni spoléhá, neměnit ručně):

| Objekt v OBS | Název | Popis |
|---|---|---|
| Scéna zdroje | `SRC • src-01` | Obsahuje media source + vnořenou lištu |
| Media source | `SRT • src-01` | SRT listener daného zdroje |
| Informační scéna | `INFO • Grafika` | Statická grafika (logo, „za chvíli pokračujeme“) + lišta. Cíl failoveru. |
| Lišta (vnořená scéna) | `_Lišta` | Pozadí + textový zdroj. Vložená do **všech** scén, takže změna textu se projeví všude naráz. |
| Text lišty | `Lišta • Text` | Text (FreeType 2 / GDI+), mění ho backend přes `SetInputSettings` |

**obs-websocket** (součást OBS ≥ 28) běží na `127.0.0.1:4455` s povinným heslem.

**Výstup:** *Nastavení → Stream → Vlastní…*
- Server: `rtmp://127.0.0.1:1935/program`
- Klíč streamu: `live`

### 3. nginx + nginx-rtmp-module

nginx hraje tři role:

1. **RTMP ingest (`application program`)** přijme program z OBS. Publish je povolený jen z `127.0.0.1` a přehrávání je zakázané.
2. **Transkódování (`exec_push`)** spustí FFmpeg, který z jednoho vstupu vyrobí 3 varianty a pošle je zpět do `application hls`.
3. **HLS + HTTPS (`application hls` + `http`)** segmentuje varianty, vytvoří master playlist a servíruje web.


**Výsledné HLS:**

```
https://<host>/hls/live.m3u8              ← master playlist (výběr kvality)
https://<host>/hls/live_1080p/index.m3u8
https://<host>/hls/live_720p/index.m3u8
https://<host>/hls/live_480p/index.m3u8
```

---

## Zabezpečení

| Vrstva | Opatření |
|---|---|
| **SRT** | Každý zdroj má vlastní port a vlastní náhodnou passphrase (AES-256, `pbkeylen=32`). Bez klíče se spojení nenaváže a data nejdou dešifrovat. |
| **obs-websocket** | Povinné heslo, poslouchá jen na `127.0.0.1`. Heslo zná jen backend (`.env`), nikdy prohlížeč. |
| **RTMP** | `allow publish 127.0.0.1` v obou aplikacích, `deny play all`, takže zvenku do nginx nikdo nepublikuje ani si nestáhne surový program. |
| **Web** | HTTPS se self-signed certifikátem, HTTP :80 jen přesměrovává na :443. |
| **Režie** | `/director/` a `/api` jsou za HTTP Basic Auth (`nginx/conf/.htpasswd`). Backend poslouchá jen na localhostu. |
| **Tajemství** | `.env`, `data/sources.json` a certifikáty jsou v `.gitignore`. V repu je jen `.env.example`. |

---

## Porty a adresy

| Port | Protokol | Služba | Dostupnost |
|---|---|---|---|
| `443` | TCP / HTTPS | nginx: web, HLS, proxy na backend | veřejně |
| `80` | TCP / HTTP | redirect na HTTPS | veřejně |
| `9001–9010` | **UDP** / SRT | listenery v OBS (1 port = 1 zdroj) | veřejně (pro řečníky) |
| `1935` | TCP / RTMP | nginx-rtmp (`program`, `hls`) | jen localhost |
| `4455` | TCP / WS | obs-websocket | jen localhost |
| `3000` | TCP / HTTP+WS | backend režie | jen localhost |

| URL | Co tam je |
|---|---|
| `https://<host>/` | Divácká stránka |
| `https://<host>/director/` | Režisérské rozhraní |
| `https://<host>/hls/live.m3u8` | Master HLS playlist |

---

## Tým a rozdělení práce

| Člen | Hlavní části |
|---|---|
| Simon Veselý (vedoucí) | Nginx |
| Jan Ručka | OBS |
| David Osička | Node Web |
