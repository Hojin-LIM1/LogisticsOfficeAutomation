# Logistics Office Automation · Security v2 작업 보고서

- 작업일: 2026-07-30
- 작업본: `C:\Users\rnjs7\Documents\Codex\2026-07-13\c-security-v2`
- 기준본: `C:\Users\rnjs7\Documents\Codex\2026-07-13\c`
- 기준본 처리: 코드 변경 없이 동결 유지
- v2 패키지 버전: `0.2.0`

## 결과

기존 출퇴근·CAPS·OCR·엑셀 작성 기능을 유지하면서 공개 운영을 위한 보안 경계를 추가했습니다.

## 추가된 기능

### 인증·인가

- Cloudflare Access RS256 JWT 서명 검증
- Access 공개키 자동 조회와 5분 메모리 캐시
- 발급자 `iss`, 대상 `aud`, 만료 `exp`, 시작 `nbf`, 발급 `iat`, 사용자 `sub` 검사
- 승인 이메일·이메일 도메인 서버 측 검사
- 인증 헤더 위조 방지: Access 모드에서는 OpenAI 사용자 헤더를 인증 근거로 사용하지 않음
- OpenAI/Sites 신뢰 디스패처용 별도 인증 모드
- 로컬 모드는 loopback 주소만 허용

### OCR 비용·남용 방지

- 인증 사용자별 `OCR_RATE_LIMITER` binding 연동
- 운영 모드에서 binding이 없으면 OCR 안전 중단
- 로컬 테스트용 분당 기본 10회 메모리 제한
- 제한 초과 시 `429`

### 웹 응답

- Content Security Policy
- HSTS
- 클릭재킹 방지
- MIME 스니핑 방지
- Referrer 제거
- 카메라·마이크·위치·결제·USB 권한 비활성화
- 같은 출처 리소스 정책
- 요청 추적 ID

### 개인정보 최소 감사

- API 경로, 상태, 처리 시간, 인증 모드와 요청 ID만 기록
- 사용자 식별값은 Secret salt로 해시
- salt가 없으면 사용자 구분값 자체를 남기지 않음
- 이름, 출퇴근 시간, OCR 원문, 이미지, 파일명과 Secret은 기록하지 않음

### 엑셀 업로드

- ZIP 중앙 디렉터리를 압축 해제 전에 직접 검사
- 내부 파일 수, 전체·개별 압축 해제 예상 크기 제한
- 비정상 압축률 제한
- 분할 ZIP, ZIP64, 암호화 항목과 경로 이동 차단
- VBA, ActiveX, OLE 삽입 개체 차단
- OOXML 외부 파일·웹 연결 차단
- 네임스페이스 접두사가 붙은 drawing 등 위험 태그 탐지

### 사용자 화면

- 설치형 앱과 브라우저 상단에 `보안 v2` 표시
- 애플리케이션 메타데이터와 PWA 이름을 보안 v2로 구분

## 주요 변경 파일

| 파일 | 변경 내용 |
|---|---|
| `worker/security.ts` | 인증, 승인 사용자, Rate Limit, 보안 헤더, 감사 로그 |
| `worker/index.ts` | 모든 요청 앞의 보안 경계 |
| `app/lib/attendance/archive-safety.ts` | OOXML 압축 구조 사전검사 |
| `app/lib/attendance/excel.ts` | 모든 입력 통합문서의 압축 안전검사 연결 |
| `app/lib/attendance/ocr.ts` | OCR 기준 엑셀의 압축 안전검사 연결 |
| `app/lib/attendance/template-safety.ts` | XML 접두사·외부 관계 탐지 |
| `app/chatgpt-auth.ts` | 인증 헤더 신뢰 전제 명시 |
| `tests/security.test.ts` | 인증·인가·Rate Limit·헤더 테스트 |
| `tests/archive-safety.test.ts` | 압축 폭탄·실행 개체·외부 연결 테스트 |
| `SECURITY_V2.md` | 운영 보안 설정과 배포 체크리스트 |

## 검증 결과

| 검사 | 결과 |
|---|---|
| TypeScript | 통과 |
| ESLint | 통과 |
| Vinext 운영 빌드 | 통과 |
| 자동 테스트 | 68개 전체 통과 |
| 기존 출퇴근 핵심 정책 | 통과 |
| 엑셀 통합 처리 | 통과 |
| OCR·익일 시간 | 통과 |
| PWA·운영 서버 | 통과 |
| Access JWT 위조·만료·다른 대상 차단 | 통과 |
| 승인 목록 외 사용자 차단 | 통과 |
| OCR Rate Limit | 통과 |
| 압축 폭탄·VBA·ActiveX·OLE 차단 | 통과 |
| OOXML 접두사·외부 연결 탐지 | 통과 |

## 배포하지 않은 이유

보안 v2 코드는 배포 가능한 상태로 빌드됐지만 다음 운영 식별값이 아직 제공되지 않아 공개 배포하지 않았습니다.

- Cloudflare Access 팀 도메인
- Access 애플리케이션 AUD
- 승인할 이메일 또는 회사 이메일 도메인
- Cloudflare 계정의 Rate Limit namespace/binding
- 실제 OCR Secret
- 감사 로그 해시 salt

이 값 없이 공개하면 인증 또는 비용 보호가 완성되지 않습니다. 코드 자체는 운영 주소에서 설정 누락을 감지하면 안전 중단합니다.

## 운영 전 남은 작업

1. 실제 운영 계정과 승인 이메일 정책 결정
2. Access로 Worker 전체 보호
3. Rate Limit binding 연결
4. OCR·감사 Secret 등록
5. 실제 운영 XLSX 파일 UAT
6. 인증 없음 `401`, 미승인 계정 `403`, 제한 초과 `429` 확인
7. 개인정보 없는 로그 확인

상세 설정은 `SECURITY_V2.md`를 따릅니다.
