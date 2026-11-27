#!/usr/bin/env python3
"""
Testovací řečníci pro MDS demo – 3 zdroje vyrobené přímo FFmpegem, posílané přes SRT.
Funguje na macOS, Windows i Linuxu (jen Python 3 + ffmpeg v PATH, žádné knihovny).

Spuštění (musí běžet OBS a node server.js):
    python recnici.py        (na Macu: python3 recnici.py)

Za běhu:  1 / 2 / 3 + Enter = vypnout/zapnout řečníka (test failoveru),  q = konec
Když spojení spadne samo (např. restart OBS), řečník se za 2 s připojí znovu.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.request

API = 'http://127.0.0.1:3000/api'  # server.js
HOST = '127.0.0.1'                  # kam posílat SRT (běží to na stejném PC jako OBS)

# (obraz, zvuk) – vše vestavěné ve FFmpegu (lavfi), žádné vlastní soubory
SOURCES = [
    ('testsrc2=size=1280x720:rate=30', 'sine=frequency=440'),     # barevný obrazec + čas
    ('smptehdbars=size=1280x720:rate=30', 'sine=frequency=880'),  # TV barevné pruhy
    ('life=size=320x180:rate=30:mold=10:ratio=0.1:death_color=#202060:life_color=#40ff80,'
     'scale=1280:720:flags=neighbor', 'anullsrc=r=48000:cl=stereo'),  # Hra života + ticho
]


def find_ffmpeg():
    """Najde ffmpeg, který umí SRT. Homebrew "ffmpeg" ho nemá, "ffmpeg-full" ano,
    jenže není v PATH (keg-only) – proto ho hledáme i na jeho pevných cestách."""
    candidates = [
        os.environ.get('FFMPEG'),                     # ruční volba: FFMPEG=/cesta/ffmpeg
        '/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg',   # Apple Silicon
        '/usr/local/opt/ffmpeg-full/bin/ffmpeg',      # Intel Mac
        shutil.which('ffmpeg'),                       # cokoliv v PATH (Windows build od Gyana SRT má)
    ]
    for path in filter(None, candidates):
        if not os.path.exists(path):
            continue
        out = subprocess.run([path, '-hide_banner', '-protocols'], capture_output=True, text=True).stdout
        if re.search(r'^\s*srt\s*$', out, re.M):
            return path
    sys.exit('CHYBA: Nenašel jsem ffmpeg s podporou SRT.\n'
             '  macOS:   brew install ffmpeg-full\n'
             '  Windows: winget install Gyan.FFmpeg\n'
             '  nebo nastav cestu: FFMPEG=/cesta/k/ffmpeg python3 recnici.py')


def api(path, post=False):
    req = urllib.request.Request(API + path, data=b'{}' if post else None,
                                 headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=5) as r:
        return json.load(r)


def get_urls():
    """Vezme SRT adresy (port + klíč) z režie; chybějící zdroje v režii založí."""
    try:
        state = api('/state')
        if not state.get('obs'):
            sys.exit('CHYBA: server.js běží, ale OBS není připojeno')
        while len(state['sources']) < len(SOURCES):
            api('/add', post=True)
            state = api('/state')
    except OSError:
        sys.exit('CHYBA: Nejde se připojit na server.js – spusť nejdřív: node server.js')
    # URL v režii obsahuje PUBLIC_IP pro vzdálené řečníky; lokálně posíláme na HOST
    return [re.sub(r'//[^:/]+:', f'//{HOST}:', s['url']) for s in state['sources'][:len(SOURCES)]]


def start(i, url):
    video, audio = SOURCES[i]
    return subprocess.Popen([
        FFMPEG, '-hide_banner', '-loglevel', 'fatal',   # výpadky hlásíme sami, ne 10 řádky chyb
        '-re',                                   # posílat v reálném čase, ne co nejrychleji
        '-f', 'lavfi', '-i', video,
        '-f', 'lavfi', '-i', audio,
        '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-b:v', '2500k',
        '-g', '60',                              # keyframe každé 2 s => OBS se rychle chytí
        '-pix_fmt', 'yuv420p', '-c:a', 'aac',
        '-f', 'mpegts', url,
    ], stdin=subprocess.DEVNULL)


FFMPEG = None


def main():
    global FFMPEG
    FFMPEG = find_ffmpeg()
    print(f'ffmpeg: {FFMPEG}')
    urls = get_urls()
    procs = [start(i, u) for i, u in enumerate(urls)]
    wanted = [True] * len(procs)  # má řečník vysílat? (vypíná jen uživatel klávesou)
    down = [False] * len(procs)   # už jsme výpadek ohlásili? (ať se hláška neopakuje)

    # Hlídač: spadlé spojení, které uživatel nevypnul => znovu připojit (jako OBS u řečníka)
    def watchdog():
        while True:
            time.sleep(2)
            for i, p in enumerate(procs):
                if wanted[i] and p.poll() is not None:
                    if not down[i]:
                        print(f'\n  řečník {i + 1}: spojení spadlo, připojuji znovu…')
                        down[i] = True
                    procs[i] = start(i, urls[i])
                    procs[i].started = time.time()
                elif down[i] and p.poll() is None and time.time() - getattr(p, 'started', 0) > 4:
                    print(f'\n  řečník {i + 1}: znovu připojen')  # žije déle než SRT timeout => spojeno
                    down[i] = False
    threading.Thread(target=watchdog, daemon=True).start()

    try:
        while True:
            time.sleep(4)  # SRT čeká na spojení ~3 s – ať je vypsaný stav skutečný
            for i, p in enumerate(procs):
                stav = 'VYSÍLÁ' if p.poll() is None else ('připojuji' if wanted[i] else 'vypnuto')
                print(f'  řečník {i + 1}: {stav:8} {urls[i].split("?")[0]}')
            cmd = input('1/2/3 = vypnout/zapnout, q = konec > ').strip().lower()
            if cmd == 'q':
                break
            if cmd in ('1', '2', '3'):
                i = int(cmd) - 1
                wanted[i] = not wanted[i]
                down[i] = False
                if wanted[i]:
                    procs[i] = start(i, urls[i])
                else:
                    procs[i].terminate()
                    procs[i].wait()
    except (KeyboardInterrupt, EOFError):
        pass
    finally:
        wanted[:] = [False] * len(procs)  # hlídač už nic nespouští
        for p in procs:
            if p.poll() is None:
                p.terminate()
        print('\nřečníci ukončeni')


if __name__ == '__main__':
    main()
