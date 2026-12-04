@ECHO OFF
REM MDS Live Studio - spusti nginx s konfiguraci projektu na Windows (backend musi bezet drive nez OBS vysila).
cd /d "%~dp0"
if not exist logs mkdir logs
if not exist temp\hls mkdir temp\hls
nginx.exe -t || (PAUSE & EXIT /B 1)
start "nginx" nginx.exe
ECHO nginx bezi: https://localhost  (zastaveni: stop-nginx.bat)
