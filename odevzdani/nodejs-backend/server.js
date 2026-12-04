// MDS Live Studio – backend režie (Node.js).
// Ovládá OBS přes obs-websocket (scény řečníků, program, lišta, náhledy), hlídá výpadky
// řečníků a po 15 s bez signálu přepne na scénu INFO, spouští FFmpeg pro HLS ve 3 kvalitách.
// Zdroje jsou scény srcN přímo v OBS, backend si nic neukládá.
// Spuštění: npm install && node server.js  (poslouchá na 127.0.0.1:3000, ven přes nginx /api/)
import express from 'express';
import OBSWebSocket from 'obs-websocket-js';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';

const OBS_PASSWORD = 'heslo1234';
const PUBLIC_IP = '192.168.1.50';
const INFO = 'INFO';
const TICKER = 'Lista';
const FIRST_PORT = 9000;
const FAILOVER_MS = 15000;

// restart_on_activate: false – jinak OBS při přepnutí scény zavře SRT spojení řečníka
const SRT_SETTINGS = {
  is_local_file: false, input_format: 'mpegts', reconnect_delay_sec: 1,
  close_when_inactive: false, restart_on_activate: false,
};

const obs = new OBSWebSocket();
let downSince = null;
let ffmpeg = null;

const isSource = (name) => /^src\d+$/.test(name);

async function sourceScenes() {
  const { scenes } = await obs.call('GetSceneList');
  return scenes.map((s) => s.sceneName).filter(isSource)
    .sort((a, b) => a.slice(3) - b.slice(3));
}

async function srtInput(scene) {
  const { sceneItems } = await obs.call('GetSceneItemList', { sceneName: scene });
  return sceneItems.find((i) => i.inputKind === 'ffmpeg_source')?.sourceName;
}

async function tickerInput() {
  const { sceneItems } = await obs.call('GetSceneItemList', { sceneName: TICKER });
  return sceneItems.find((i) => i.inputKind?.startsWith('text_'))?.sourceName;
}

async function ensureTicker(scene) {
  const { sceneItems } = await obs.call('GetSceneItemList', { sceneName: scene });
  if (!sceneItems.some((i) => i.sourceName === TICKER)) {
    await obs.call('CreateSceneItem', { sceneName: scene, sourceName: TICKER });
  }
}

const LIVE_WINDOW_MS = 3000;
const live = new Map();
const lastCursor = new Map();
const lastMove = new Map();

// Signál = posunul se čas přehrávání (mediaCursor) za poslední 3 s.
// Stav PLAYING nestačí, SRT listener ho hlásí i po odpojení řečníka.
async function checkLive(input) {
  const s = await obs.call('GetMediaInputStatus', { inputName: input }).catch(() => ({}));
  const playing = s.mediaState === 'OBS_MEDIA_STATE_PLAYING' && s.mediaCursor > 0;
  if (playing && s.mediaCursor !== lastCursor.get(input)) lastMove.set(input, Date.now());
  lastCursor.set(input, s.mediaCursor);
  return playing && Date.now() - (lastMove.get(input) ?? 0) < LIVE_WINDOW_MS;
}

// Port a klíč zdroje se čtou z SRT URL jeho Media Source v OBS.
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

// Po připojení k OBS: lišta do všech scén a SRT zdroje bez restartu při aktivaci.
async function prepareObs() {
  for (const scene of [INFO, ...(await sourceScenes())]) {
    await ensureTicker(scene).catch((e) => console.warn(`Lišta do ${scene}: ${e.message}`));
  }
  for (const id of await sourceScenes()) {
    const input = await srtInput(id);
    if (input) await obs.call('SetInputSettings', { inputName: input, inputSettings: { restart_on_activate: false, close_when_inactive: false } });
  }
}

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

// Failover: vysílaný zdroj bez signálu 15 s => program INFO (běží i se zavřenou režií).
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

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: false }));

// Express 4 nechytá chyby z async handlerů, bez obalu by server spadl.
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

// Nový zdroj srcN: SRT listener na portu 9000+N s náhodným klíčem (AES-256).
app.post('/api/add', h(async (req, res) => {
  const used = (await sourceScenes()).map((s) => Number(s.slice(3)));
  let n = 1;
  while (used.includes(n)) n++;
  const id = `src${n}`;
  const key = randomBytes(12).toString('hex');

  await obs.call('RemoveInput', { inputName: `${id} SRT` }).catch(() => {});
  await obs.call('CreateScene', { sceneName: id });
  const { sceneItemId } = await obs.call('CreateInput', {
    sceneName: id, inputName: `${id} SRT`, inputKind: 'ffmpeg_source',
    inputSettings: { ...SRT_SETTINGS, input: `srt://0.0.0.0:${FIRST_PORT + n}?mode=listener&passphrase=${key}&pbkeylen=32` },
  });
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
  if (program === id) await obs.call('SetCurrentProgramScene', { sceneName: INFO });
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

app.get('/api/shot/:scene', h(async (req, res) => {
  const { imageData } = await obs.call('GetSourceScreenshot',
    { sourceName: req.params.scene, imageFormat: 'jpg', imageCompressionQuality: 60,
      imageWidth: Math.min(Number(req.query.w) || 320, 960) });
  res.type('jpg').send(Buffer.from(imageData.split(',')[1], 'base64'));
}));

const variant = (height, kbps) => [
  '-map', '0:v', '-map', '0:a', '-vf', `scale=-2:${height}`, '-r', '30',
  '-c:v', 'libx264', '-preset', 'veryfast', '-b:v', `${kbps}k`, '-g', '60',
  '-c:a', 'aac', '-f', 'flv', `rtmp://127.0.0.1/hls/live_${height}p`,
];

let onAir = false;

// FFmpeg: program z nginx -> 3 kvality zpět do nginx (HLS). Při pádu během vysílání restart za 2 s.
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

// Callbacky z nginx-rtmp (on_publish / on_publish_done), když OBS začne a přestane vysílat.
app.post('/rtmp/start', (req, res) => {
  res.sendStatus(200);
  onAir = true;
  setTimeout(() => {
    startTranscoder();
    console.log('Vysílání běží, FFmpeg transkóduje');
  }, 500);
});

app.post('/rtmp/stop', (req, res) => {
  res.sendStatus(200);
  onAir = false;
  const p = ffmpeg;
  ffmpeg = null;
  p?.stdin.write('q');
  setTimeout(() => rmSync(new URL('../nginx/temp/hls/live.m3u8', import.meta.url), { force: true }), 3000);
  console.log('Vysílání skončilo');
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { ffmpeg?.kill(); process.exit(0); });
}

app.listen(3000, '127.0.0.1', () => console.log('API běží – režie: https://localhost/director.html'));
