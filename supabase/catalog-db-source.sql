-- 관리자 화면의 카드별 예외를 DB 정보로 옮깁니다. 기존 메모와 수정 이력을 보존합니다.
begin;
alter table public.yocard_catalog_limits add column if not exists value_krw_per_unit numeric check (value_krw_per_unit is null or value_krw_per_unit>0);
do $$
declare
  operator_id uuid; cid text; doc jsonb; original_doc jsonb; b jsonb; s jsonb;
  new_b jsonb; new_benefits jsonb; new_sections jsonb; new_notes text; line text; note_lines text[];
  revision integer; original_snapshot jsonb; mappings jsonb; voucher jsonb;
  current_order jsonb; expected_order jsonb; desired_order text[]; section_id text;
  idx integer; order_safe boolean;
begin
  select user_id into operator_id from public.yocard_catalog_admins order by created_at limit 1;
  if operator_id is null then raise exception '등록된 관리자가 없습니다'; end if;
  perform set_config('request.jwt.claim.sub',operator_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',operator_id,'role','authenticated')::text,true);
  foreach cid in array array['nori','hana','woori-point','starbucks-hyundai','samsung-happiness-v2'] loop
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('yocard-catalog:'||cid));
    doc := public.yocard_catalog_card(cid);
    if doc is null then raise exception '카드를 찾을 수 없습니다: %',cid; end if;
    if cid='samsung-happiness-v2' and not exists(select 1 from jsonb_array_elements(doc->'benefits') x where x->>'id'='samsung-happy-education') then
      raise exception '먼저 삼성 V2 의료·교육 분리 SQL을 실행해 주세요';
    end if;
    original_doc := doc;
    revision := (doc->'card'->>'revision')::integer;
    new_benefits := '[]'::jsonb;
    for b in select value from jsonb_array_elements(doc->'benefits') loop
      if b->>'id'='samsung-happy-voucher' then
        voucher := b;
        if b <> '{"id":"samsung-happy-voucher","card_id":"samsung-happiness-v2","display_name":"정부지원 국가바우처 · 이용 가능","reward_kind":"service","rule_type":"service","rate_percent":null,"reward_amount":null,"reward_unit":"ITEM","unit_amount":null,"min_spend_state":"unknown","min_spend":null,"min_amount_state":"unknown","min_amount":null,"channel":"any","payment_method":"","product_scope":"","notes":"임신·출산 진료비\n보육료·유아학비\n첫만남 이용권 등\n지원 대상·금액·사용처는 정부 정책과 바우처별 기준 적용","eligibility_rules":[],"membership_policy":{"status":"unknown","exceptions":{},"source":"현재 코드의 정책; 공식 재확인 전"},"rule_config":{"version":1},"review_status":"pending","review_note":"","sort_order":13,"targets":[]}'::jsonb or exists(select 1 from jsonb_array_elements(doc->'limits') l where l->'benefit_ids' ? 'samsung-happy-voucher') or exists(select 1 from jsonb_array_elements(doc->'relations') r where r->>'benefit_id'='samsung-happy-voucher' or r->>'related_id'='samsung-happy-voucher') then
          raise exception '국가바우처 항목에 별도 수정이 있어 자동 삭제를 중단했습니다';
        end if;
        continue;
      end if;
      new_b := b;
      if b->>'id'='hana-cgv-snack' and b->>'rule_type'='service' and not (b->'rule_config' ? 'service_text') then
        if b->>'display_name'='CGV · 팝콘 스몰세트 무료' then new_b:=jsonb_set(new_b,'{rule_config,service_text}','"팝콘 스몰세트 무료"'::jsonb,true);
        else raise exception 'CGV 혜택명이 예상과 달라 자동 변경을 중단했습니다'; end if;
      end if;
      if b->>'id'='woori-point-pay-info' and b->>'payment_method'='woori-point-pay' and not (b->'rule_config' ? 'payment_label') then
        if b->>'display_name'='네이버페이·카카오페이·PAYCO·SSGPAY · 3% 추가' then new_b:=jsonb_set(new_b,'{rule_config,payment_label}','"네이버페이·카카오페이·PAYCO·SSGPAY"'::jsonb,true);
        else raise exception '간편결제 정보가 예상과 달라 자동 변경을 중단했습니다'; end if;
      end if;
      if b->>'id'='samsung-happy-mart' and b->>'channel'='any' and not (b->'rule_config' ? 'channel_label') then new_b:=jsonb_set(new_b,'{rule_config,channel_label}','"온·오프라인"'::jsonb,true); end if;
      if b->>'id' in ('nori-kb-off','nori-kb-on') and b->>'payment_method'='kbpay' and not (b->'rule_config' ? 'relation_summary_text') then new_b:=jsonb_set(new_b,'{rule_config,relation_summary_text}','"일상 혜택과 중복 적용 가능"'::jsonb,true); end if;
      new_notes := b->>'notes';
      if b->>'id'='samsung-happy-care' then new_notes:=replace(new_notes,'병·의원·약국·산후조리원은 오프라인 일반 결제만 · 어린이집·유치원 정부지원금 이용금액 제외','병·의원·약국·산후조리원은 오프라인 일반 결제만'); end if;
      if b->>'id'='samsung-happy-education' then new_notes:=replace(new_notes,'학원은 오프라인 일반 결제만 · 어린이집·유치원 정부지원금 이용금액 제외',E'학원은 오프라인 일반 결제만\n어린이집·유치원 정부지원금 이용금액 제외'); end if;
      note_lines:=array[]::text[];
      for line in select unnest(string_to_array(new_notes,E'\n')) loop
        if b->>'id'='hana-cu' and line='T멤버십 CU 할인과 중복 적용 가능' then continue; end if;
        if b->>'id'='hana-fastfood' and line='롯데리아 T멤버십 지정 세트 할인과 함께 적용 가능 · T멤버십 할인 후 승인금액 기준 캐시백 예상' then continue; end if;
        if b->>'payment_method'='autopay' and line='자동납부 연결 건만 적용' then continue; end if;
        if b->>'id'='starbucks-hyundai-stars' and line='적립 한도 없음' and exists(select 1 from jsonb_array_elements(doc->'limits') l where l->>'state'='unlimited' and l->'benefit_ids' ? (b->>'id')) then continue; end if;
        if b->>'id'='starbucks-hyundai-stars' and b->>'rule_type'='accumulated' and (b->>'unit_amount')::numeric=30000 and (b->>'reward_amount')::numeric=1 and b->>'reward_unit'='STAR' and line='당월 이용금액 누적 30,000원마다 별 1개' then continue; end if;
        if b->>'id'='starbucks-hyundai-stars' and b->>'rule_type'='accumulated' and (b->>'unit_amount')::numeric=30000 and b->'rule_config'->>'carry_over'='true' and line='30,000원 미만 잔여금액은 다음 달로 이월' then continue; end if;
        if b->>'id'='woori-point-pay-info' and (b->>'rate_percent')::numeric=3 and line='기본·특별 적립률에 3% 추가' and exists(select 1 from jsonb_array_elements(doc->'relations') r where r->>'benefit_id'=b->>'id' and r->>'kind'='add') then continue; end if;
        if cid='samsung-happiness-v2' and line in ('쇼핑 혜택 통합 월 한도 4,000~16,000원','의료·교육·보육·주유 통합 월 한도 4,000~16,000원','생활요금·보험 통합 월 한도 4,000~16,000원','7% 할인 서비스 통합 월 한도 10,000~40,000원') and exists(select 1 from jsonb_array_elements(doc->'limits') l where l->>'scope'='shared' and l->'benefit_ids' ? (b->>'id')) then continue; end if;
        if b->>'id'='samsung-happy-care' and line='어린이집·유치원 정부지원금 이용금액 제외' and not exists(select 1 from jsonb_array_elements(b->'targets') t where t->>'effect'='include' and t->>'target_id' in ('daycare','kindergarten')) then continue; end if;
        if line=any(note_lines) and line in ('병·의원·약국·산후조리원은 오프라인 일반 결제만','학원은 오프라인 일반 결제만','어린이집·유치원 정부지원금 이용금액 제외') then continue; end if;
        note_lines:=array_append(note_lines,line);
      end loop;
      new_b:=jsonb_set(new_b,'{notes}',to_jsonb(array_to_string(note_lines,E'\n')));
      new_benefits:=new_benefits||jsonb_build_array(new_b);
    end loop;
    new_sections := '[]'::jsonb;
    for s in select value from jsonb_array_elements(doc->'sections') loop
      if s->'benefit_ids'='["samsung-happy-voucher"]'::jsonb then continue; end if;
      if s->'benefit_ids' ? 'samsung-happy-voucher' then raise exception '국가바우처가 다른 혜택과 묶여 있어 자동 삭제를 중단했습니다'; end if;
      new_sections:=new_sections||jsonb_build_array(s);
    end loop;
    if cid='hana' then
      expected_order:='{"hana-px":0,"hana-shop-easy":1,"hana-cu":2,"hana-cgv-snack":3,"hana-digital":4,"hana-transit":5,"hana-hotel":6,"hana-park":7,"hana-starbucks":8,"hana-restaurant":9,"hana-fastfood":10,"hana-shopping":11,"hana-test":12,"hana-book":13,"hana-rail":14,"hana-delivery-desire":15,"hana-taxi-desire":16}'::jsonb;
      desired_order:=array['hana-px','hana-shop-easy','hana-cu','hana-shopping','hana-restaurant','hana-starbucks','hana-fastfood','hana-cgv-snack','hana-delivery-desire','hana-digital','hana-hotel','hana-park','hana-test','hana-book','hana-taxi-desire','hana-transit','hana-rail'];
    elsif cid='samsung-happiness-v2' then
      expected_order:='{"samsung-happy-department":0,"samsung-happy-mart":1,"samsung-happy-online":2,"samsung-happy-daiso":3,"samsung-happy-fresh":4,"samsung-happy-care":5,"samsung-happy-education":5,"samsung-happy-book":6,"samsung-happy-gas":7,"samsung-happy-living":8,"samsung-happy-telecom":9,"samsung-happy-streaming":11,"samsung-happy-overseas":12,"samsung-happy-shinsegae":14}'::jsonb;
      desired_order:=array['samsung-happy-department','samsung-happy-mart','samsung-happy-online','samsung-happy-daiso','samsung-happy-fresh','samsung-happy-care','samsung-happy-education','samsung-happy-book','samsung-happy-gas','samsung-happy-living','samsung-happy-telecom','samsung-happy-streaming','samsung-happy-overseas','samsung-happy-shinsegae'];
    else expected_order:=null; desired_order:=null; end if;
    if desired_order is not null then
      order_safe:=true;
      for s in select value from jsonb_array_elements(new_sections) loop
        section_id:=split_part(s->>'id',':section:',2);
        if not (expected_order ? section_id) or (s->>'sort_order')::integer<>(expected_order->>section_id)::integer then order_safe:=false; exit; end if;
      end loop;
      if order_safe then
        select jsonb_agg(jsonb_set(section_row,'{sort_order}',to_jsonb(array_position(desired_order,split_part(section_row->>'id',':section:',2))*10)) order by ord) into new_sections from jsonb_array_elements(new_sections) with ordinality x(section_row,ord);
      end if;
    end if;
    if cid='woori-point' and doc->'card'->>'reward_medium'='모아포인트' then
      select jsonb_agg(case when limit_row->>'scope'='shared' and limit_row->>'unit'='POINT' and limit_row->'value_krw_per_unit'='null'::jsonb then jsonb_set(limit_row,'{value_krw_per_unit}','1'::jsonb) else limit_row end order by ord) into current_order from jsonb_array_elements(doc->'limits') with ordinality x(limit_row,ord);
      doc:=jsonb_set(doc,'{limits}',current_order);
    end if;
    doc:=jsonb_set(jsonb_set(doc,'{benefits}',new_benefits),'{sections}',new_sections);
    if voucher is not null then
      select source_snapshot into original_snapshot from public.yocard_catalog_cards where id=cid for update;
      select coalesce(jsonb_agg(m),'[]'::jsonb) into mappings from jsonb_array_elements(original_snapshot->'mappings') m where m->>'legacy_id'<>'samsung-happy-voucher';
      update public.yocard_catalog_cards set source_snapshot=jsonb_set(original_snapshot,'{mappings}',mappings) where id=cid;
      doc:=jsonb_set(doc,'{card,source_snapshot}',jsonb_set(original_snapshot,'{mappings}',mappings));
    end if;
    if doc is distinct from original_doc then perform public.yocard_catalog_save(doc,revision); end if;
    voucher:=null;
  end loop;
end $$;
commit;
