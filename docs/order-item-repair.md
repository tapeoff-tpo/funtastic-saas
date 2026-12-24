# 주문 원본 품목 복구 미리보기 API

**현재 적용은 모든 요청에서 차단된다.** `POST /api/orders/repair-items`는 인증 및 `/orders` 수정 권한, 공유 워크스페이스, 주문 ID·마켓 주문번호·마켓 ID의 일치와 단일 품목을 확인하고 미리보기만 제공한다. 기존 주문 상세 PATCH와 수집 경로는 변경하지 않는다. 아래 값은 가상 데이터다.

```json
{
  "orderId": "00000000-0000-4000-8000-000000000002",
  "orderNumber": "fictional-1",
  "marketplaceId": "fixture",
  "itemId": "00000000-0000-4000-8000-000000000003",
  "productName": "fixture product",
  "optionText": "fixture option"
}
```

조건에 맞는 요청의 HTTP 200 응답 예시는 다음과 같다. 필드 이름은 변경 제안이며 실제 값이나 주소·수령인·원본 데이터는 응답하지 않는다.

```json
{
  "applied": false,
  "canApply": false,
  "previewToken": "<64자리 토큰>",
  "fields": ["productName", "optionText"],
  "evidence": {"localStatus": "new", "shipmentRecord": "none", "marketplaceState": "missing"},
  "reasons": ["CONCURRENT_COPY_GUARD_UNAVAILABLE", "MARKETPLACE_STATE_UNVERIFIED", "MARKETPLACE_STATUS_MISSING"]
}
```

같은 본문에 `"apply": true`와 미리보기 토큰을 넣어도 HTTP 409로 거부되며 재시도해도 데이터와 이력은 변경하지 않는다. 명확하지 않은 주문 또는 품목은 상세 개인정보를 노출하지 않고 HTTP 409로 거부한다. 존재하는 마켓 상태는 `stored_unverified`이고 빈 값은 `missing`으로 구분하지만 둘 다 외부의 현재 취소·출고 여부를 증명하지 않는다. 내부 상태나 송장 이력에 이미 출고 등의 근거가 있으면 해당 이유도 표시한다.

적용 차단 이유는 두 가지다. 첫째, 수집기 `saveOrderWithSplitRows`는 마켓 주문별 advisory lock을 쓰지만 `copyOrder`는 그 잠금을 사용하지 않고 원본을 조회한 다음 복사 주문을 별도로 삽입한다. 여러 다른 분할·가져오기 경로도 존재한다. 기존 주문 행 `FOR UPDATE`와 단독 직렬화 트랜잭션만으로는 다른 트랜잭션의 새 복사 행 삽입을 막을 수 없다. 모든 주문에 걸리는 테이블 잠금이나 관련 없는 기능 변경을 피하고자 적용을 차단했다.

둘째, 마켓 상태와 로컬 `new` 상태는 저장된 스냅샷이며 일부 수집기는 누락 상태를 기본값으로 채운다. 송장 행이 없다는 사실도 외부 마켓에서의 취소 또는 출고가 없음을 입증하지 않는다. 적용 기능을 다시 열려면 모든 복사·분할·수집 경로에서 참여하는 주문별 공통 잠금 및 트랜잭션 규약과 신뢰할 수 있는 최신 마켓 상태 증거를 설계하고, 쓰기와 감사 기록을 한 트랜잭션으로 검증해야 한다. 토큰은 그러한 증거가 아니며 입력한 정보의 진위도 확인하지 않는다.

격리 PostgreSQL의 가상 주문에서 기존 방식으로 직렬화 `FOR UPDATE` 조회 후 다른 일반 트랜잭션의 복사 삽입이 커밋되고, 첫 트랜잭션도 1건이라는 기존 스냅샷으로 업데이트 후 커밋되는 사례를 재현했다. 로컬 HTTP에서는 실제 가상 세션으로 미리보기 200, 읽기 전용 계정 403, 미인증 401, 동시 복사 중 적용 및 커밋 후 재시도 모두 409와 품목·감사 무변경을 확인했다. 별도의 가상 SQL 트랜잭션에서 품목 수정과 감사 삽입의 롤백도 확인했지만, 현재 API는 쓰기 경로가 없으므로 **API의 성공 적용 및 감사 원자성은 검증할 수 없었다.** 격리 스키마는 테스트용 최소 스키마이며 운영 스키마 전체와 동일하다는 뜻은 아니다.
