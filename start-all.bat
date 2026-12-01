@echo off
chcp 65001 >nul
echo [Qwen-Image Studio] Docker(Web + GPU) 및 Cloudflare 터널을 시작합니다...
docker compose -f "%~dp0docker-compose.yml" --profile gpu up -d
tasklist /FI "IMAGENAME eq cloudflared.exe" 2>nul | find /I "cloudflared.exe" >nul
if errorlevel 1 (
  start "" /B "C:\Program Files (x86)\cloudflared\cloudflared.exe" tunnel --config "%USERPROFILE%\.cloudflared\config.yml" run
)
echo 완료!
echo  - 로컬: http://localhost:8787
echo  - 외부: https://jig-project.xyz/make-image/
timeout /t 3 >nul
