@echo off
cd /d "%~dp0"
echo Iniciando el entorno local de Vercel...
start "" http://localhost:3000/control
npx vercel dev
pause
