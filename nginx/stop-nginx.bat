@ECHO OFF
REM MDS Live Studio - zastavi nginx spusteny pres start-nginx.bat.
cd /d "%~dp0"
ECHO Stopping Nginx server....
nginx.exe -s stop
