# Qwen-Image 2.1 Uncensored Studio

로컬 **Docker (CUDA `stable-diffusion.cpp`)**, **Ollama (`qwen3:8b`)**, **FFmpeg**를 결합해 `qwen-image-2.1-uncensored` 기반 이미지·영상을 생성, 재생, 다운로드할 수 있는 웹 스튜디오입니다.

## 주요 기능
- **이미지 생성 / 편집**: `Qwen-Image-2.1 Turbo Uncensored` (8스텝, RTX 4060 8GB 추천) 및 `Standard Uncensored Q4_K_M` 지원, 참조 이미지 편집(Img2Img), Ollama 프롬프트 영문 변환·고도화.
- **영상 제작 (4가지 모드)**:
  1. **스토리보드 영상**: Ollama로 장면 분할 → Qwen-Image-2.1 키프레임 생성 → FFmpeg 모션·전환(xfade)·색보정 MP4 합성.
  2. **단일 이미지 모션**: 생성/업로드한 이미지에 Ken Burns, 줌인/줌아웃, 좌우 패닝, 호흡 모션을 적용해 MP4 변환.
  3. **갤러리 이미지 이어붙이기**: 여러 장의 이미지를 선택 순서대로 트랜지션 영상으로 합성.
  4. **외부 I2V 연동**: 설정에서 Wan 2.1 / LTX-Video / ComfyUI I2V 엔드포인트 연결 가능.
- **재생 및 다운로드**: HTTP 206 Range 스트리밍 기반 HTML5 비디오 플레이어(배속, 반복, 현재 프레임 PNG 캡처), 라이트박스 갤러리, PNG/MP4 원클릭 다운로드.
- **원클릭 모델 다운로더**: Hugging Face GGUF 가중치 파일 이어받기(Range Resume) 및 `models/active-preset.env` 자동 생성.

## 빠른 시작

### 1) 웹 스튜디오 실행
```bash
docker compose up -d --build
```
브라우저에서 `http://localhost:8787` 접속.

### 2) 모델 다운로드 (웹 UI)
1. 상단 **모델 · Docker 설정** 탭 이동
2. **Qwen-Image-2.1 Turbo Uncensored (RTX 4060 8GB 추천)** 프리셋의 **필수 모델 전체 다운로드** 클릭 (~10.2 GB, 이어받기 지원)

### 3) GPU 추론 서버 시작 (NVIDIA CUDA)
모델 다운로드 완료 후 아래 명령으로 GPU 서버를 시작합니다:
```bash
docker compose --profile gpu up -d
```
상단의 **GPU 배지**가 초록색(온라인)으로 바뀌면 실제 `qwen-image-2.1-uncensored` 생성을 바로 사용할 수 있습니다.
