// MDS demo – backend (jen API): ovládá OBS přes obs-websocket, hlídá výpadky, spouští FFmpeg.
// Zdroje si NEpamatuje – jsou to scény "src1", "src2"… přímo v OBS a port + klíč čte z jejich
// Media Source. Restart backendu tak nic nerozbije a scény jde klidně vytvořit i ručně v OBS.
//
// Spuštění:  npm install   a pak   node server.js
// Režie:     https://localhost/director.html   (nginx přeposílá /api/ sem)
import express from 'express';
import OBSWebSocket from 'obs-websocket-js';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';

// ---------- nastavení ----------
const OBS_PASSWORD = 'heslo1234';  // OBS → Nástroje → Nastavení WebSocket serveru
const PUBLIC_IP = '192.168.1.50';  // IP tohoto PC – sem se připojují řečníci
const INFO = 'INFO';               // scéna s grafikou (cíl failoveru)
const TICKER = 'Lista';            // scéna s lištou (uvnitř textový zdroj) – vkládá se do všech scén
const FIRST_PORT = 9000;           // srcN poslouchá na portu 9000 + N
const FAILOVER_MS = 15000;

// Media Source jako SRT listener. restart_on_activate: false je nutné – jinak OBS při každém
// přepnutí na scénu listener zavře a řečníkovi spadne spojení.
const SRT_SETTINGS = {
  is_local_file: false, input_format: 'mpegts', reconnect_delay_sec: 1,
  close_when_inactive: false, restart_on_activate: false,
};

const obs = new OBSWebSocket();
let downSince = null; // od kdy je vysílaný zdroj bez signálu
let ffmpeg = null;

// ---------- pomocné funkce nad OBS ----------
const isSource = (name) => /^src\d+$/.test(name);

async function sourceScenes() {
  const { scenes } = await obs.call('GetSceneList');
  return scenes.map((s) => s.sceneName).filter(isSource)
    .sort((a, b) => a.slice(3) - b.slice(3));
}

// První položka typu Media Source ve scéně (jméno je jedno – funguje i pro ručně vytvořené)
async function srtInput(scene) {
  const { sceneItems } = await obs.call('GetSceneItemList', { sceneName: scene });
  return sceneItems.find((i) => i.inputKind === 'ffmpeg_source')?.sourceName;
}

// Textový zdroj uvnitř scény lišty (FreeType 2 na Macu, GDI+ na Windows)
async function tickerInput() {
  const { sceneItems } = await obs.call('GetSceneItemList', { sceneName: TICKER });
  return sceneItems.find((i) => i.inputKind?.startsWith('text_'))?.sourceName;
}

// Vloží scénu lišty navrch dané scény, pokud tam ještě není
async function ensureTicker(scene) {
  const { sceneItems } = await obs.call('GetSceneItemList', { sceneName: scene });
  if (!sceneItems.some((i) => i.sourceName === TICKER)) {
    await obs.call('CreateSceneItem', { sceneName: scene, sourceName: TICKER });
  }
}

// Má zdroj signál? Stav "PLAYING" nestačí: SRT listener v OBS po odpojení řečníka hlásí
// PLAYING dál (čeká na nové spojení), jen mu čas přehrávání (mediaCursor) spadne na 0
// a stojí. Živý zdroj = čas se posunul během posledních 3 s (tolerance pro vytížené OBS,
// které čas občas mezi dvěma měřeními neposune). Vzorkuje se jednou za sekundu ve smyčce níže.
const LIVE_WINDOW_MS = 3000;
const live = new Map();       // scéna srcN -> má signál?
const lastCursor = new Map(); // vstup -> mediaCursor z minulé kontroly
const lastMove = new Map();   // vstup -> kdy se čas naposledy posunul

async function checkLive(input) {
  const s = await obs.call('GetMediaInputStatus', { inputName: input }).catch(() => ({}));
  const playing = s.mediaState === 'OBS_MEDIA_STATE_PLAYING' && s.mediaCursor > 0;
  if (playing && s.mediaCursor !== lastCursor.get(input)) lastMove.set(input, Date.now());
  lastCursor.set(input, s.mediaCursor);
  return playing && Date.now() - (lastMove.get(input) ?? 0) < LIVE_WINDOW_MS;
}

// Zdroj = scéna srcN; port a klíč vyčteme z SRT URL jejího Media Source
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

// Po připojení: lišta do INFO a do všech srcN (i ručně vytvořených) + vypnout restart při aktivaci
async function prepareObs() {
  for (const scene of [INFO, ...(await sourceScenes())]) {
    await ensureTicker(scene).catch((e) => console.warn(`Lišta do ${scene}: ${e.message}`));
  }
  for (const id of await sourceScenes()) {
    const input = await srtInput(id);
    if (input) await obs.call('SetInputSettings', { inputName: input, inputSettings: { restart_on_activate: false, close_when_inactive: false } });
  }
}

// ---------- připojení k OBS (a znovupřipojení, když spadne) ----------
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

// ---------- hlídání signálu + failover: zdroj ve vysílání bez signálu 15 s => INFO ----------
// Běží v backendu, takže funguje i se zavřenou režií.
setInterval(async () => {
  try {
    if (!obs.identified) return;
    for (const id of await sourceScenes()) {
      const input = await srtInput(id);
      const now = input ? await checkLive(input) : false;
      if (live.has(id) && live.get(id) !== now) console.log(`${id}: ${now ? 'signál je' : 'bez signálu'}`);
      live.set(id, now);
    }
    const { currentProgramSceneName: program } = await obs.call('GetCurrentProgramScene');
    if (!isSource(program) || live.get(program)) return (downSince = null);
    downSince ??= Date.now();
    if (Date.now() - downSince > FAILOVER_MS) {
      await obs.call('SetCurrentProgramScene', { sceneName: INFO });
      console.log(`FAILOVER: ${program} je ${FAILOVER_MS / 1000} s bez signálu → ${INFO}`);
      downSince = null;
    }
  } catch {}
}, 1000);

// ---------- API pro režii ----------
const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: false })); // nginx-rtmp callbacky posílají formulář

// Express 4 nechytá chyby z async funkcí => bez tohohle by server spadl.
const h = (fn) => (req, res) => fn(req, res).catch((e) => res.status(500).json({ error: e.message }));

app.get('/api/state', h(async (req, res) => {
  if (!obs.identified) return res.json({ obs: false });
  const { currentProgramSceneName: program } = await obs.call('GetCurrentProgramScene');
  const sources = await Promise.all((await sourceScenes()).map(getSource));
  const ticker = await tickerInput().then((i) => i && obs.call('GetInputSettings', { inputName: i }))
    .then((r) => r?.inputSettings.text ?? '').catch(() => '');
  const failoverIn = downSince && Math.ceil((FAILOVER_MS - (Date.now() - downSince)) / 1000);
  res.json({ obs: true, program, info: INFO, sources, ticker, failoverIn, onAir });
}));

// Nový zdroj: první volné číslo N => scéna srcN, port 9000+N, náhodný klíč
app.post('/api/add', h(async (req, res) => {
  const used = (await sourceScenes()).map((s) => Number(s.slice(3)));
  let n = 1;
  while (used.includes(n)) n++;
  const id = `src${n}`;
  const key = randomBytes(12).toString('hex'); // 24 znaků, SRT chce 10–79

  await obs.call('RemoveInput', { inputName: `${id} SRT` }).catch(() => {}); // osiřelý vstup z dřívějška
  await obs.call('CreateScene', { sceneName: id });
  const { sceneItemId } = await obs.call('CreateInput', {
    sceneName: id, inputName: `${id} SRT`, inputKind: 'ffmpeg_source',
    // passphrase + pbkeylen=32 => šifrování AES-256, bez klíče se nikdo nepřipojí
    inputSettings: { ...SRT_SETTINGS, input: `srt://0.0.0.0:${FIRST_PORT + n}?mode=listener&passphrase=${key}&pbkeylen=32` },
  });
  // roztáhnout obraz na celé plátno (řečník může poslat 720p)
  const { baseWidth, baseHeight } = await obs.call('GetVideoSettings');
  await obs.call('SetSceneItemTransform', { sceneName: id, sceneItemId, sceneItemTransform:
    { boundsType: 'OBS_BOUNDS_SCALE_INNER', boundsWidth: baseWidth, boundsHeight: baseHeight } });
  await ensureTicker(id).catch(() => {});
  res.json(await getSource(id));
}));

app.post('/api/remove', h(async (req, res) => {
  const { id } = req.body;
  if (!isSource(id)) return res.status(400).json({ error: 'Neplatné ID' });
  const { currentProgramSceneName: program } = await obs.call('GetCurrentProgramScene');
  if (program === id) await obs.call('SetCurrentProgramScene', { sceneName: INFO }); // nemazat živou scénu
  const input = await srtInput(id).catch(() => null);
  await obs.call('RemoveScene', { sceneName: id });
  if (input) await obs.call('RemoveInput', { inputName: input }).catch(() => {});
  res.sendStatus(204);
}));

app.post('/api/program', h(async (req, res) => {
  await obs.call('SetCurrentProgramScene', { sceneName: req.body.scene });
  res.sendStatus(204);
}));

app.post('/api/ticker', h(async (req, res) => {
  const input = await tickerInput();
  if (!input) return res.status(500).json({ error: `Ve scéně ${TICKER} není textový zdroj` });
  await obs.call('SetInputSettings', { inputName: input, inputSettings: { text: req.body.text } });
  res.sendStatus(204);
}));

// Náhled scény jako JPEG – režie si ho stahuje každé 2 s (malý, ať OBS nezatěžuje)
app.get('/api/shot/:scene', h(async (req, res) => {
  const { imageData } = await obs.call('GetSourceScreenshot',
    { sourceName: req.params.scene, imageFormat: 'jpg', imageCompressionQuality: 60,
      imageWidth: Math.min(Number(req.query.w) || 320, 960) }); // ?w= pro velký PROGRAM monitor
  res.type('jpg').send(Buffer.from(imageData.split(',')[1], 'base64'));
}));

// ---------- transkódování: nginx zavolá, když OBS začne/přestane vysílat ----------
const variant = (height, kbps) => [
  '-map', '0:v', '-map', '0:a', '-vf', `scale=-2:${height}`, '-r', '30',
  '-c:v', 'libx264', '-preset', 'veryfast', '-b:v', `${kbps}k`, '-g', '60', // keyframe à 2 s = délka HLS segmentu
  '-c:a', 'aac', '-f', 'flv', `rtmp://127.0.0.1/hls/live_${height}p`,
];

let onAir = false; // vysílá OBS? (nastavuje nginx přes callbacky)

// Spustí FFmpeg; když za běhu vysílání spadne, za 2 s ho pustí znovu.
function startTranscoder() {
  const p = spawn('ffmpeg', ['-i', 'rtmp://127.0.0.1/program/live',
    ...variant(1080, 5000), ...variant(720, 2800), ...variant(480, 1200)], { stdio: ['pipe', 'ignore', 'ignore'] });
  p.stdin.on('error', () => {});
  p.on('exit', (code) => {
    if (ffmpeg !== p) return; // ukončený schválně (konec vysílání)
    ffmpeg = null;
    if (onAir) {
      console.log(`FFmpeg skončil (kód ${code}), spouštím znovu`);
      setTimeout(() => onAir && !ffmpeg && startTranscoder(), 2000);
    }
  });
  ffmpeg = p;
}

app.post('/rtmp/start', (req, res) => {
  res.sendStatus(200);
  onAir = true;
  // malé zpoždění: stream se v nginx zaregistruje až po naší odpovědi
  setTimeout(() => {
    startTranscoder();
    console.log('Vysílání běží, FFmpeg transkóduje');
  }, 500);
});

app.post('/rtmp/stop', (req, res) => {
  res.sendStatus(200);
  onAir = false;
  const p = ffmpeg;
  ffmpeg = null;            // před ukončením, ať exit handler nespouští znovu
  p?.stdin.write('q');      // "q" = korektní konec FFmpegu (funguje i na Windows)
  // smazat playlist => divák uvidí „čekáme na vysílání“
  setTimeout(() => rmSync(new URL('../nginx/temp/hls/live.m3u8', import.meta.url), { force: true }), 3000);
  console.log('Vysílání skončilo');
});

// Při ukončení backendu ukončit i FFmpeg – jinak by dál držel výstupní streamy v nginx
// a transkodér by se po dalším startu nemohl připojit.
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { ffmpeg?.kill(); process.exit(0); });
}

app.listen(3000, '127.0.0.1', () => console.log('API běží – režie: https://localhost/director.html'));
