# J.A.R.V.I.S.

Windows에서 실행하는 한국어 AI 작업 도우미입니다. Electron 대시보드에서 로컬 모델을 사용하거나, 필요한 경우 온라인 대화로 전환할 수 있습니다.

**4.5.0 소스 공개본**입니다. 실행 파일, 모델 가중치, 음성팩, API 키와 대화 기록은 포함하지 않습니다.

## 기능

- **로컬 대화** — WSL2의 [OpenJarvis](https://github.com/open-jarvis/OpenJarvis)와 Ollama를 이용합니다.
- **온라인 대화** — Codex와 Claude Code를 호출합니다. Live에서는 별도 Claude API 키를 사용하며 출력 한도에 도달하면 한 번 더 요청할 수 있습니다. 후속 요청도 청구될 수 있습니다.
- **데스크톱** — 시동 진단, 시스템 사용률, 음성 입출력, 폴더 바로가기, 작업 취소를 지원합니다.
- **개발 작업** — GitHub 저장소를 읽고 변경안을 검토합니다. 원격 작업에는 별도 인증과 승인이 필요합니다.

## 4.5.0 주요 변경

- 로컬 Auto 모드가 요청과 사용 가능한 모델을 바탕으로 대화 모델을 선택합니다.
- 작업 관리에서 응답 시간, 안전 조회의 진행 상태와 재개 여부, 저장한 문서를 확인할 수 있습니다.
- 프로젝트별로 대화와 기억을 분리합니다. 사용자가 선택한 폴더를 색인하고, 기존 로컬 BGE-M3를 확인할 수 있으면 임베딩을 함께 사용합니다.
- Live 사용량과 비용 추정치를 표시합니다. 실제 청구액은 제공자에서 확인하세요.

## 소스 구조

| 경로 | 용도 |
| --- | --- |
| `desktop/` | Electron 메인 프로세스, 렌더러, 도구, WSL 세션 관리 |
| `startup-ui/` | React·TypeScript 시동 화면과 빌드 스크립트 |
| `launcher.py` | WSL의 로컬 서비스 시작과 종료 |
| `qa/` | 자동 검사와 모의 대화 시험 |
| `Build-Jarvis.ps1` | Windows 앱 조립 |

## 개발 환경

Windows x64, PowerShell, Node.js 24, Microsoft Edge, WSL2 Ubuntu-24.04와 Python 3.12 기준입니다. 저장소 루트에서 다음 명령으로 UI를 빌드하고 자동 검사를 실행합니다.

```powershell
npm ci --prefix startup-ui
npm ci --prefix qa
npm run build --prefix startup-ui
node --test qa/*.test.cjs qa/media3.cjs
```

앱 전체를 실행하려면 다음 환경을 먼저 준비해야 합니다.

1. WSL2에 OpenJarvis와 Ollama를 설치하고 모델을 준비합니다. `launcher.py`의 기본 경로는 `/home/user/openjarvis-local`입니다. 실행 파일은 `src/.venv/bin/jarvis`와 `tools/ollama/bin/ollama`에 둡니다. 실행 전 경로, 모델 이름, 18743·18744 포트 사용 여부를 확인하세요.
2. Windows의 Electron 캐시에 `electron-v45.2.3-win32-x64.zip`이 필요합니다. 빌드 스크립트는 압축 파일의 SHA-256을 검증합니다.
3. 기존 Jarvis를 정상 종료하고 다음 명령을 실행합니다.

```powershell
.\Build-Jarvis.ps1
.\Jarvis\Jarvis.exe --quick-start
```

## 환경별 설정과 보안

- 이 버전은 개인 PC에 맞춰져 있습니다. GitHub 인증 대상은 `desktop/dev-git.cjs`와 `desktop/developer.cjs`에서 저장소 소유자 계정으로 고정돼 있습니다. 다른 계정에 맞출 때는 권한 검증과 테스트를 함께 검토하세요.
- 온라인 CLI, Ponytail 플러그인, Supertonic 음성 모델은 별도 설치 대상입니다. Ponytail은 설치 경로와 검증된 파일 해시가 일치할 때만 읽습니다.
- 키는 앱의 등록 창을 이용하세요. 개인 설정과 검사 결과가 담기는 `state/`, `evidence/`는 공개하지 마세요.
- 이 공개본은 기존 개발 환경을 기준으로 검증했습니다. 새 PC에 필요한 의존성과 모델을 자동 설치하지 않습니다.

## 외부 구성 요소

OpenJarvis와 Ollama는 별도로 실행합니다. 각 외부 도구와 모델의 이용 조건은 해당 프로젝트를 따릅니다. 생성된 CSS에 사용된 Tailwind CSS의 라이선스는 [TAILWIND-LICENSE.txt](TAILWIND-LICENSE.txt)에 있습니다.

## 공개 범위

원본 설치본의 개인 설정, 실행 기록, 로컬 전용 아이콘과 내부 작업 문서는 제외했습니다. 사용자 지정 창 아이콘을 쓰려면 사용 권한이 있는 `OpenJarvis.ico` 파일을 루트에 두세요. 이 저장소 자체에는 별도의 재사용 라이선스를 지정하지 않았습니다.
