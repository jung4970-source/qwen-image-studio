@echo off
chcp 65001 >nul
echo [Qwen-Image Studio] Cloudflare 터널 및 Docker(Web + GPU)를 종료합니다...
taskkill /F /IM cloudflared.exe >nul 2>&1
docker compose -f "%~dp0docker-compose.yml" --profile gpu stop
echo 모든 서비스가 중지되었습니다. (GPU VRAM 해제 완료)
timeout /t 3 >nul
