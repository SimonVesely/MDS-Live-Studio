@echo off
REM Testovaci recnici pro MDS demo - 3 zdroje primo z FFmpegu, kazdy ve vlastnim okne PowerShellu.
REM Predpoklad: bezi OBS a "node server.js" (zdroje v rezii se zalozi samy).
REM Recnika vypnes zavrenim jeho okna - tim vyzkousis failover.
REM Kdyz spojeni spadne samo (restart OBS), recnik se za 2 s pripoji znovu.

REM Spolecne nastaveni kodovani (x264, keyframe po 2 s, SRT = MPEG-TS)
set ENC=-c:v libx264 -preset veryfast -tune zerolatency -b:v 2500k -g 60 -pix_fmt yuv420p -c:a aac -f mpegts

REM Zajisti, ze v rezii jsou aspon 3 zdroje
powershell -NoProfile -Command "$s=(irm http://127.0.0.1:3000/api/state).sources; for($i=$s.Count; $i -lt 3; $i++){ irm -Method Post http://127.0.0.1:3000/api/add | Out-Null }"
if errorlevel 1 (
  echo Nejde se pripojit na server.js - spust nejdriv: node server.js
  pause
  exit /b 1
)

call :recnik 1 "testsrc2=size=1280x720:rate=30" "sine=frequency=440"
call :recnik 2 "smptehdbars=size=1280x720:rate=30" "sine=frequency=880"
call :recnik 3 "life=size=320x180:rate=30:mold=10:ratio=0.1:death_color=#202060:life_color=#40ff80,scale=1280:720:flags=neighbor" "anullsrc=r=48000:cl=stereo"
exit /b

REM :recnik CISLO OBRAZ ZVUK - otevre nove okno PowerShellu, vezme z rezie URL (port+klic) a vysila
:recnik
start "Recnik %~1" powershell -NoExit -NoProfile -Command "$u = (irm http://127.0.0.1:3000/api/state).sources[%~1-1].url -replace '//[^:/]+:', '//127.0.0.1:'; Write-Host 'Recnik %~1 ->' $u; while ($true) { ffmpeg -hide_banner -loglevel fatal -re -f lavfi -i '%~2' -f lavfi -i '%~3' %ENC% $u; Write-Host 'Spojeni spadlo, pripojuji znovu...'; Start-Sleep 2 }"
exit /b
