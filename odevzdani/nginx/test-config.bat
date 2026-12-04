@ECHO OFF
REM MDS Live Studio - zkontroluje syntaxi nginx/conf/nginx.conf.
cd /d "%~dp0"
ECHO Testing the config
nginx.exe -t
PAUSE
