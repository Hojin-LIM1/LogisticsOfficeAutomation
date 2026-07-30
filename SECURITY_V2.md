# Logistics Office Automation · Security v2 운영 안내

## 적용된 보안

Security v2는 기존 출퇴근 업무 계산과 엑셀 출력 정책을 바꾸지 않고 다음 방어 계층을 추가합니다.

1. Cloudflare Access RS256 JWT 서명 검증
2. JWT 발급자, 대상 애플리케이션, 만료시간, 사용자 식별자 검증
3. 승인 이메일 또는 승인 이메일 도메인 검사
4. OpenAI/Sites 인증 사용자 헤더의 명시적 운영 모드 분리
5. loopback 주소만 허용하는 로컬 모드
6. 인증 사용자별 클라우드 OCR Rate Limit
7. CSP, 클릭재킹, MIME 스니핑, 브라우저 기능 제한 보안 헤더
8. API 요청별 임의 추적 ID
9. 개인정보를 제거한 최소 보안 감사 로그
10. XLSX 압축 해제 전 내부 파일 수, 압축 해제 예상 크기와 압축률 검사
11. OOXML 매크로, ActiveX, 삽입 개체와 외부 연결 차단
12. 네임스페이스 접두사가 붙은 OOXML 위험 태그 탐지

## 보안 실패 원칙

운영 주소에서는 인증이나 OCR 요청 제한 장치가 빠져 있으면 기능을 공개 상태로 실행하지 않고 중단합니다.

- Access 설정 누락: `503`
- 인증 토큰 누락·서명 오류·만료: `401`
- 승인 사용자 아님: `403`
- OCR 요청 횟수 초과: `429`
- 운영 Rate Limit binding 누락: `503`
- 압축 폭탄·매크로성 엑셀: 처리 전 중단

## 로컬 PC 실행

로컬 개발은 다음 주소만 허용합니다.

- `localhost`
- `127.0.0.1`
- `127.0.0.2`
- IPv6 loopback `::1`

`.dev.vars`에는 다음 값을 사용합니다.

```dotenv
SECURITY_AUTH_MODE=local
SECURITY_LOCAL_RATE_LIMIT_PER_MINUTE=10
```

`local` 모드로 설정한 상태에서 LAN IP나 공개 도메인으로 요청하면 `403`으로 거부합니다. 따라서 운영 배포에 로컬 설정을 그대로 사용할 수 없습니다.

## Cloudflare Access 운영

### 1. Access 애플리케이션

Worker 전체 주소를 Cloudflare Access로 보호하고 승인된 현장 작업자만 허용합니다. `Include Everyone` 또는 모든 이메일 허용 정책은 사용하지 않습니다.

권장 정책:

- 특정 작업자 이메일 목록 또는 회사 이메일 도메인
- 퇴사자·외부 계정 명시적 제외
- 필요하면 관리 기기 조건 추가
- 기본 거부

### 2. 운영 환경 변수

```dotenv
SECURITY_AUTH_MODE=access
ACCESS_TEAM_DOMAIN=https://your-team.cloudflareaccess.com
ACCESS_AUD=Cloudflare-Access-Application-AUD
SECURITY_ALLOWED_EMAILS=worker1@example.com,worker2@example.com
SECURITY_ALLOWED_EMAIL_DOMAINS=example.com
SECURITY_REQUIRE_RATE_LIMIT_BINDING=true
```

`SECURITY_ALLOWED_EMAILS`와 `SECURITY_ALLOWED_EMAIL_DOMAINS` 중 필요한 항목만 사용할 수 있습니다. 둘 다 비어 있으면 승인 정책 누락으로 간주해 `503`으로 중단합니다.

모든 Access 인증 사용자에게 열어야 하는 특별한 운영 환경에서만 다음 값을 명시할 수 있습니다.

```dotenv
SECURITY_ALLOW_ANY_AUTHENTICATED_USER=true
```

이 설정은 Access 정책이 잘못 구성됐을 때 방어 계층 하나가 줄어드므로 일반 운영에는 권장하지 않습니다.

### 3. OCR Rate Limit binding

Worker에 `OCR_RATE_LIMITER` 이름의 Cloudflare Rate Limiting binding을 연결합니다.

권장 시작값:

```json
{
  "name": "OCR_RATE_LIMITER",
  "namespace_id": "Cloudflare 계정에서 발급·관리할 고유 정수 ID",
  "simple": {
    "limit": 10,
    "period": 60
  }
}
```

코드는 사용자 JWT의 `sub` 값과 인증 모드를 조합한 키로 요청 횟수를 계산합니다. 공개 운영 모드에서 binding이 없으면 비용 보호가 없는 것으로 판단해 OCR 요청을 실행하지 않습니다.

## OpenAI/Sites 인증 모드

OpenAI/Sites 배포 플랫폼이 외부 요청의 사용자 헤더를 제거한 뒤 인증 사용자 정보를 주입하는 환경에서만 사용합니다.

```dotenv
SECURITY_AUTH_MODE=openai
SECURITY_ALLOWED_EMAILS=worker1@example.com
SECURITY_ALLOWED_EMAIL_DOMAINS=example.com
```

이 모드는 `oai-authenticated-user-email` 값을 읽지만 다음 조건이 필요합니다.

- 사이트 요청이 신뢰할 수 있는 배포 디스패처를 반드시 통과
- 사용자가 Worker 원본 주소로 직접 접근할 수 없음
- 서버 측 승인 이메일 검사 유지
- OCR Rate Limit binding 연결

Cloudflare Access 모드에서는 이 헤더를 인증 근거로 사용하지 않습니다.

## Secret

다음 값은 일반 환경 변수가 아니라 Secret으로 저장합니다.

```dotenv
GOOGLE_VISION_API_KEY=
NAVER_OCR_INVOKE_URL=
NAVER_OCR_SECRET=
AUDIT_LOG_SALT=
```

`AUDIT_LOG_SALT`는 사용자 식별자를 로그에서 되돌릴 수 없는 짧은 해시로 만드는 데 사용합니다. 설정하지 않으면 로그에는 사용자 구분값 자체를 기록하지 않고 `redacted`만 남깁니다.

Secret 원칙:

- Git, ZIP, 문서, 화면 코드에 실제 값 기록 금지
- 운영·개발 키 분리
- 제공자 API 사용량 한도와 비용 알림 설정
- 담당자 변경이나 노출 의심 시 즉시 교체

## 감사 로그

API 요청에 대해 다음 정보만 남깁니다.

- 임의 요청 ID
- 익명화된 사용자 식별값
- 인증 방식
- HTTP 방식과 API 경로
- 응답 상태
- 처리 시간

다음 정보는 로그에 남기지 않습니다.

- 작업자 이름
- 출퇴근 시간
- OCR 원문
- 이미지와 엑셀 내용
- 원본 파일명
- 사용자 전체 이메일
- Google·Naver Secret

## XLSX 업로드 제한

현재 안전 한도:

| 검사 | 한도 |
|---|---:|
| 업로드 파일 크기 | 25MB |
| OOXML 내부 파일 | 5,000개 |
| 중앙 디렉터리 | 10MB |
| 내부 파일 하나의 압축 해제 크기 | 64MB |
| 전체 압축 해제 예상 크기 | 128MB |
| 1MB 이상 내부 파일 압축률 | 200배 |

다음 항목은 자동 거부합니다.

- 분할 ZIP, ZIP64, 암호화된 ZIP 항목
- 경로 이동 문자열이 있는 내부 파일
- `vbaProject.bin`
- ActiveX
- OLE 삽입 개체
- 외부 파일·웹 관계

현장 운영 양식에 매크로나 외부 링크가 반드시 필요하면 이 제한을 끄기 전에 별도 격리 엔진과 악성코드 검사 정책을 설계해야 합니다.

## 보안 헤더

운영 모드에서 다음 정책을 적용합니다.

- `Content-Security-Policy`
- `Strict-Transport-Security`
- `X-Content-Type-Options: nosniff`
- `X-Frame-Options: DENY`
- `Referrer-Policy: no-referrer`
- `Permissions-Policy`
- `Cross-Origin-Resource-Policy: same-origin`
- `X-Permitted-Cross-Domain-Policies: none`
- `X-Request-ID`

Vinext의 현재 서버 렌더링과 PWA 호환성을 위해 CSP의 스크립트·스타일에 제한적인 inline 허용이 남아 있습니다. 향후 nonce 기반 CSP를 지원하면 이 예외를 제거하는 것이 다음 보안 개선 항목입니다.

## 배포 전 체크리스트

- [ ] Access Worker 전체 보호 활성화
- [ ] 특정 이메일 또는 회사 도메인만 허용
- [ ] `ACCESS_TEAM_DOMAIN` 설정
- [ ] `ACCESS_AUD` 설정
- [ ] 서버 측 승인 이메일·도메인 설정
- [ ] `OCR_RATE_LIMITER` binding 연결
- [ ] OCR Secret 등록
- [ ] `AUDIT_LOG_SALT` 등록
- [ ] 공개 Worker 원본 우회 주소 차단
- [ ] 인증 없는 요청이 `401`인지 확인
- [ ] 승인되지 않은 계정이 `403`인지 확인
- [ ] 11번째 분당 OCR 요청이 `429`인지 확인
- [ ] 실제 운영 XLSX가 압축 안전검사를 통과하는지 UAT
- [ ] 매크로·외부 링크 양식이 정책에 따라 차단되는지 확인
- [ ] 로그에 이름·OCR 원문·파일명이 없는지 확인
- [ ] API 키 사용량·비용 알림 설정

## 자동 검증

Security v2 작성 시 다음 검사가 통과했습니다.

- TypeScript 형식 검사
- ESLint
- Vinext 운영 빌드
- 기존 출퇴근·엑셀·OCR 회귀 테스트
- Access JWT·승인 사용자·Rate Limit 테스트
- XLSX 압축 폭탄·매크로·외부 연결 테스트
- 운영 서버와 PWA 자산 테스트
