#!/usr/bin/env python3
# MDS Live Studio – testovací řečníci: 3 zdroje vyrobené přímo FFmpegem (testovací obrazce),
# posílané šifrovaně přes SRT do OBS. Porty a klíče si vezme z režie, chybějící zdroje sám založí.
# Spuštění (musí běžet OBS a node server.js): python3 recnici.py  (Windows: python recnici.py)
# Za běhu: 1/2/3 + Enter = vypnout/zapnout řečníka (test failoveru), q = konec.
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.request

API = 'http://127.0.0.1:3000/api'
HOST = '127.0.0.1'

SOURCES = [
    ('testsrc2=size=1280x720:rate=30', 'sine=frequency=440'),
    ('smptehdbars=size=1280x720:rate=30', 'sine=frequency=880'),
    ('life=size=320x180:rate=30:mold=10:ratio=0.1:death_color=#202060:life_color=#40ff80,'
     'scale=1280:720:flags=neighbor', 'anullsrc=r=48000:cl=stereo'),
]


def find_ffmpeg():
    # Najde ffmpeg s podporou SRT; Homebrew "ffmpeg" ji nemá, "ffmpeg-full" ano (není v PATH).
    candidates = [
        os.environ.get('FFMPEG'),
        '/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg',
        '/usr/local/opt/ffmpeg-full/bin/ffmpeg',
        shutil.which('ffmpeg'),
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
    # SRT adresy z režie (chybějící zdroje založí), adresa serveru přepsaná na HOST.
    try:
        state = api('/state')
        if not state.get('obs'):
            sys.exit('CHYBA: server.js běží, ale OBS není připojeno')
        while len(state['sources']) < len(SOURCES):
            api('/add', post=True)
            state = api('/state')
    except OSError:
        sys.exit('CHYBA: Nejde se připojit na server.js – spusť nejdřív: node server.js')
    return [re.sub(r'//[^:/]+:', f'//{HOST}:', s['url']) for s in state['sources'][:len(SOURCES)]]


def start(i, url):
    video, audio = SOURCES[i]
    return subprocess.Popen([
        FFMPEG, '-hide_banner', '-loglevel', 'fatal',
        '-re',
        '-f', 'lavfi', '-i', video,
        '-f', 'lavfi', '-i', audio,
        '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-b:v', '2500k',
        '-g', '60',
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
    wanted = [True] * len(procs)
    down = [False] * len(procs)

    # Řečníka, kterému spadlo spojení a uživatel ho nevypnul, připojí znovu.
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
                    print(f'\n  řečník {i + 1}: znovu připojen')
                    down[i] = False
    threading.Thread(target=watchdog, daemon=True).start()

    try:
        while True:
            time.sleep(4)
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
        wanted[:] = [False] * len(procs)
        for p in procs:
            if p.poll() is None:
                p.terminate()
        print('\nřečníci ukončeni')


if __name__ == '__main__':
    main()
