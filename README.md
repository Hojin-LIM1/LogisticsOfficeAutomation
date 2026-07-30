# Logistics Office Automation

<p align="center">
  <img src="./docs/assets/readme-hero.svg" width="100%" alt="Logistics Office Automation — 수기 출퇴근부와 CAPS 기록을 교차검증해 월별 Excel을 생성하는 현장 자동화 도구" />
</p>

<div align="center">

**수기 출퇴근부 · CAPS 출입기록 · 월별 Excel을 한 번에 교차검증**

현장 작업자가 사진과 엑셀 파일을 넣으면 검수 가능한 OCR 결과와<br/>
양식이 보존된 누적 출근부·CAPS 보고서를 생성합니다.

[![Version](https://img.shields.io/badge/version-0.2.0-0f766e?style=flat-square)](./RELEASE_REPORT_SECURITY_V2.md)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square&logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-19-087EA4?style=flat-square&logo=react&logoColor=white)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-F38020?style=flat-square&logo=cloudflare&logoColor=white)
![Tests](https://img.shields.io/badge/tests-68%20passing-22c55e?style=flat-square)
![Security](https://img.shields.io/badge/security-v2-0f766e?style=flat-square&logo=cloudflare&logoColor=white)

[빠른 시작](#-빠른-시작) ·
[업무 흐름](#-업무-흐름) ·
[주요 기능](#-주요-기능) ·
[보안](#-보안-설계) ·
[운영 문서](#-운영-문서)

</div>

> [!IMPORTANT]
> 이 프로젝트의 운영 기준은 **수기 출퇴근부·CAPS 자동화 최종 운영 정책 v1.0**입니다.<br/>
> 실제 근무 판정은 수기 기록을 우선하되, 수기에 없고 CAPS에만 있는 인원도 실근무 후보로 검증합니다.

## ☝️ 프로젝트 소개

물류센터에서 매일 반복되는 출퇴근 대조와 월별 엑셀 누적 작업을 브라우저에서 처리하는
현장용 자동화 도구입니다.

- 사진 속 수기 출퇴근표를 OCR로 읽고 작업자가 직접 검수합니다.
- CAPS 출입기록에서 이름별 최초 출근과 최종 퇴근을 집계합니다.
- 두 자료를 교차검증하고 기존 월별 출근부·CAPS 양식을 보존해 다음 시트를 만듭니다.
- 입력 파일을 서버에 저장하지 않으며, 결과는 작업자 PC로 바로 내려받습니다.

## 🔄 업무 흐름

```mermaid
flowchart LR
    A["수기 출퇴근부<br/>사진 · JSON · Excel"] --> B["OCR 인식 및<br/>작업자 검수"]
    C["CAPS 원본<br/>XLS · XLSX"] --> D["근무일 필터<br/>최초·최종 집계"]
    B --> E["이름·시간·근무 여부<br/>교차검증"]
    D --> E
    F["월별 출근부<br/>누적본"] --> G["MMDD 시트 추가"]
    H["월별 CAPS<br/>누적본"] --> I["MMDD · 원본 · 검증<br/>시트 추가"]
    E --> G
    E --> I
    E --> J["OCR 중간결과<br/>최소 실행로그"]
```

### 입력과 출력

| 구분 | 파일 | 설명 |
| --- | --- | --- |
| 입력 1 | 수기 사진 / 검수 JSON / 구조화 Excel | 출퇴근 시간과 현장 근무 명단 |
| 입력 2 | `YYYYMMDD`가 포함된 CAPS 원본 | 출입장치 기록 |
| 입력 3 | 최신 월별 출근부 누적본 | 새 `MMDD` 시트를 추가할 원본 |
| 입력 4 | 최신 월별 CAPS 누적본 | 날짜·CAPS 원본·검증 시트를 추가할 원본 |
| 출력 1 | 출근부 누적 완성본 | `출근부찐` 바로 뒤에 근무일 시트 추가 |
| 출력 2 | CAPS 누적 완성본 | 근무일·원본·검증리포트 시트 추가 |
| 출력 3 | OCR 중간결과 JSON | 재검수 가능한 구조화 데이터 |
| 출력 4 | 실행로그 TXT | 작업자 개인정보를 남기지 않는 최소 로그 |

## ✨ 주요 기능

| 📷 OCR와 검수 | 📊 출퇴근 교차검증 |
| --- | --- |
| 브라우저 내부 한국어 OCR | 수기·CAPS 이름과 시간 상호검증 |
| Google Vision·NAVER CLOVA 선택 연동 | 수기 우선 정책과 CAPS 단독 인원 검증 |
| 관리자·주간·야간·석간·파트타임 영역 분리 | `+03:38`, `24:00` 등 익일 시간 처리 |
| 이름·소속·구분·시간·취소 여부 직접 수정 | 조출·연장·누락·시간 차이 자동 판정 |

| 🧾 Excel 양식 보존 | 🛡️ 안전한 실패 |
| --- | --- |
| 기존 시트 순서·수식·서식 최대한 유지 | 입력 형식·날짜·중복 이름 사전검사 |
| 인원 증가 시 합계 앞 데이터 행 자동 확장 | 복잡한 그림·필터·인쇄영역은 자동 중단 |
| XLOOKUP·INDEX/MATCH·값 확정 호환 모드 | ZIP 폭탄·매크로·ActiveX·OLE 차단 |
| 생성본과 정답본의 셀 단위 UAT 비교 | 해석 불가능한 시간은 누락시키지 않고 중단 |

<details>
<summary><b>운영 정책 세부 항목 보기</b></summary>

### 명단과 시간

- CAPS 시간이 있으면 CAPS를 사용하고, 누락된 출근·퇴근 필드만 수기 시간으로 보완합니다.
- 수기 명단에 없고 CAPS에만 있는 인원은 검증리포트에서 실근무 후보로 확인합니다.
- 이름 별칭을 정규화하고, 정규화 후 중복 이름이 생기면 오결합 방지를 위해 중단합니다.
- CAPS 원본 날짜 열이 있으면 사진의 근무일과 같은 행만 집계합니다.
- 비교 허용 오차는 0분·±5분·±10분 중 선택할 수 있습니다.

### 출력 양식

- 출근부 신규 시트는 `출근부찐` 바로 뒤에 배치합니다.
- CAPS 신규 날짜 시트는 기존 날짜 시트보다 앞에 배치합니다.
- CAPS 보고서·참조 시트의 이름은 `(유진)작업자명` 형식으로 통일합니다.
- 이름 강조색, 장비·파트타임 음영, 조출·연장 표기를 자동 적용합니다.
- Excel을 열 때 수식이 다시 계산되도록 통합문서를 설정합니다.

### OCR

- 로컬 OCR은 사진과 결과를 브라우저 메모리에서만 처리합니다.
- 클라우드 OCR은 작업자가 공급자와 전송 범위를 확인하고 동의한 경우에만 사용합니다.
- Google/NAVER에는 선택한 수기 사진만 전송하며 Excel·CAPS·결과 파일은 보내지 않습니다.
- 검토가 끝나지 않은 OCR 행은 자동화 입력으로 확정하지 않습니다.

</details>

## 🛡️ 보안 설계

Security v2는 업무 계산 로직 위에 인증·비용 보호·파일 방어 계층을 추가합니다.

```text
사용자 요청
   └─ Cloudflare Access JWT 검증
       └─ 승인 이메일·도메인 확인
           └─ 사용자별 OCR Rate Limit
               └─ 이미지·OOXML 사전검사
                   └─ 브라우저 메모리 처리 및 결과 다운로드
```

- Cloudflare Access RS256 JWT 서명·발급자·대상·만료 검증
- 승인 이메일 또는 회사 도메인 기반 접근 제어
- 인증 사용자별 클라우드 OCR 요청 제한
- CSP, 클릭재킹, MIME 스니핑과 불필요한 브라우저 기능 차단
- XLSX 압축률·예상 해제 크기·내부 파일 수 검사
- OOXML 매크로, ActiveX, 삽입 개체와 외부 연결 차단
- 개인정보를 제거한 최소 보안 감사 로그
- API 키는 브라우저가 아닌 Worker Secret에만 보관

운영 배포 전에는 반드시 [Security v2 운영 안내](./SECURITY_V2.md)를 확인하세요.

## ⚙️ 빠른 시작

### 요구 환경

- Node.js `22.13.0` 이상
- npm
- 최신 Edge 또는 Chrome

### 설치 및 실행

```bash
git clone https://github.com/Hojin-LIM1/LogisticsOfficeAutomation.git
cd LogisticsOfficeAutomation
npm install
npm run dev
```

브라우저에서 `http://localhost:3000`을 엽니다.

### 기본 명령

| 명령 | 용도 |
| --- | --- |
| `npm run dev` | 로컬 개발 서버 |
| `npm run build` | OCR 자산을 포함한 운영 빌드 |
| `npm start` | 빌드된 운영 서버 실행 |
| `npm test` | 빌드와 자동화 테스트 68개 실행 |
| `npm run lint` | ESLint 정적 검사 |
| `npm run demo` | 개인정보 없는 데모 파일 생성 |
| `npm run uat:compare -- ...` | 생성본과 정답본 비교 |

### 클라우드 OCR 설정

로컬 개발에서는 `.dev.vars.example`을 `.dev.vars`로 복사하고 사용할 공급자만 설정합니다.

```dotenv
# Google Vision
GOOGLE_VISION_API_KEY=

# NAVER CLOVA OCR
NAVER_OCR_INVOKE_URL=
NAVER_OCR_SECRET=
```

> [!WARNING]
> `.dev.vars`와 실제 API 키는 Git에 올리지 마세요. 운영 키는 Cloudflare Worker Secret으로 등록합니다.

## 🧑‍🏭 현장 작업자 사용법

1. `출퇴근현황 엑셀·사진` 칸에 수기출근부 사진을 넣습니다.
2. OCR 결과에서 이름·구간·출근·퇴근·비고를 확인하고 수정합니다.
3. `검토 완료 · 수기 파일로 적용`을 누릅니다.
4. CAPS 원본, 월별 출근부, 월별 CAPS 누적본을 차례로 넣습니다.
5. 사전검사 결과를 확인하고 완성본을 생성합니다.
6. 내려받은 두 Excel과 검증리포트를 확인합니다.

HTTPS 배포 후 Edge 또는 Chrome의 **바탕화면 앱 설치** 버튼을 누르면 일반 Windows
프로그램처럼 시작 메뉴와 바탕화면에서 실행할 수 있습니다.

## 🛠️ 기술 스택

| 영역 | 기술 | 선택 이유 |
| --- | --- | --- |
| Language | TypeScript 5.9 | 데이터 구조와 업무 규칙의 타입 안정성 |
| UI | React 19 · Next 호환 vinext | 브라우저 기반 현장 화면과 배포 빌드 |
| Excel Read | SheetJS `xlsx` 0.20.3 | XLS·XLSX 입력과 CAPS 원본 해석 |
| Excel Write | xlsx-populate · JSZip | 기존 양식 편집과 OOXML 안전검사 |
| OCR | Tesseract.js 7 | 외부 전송 없는 로컬 한국어 OCR |
| Cloud OCR | Google Vision · NAVER CLOVA | 선택형 정확도 보완 |
| Runtime | Cloudflare Workers | API 키를 숨기는 OCR 프록시와 접근 제어 |
| Test | Node.js Test Runner | 순수 로직·Excel·OCR·보안 회귀검사 |

## ✅ 검증

```bash
npm test
```

현재 자동화 테스트는 다음 영역의 **68개 시나리오**를 검사합니다.

- 날짜·시간·이름·직급 정규화와 CAPS 중복 집계
- 수기 우선·CAPS 보완·익일 시간·조출·연장 정책
- OCR 영역·행·시간 추출과 검수 JSON 변환
- 출근부·CAPS 누적본 생성과 500명 처리
- 수식 참조·시트 순서·자동 행 추가·Excel 호환 모드
- Access 인증·승인 사용자·Rate Limit·보안 응답 헤더
- XLSX 압축 폭탄·매크로·외부 연결 차단
- PWA·오프라인 자산과 운영 서버 렌더링

실파일 생성본과 정답본은 다음처럼 비교합니다.

```bash
npm run uat:compare -- "생성본.xlsx" "정답본.xlsx" "0714" "UAT_비교리포트.md"
```

## 🗂️ 프로젝트 구조

```text
app/
├─ AttendanceApp.tsx          # 파일 선택·OCR 검수·생성·다운로드 UI
└─ lib/attendance/
   ├─ core.ts                 # 날짜·시간·이름·집계·검증 순수 로직
   ├─ excel.ts                # Excel 읽기·양식 보존·시트 생성
   ├─ ocr.ts                  # 로컬 OCR·행 추출·검수 데이터 변환
   ├─ archive-safety.ts       # XLSX 압축·실행 개체 사전검사
   └─ template-safety.ts      # 복잡 OOXML 양식의 안전 중단
worker/
├─ index.ts                   # Worker 진입점
├─ cloud-ocr.ts               # Google·NAVER OCR 보안 프록시
└─ security.ts                # 인증·인가·Rate Limit·보안 헤더
tests/                        # 핵심·Excel·OCR·보안 회귀 테스트
scripts/                      # 데모·아이콘·UAT 비교·운영 실행 도구
```

## 📋 운영 전 체크리스트

- [ ] 실제 수기·CAPS 파일의 머리글과 행 위치 확인
- [ ] 병합셀·그림·수식·숨김 시트·인쇄영역 보존 확인
- [ ] 현장 Excel 버전의 `XLOOKUP` 지원 여부 확인
- [ ] `+03:38`, `24:00` 등 익일 시간 결과 확인
- [ ] 생성본과 정답본의 UAT 비교
- [ ] Excel 실제 인쇄 결과 육안 확인
- [ ] Cloudflare Access·허용 사용자·Rate Limit 설정
- [ ] OCR 키 제한·할당량·예산 알림 설정

## 📚 운영 문서

| 문서 | 내용 |
| --- | --- |
| [Security v2 운영 안내](./SECURITY_V2.md) | 인증·인가·Rate Limit·Secret·배포 설정 |
| [Security v2 릴리스 보고서](./RELEASE_REPORT_SECURITY_V2.md) | 변경 범위·검증 결과·잔여 운영 작업 |
| [.dev.vars.example](./.dev.vars.example) | 로컬 환경 변수 예시 |

---

<div align="center">

**Designed for safer, repeatable logistics-office operations.**

Made with care by [Hojin-LIM1](https://github.com/Hojin-LIM1)

</div>
