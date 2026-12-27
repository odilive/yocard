-- 삼성 V2의 의료·교육 혜택을 실제 DB에서 분리합니다.
-- 기존 관리자 수정, 한도 연결, 원본, 저장 이력을 보존합니다.
begin;
do $$
declare
  operator_id uuid;
  doc jsonb;
  original jsonb;
  medical jsonb;
  education jsonb;
  old_section jsonb;
  new_section jsonb;
  medical_targets jsonb;
  education_targets jsonb;
  benefits jsonb;
  limits jsonb;
  sections jsonb;
  revision integer;
  source_note text;
  common_text constant text := '병·의원·약국·산후조리원·학원은 오프라인 일반 결제만';
begin
  select user_id into operator_id from public.yocard_catalog_admins order by created_at limit 1;
  if operator_id is null then raise exception '등록된 카탈로그 관리자가 없습니다'; end if;
  perform set_config('request.jwt.claim.sub',operator_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',operator_id,'role','authenticated')::text,true);
  doc := public.yocard_catalog_card('samsung-happiness-v2');
  if doc is null then raise exception '삼성 V2 카드가 없습니다'; end if;
  if exists (select 1 from jsonb_array_elements(doc->'benefits') b where b->>'id'='samsung-happy-education') then
    raise notice '이미 분리되어 변경하지 않았습니다'; return;
  end if;
  select b into original from jsonb_array_elements(doc->'benefits') b where b->>'id'='samsung-happy-care';
  if original is null then raise exception '기존 의료·교육 혜택이 없습니다'; end if;
  if exists (select 1 from jsonb_array_elements(original->'targets') t where t->>'effect'='include' and t->>'target_id' not in ('hospital','pharmacy','postpartum-care','academy','workbook','daycare','kindergarten')) then
    raise exception '기존 대상이 변경되어 자동 분리를 중단했습니다. 현재 대상을 먼저 확인해 주세요';
  end if;
  if exists (select 1 from jsonb_array_elements(doc->'relations') r where r->>'benefit_id'='samsung-happy-care' or r->>'related_id'='samsung-happy-care') or exists (select 1 from jsonb_array_elements(doc->'limits') l where l->>'scope'='benefit' and l->'benefit_ids' ? 'samsung-happy-care') then
    raise exception '개별 한도 또는 혜택 관계가 변경되어 자동 분리를 중단했습니다';
  end if;
  select jsonb_agg(t) into medical_targets from jsonb_array_elements(original->'targets') t where t->>'effect'='exclude' or t->>'target_id' in ('hospital','pharmacy','postpartum-care');
  select jsonb_agg(t) into education_targets from jsonb_array_elements(original->'targets') t where t->>'effect'='exclude' or t->>'target_id' in ('academy','workbook','daycare','kindergarten');
  if not exists(select 1 from jsonb_array_elements(medical_targets) t where t->>'effect'='include') or not exists(select 1 from jsonb_array_elements(education_targets) t where t->>'effect'='include') then
    raise exception '분리할 의료 또는 교육 대상이 없습니다';
  end if;
  select s into old_section from jsonb_array_elements(doc->'sections') s where s->>'id'='samsung-happiness-v2:section:samsung-happy-care' and s->'benefit_ids'='["samsung-happy-care"]'::jsonb;
  if old_section is null then raise exception '기존 혜택 묶음이 변경되어 자동 분리를 중단했습니다'; end if;
  if exists(select 1 from jsonb_array_elements(doc->'sections') s where s->>'id'='samsung-happiness-v2:section:samsung-happy-education') then raise exception '새 혜택 묶음 ID가 이미 존재합니다'; end if;
  source_note := original->>'notes';
  medical := original || jsonb_build_object('targets',medical_targets,'review_status','pending',
    'notes',replace(source_note,common_text,'병·의원·약국·산후조리원은 오프라인 일반 결제만'));
  education := original || jsonb_build_object('id','samsung-happy-education','targets',education_targets,'review_status','pending',
    'notes',replace(source_note,common_text,'학원은 오프라인 일반 결제만'),
    'rule_config',(original->'rule_config')||jsonb_build_object('source_legacy_id','samsung-happy-care'));
  if original->>'display_name'='병·의원 · 약국 · 산후조리원 · 학원 · 학습지 · 어린이집 · 유치원 · 7%' then
    medical := medical || jsonb_build_object('display_name','병·의원 · 약국 · 산후조리원');
    education := education || jsonb_build_object('display_name','학원 · 학습지 · 어린이집 · 유치원');
  end if;
  select jsonb_agg(case when b->>'id'='samsung-happy-care' then medical else b end order by ord) into benefits from jsonb_array_elements(doc->'benefits') with ordinality as x(b,ord);
  benefits := benefits || jsonb_build_array(education);
  select jsonb_agg(case when l->'benefit_ids' ? 'samsung-happy-care' then jsonb_set(l,'{benefit_ids}',(l->'benefit_ids')||'"samsung-happy-education"'::jsonb) else l end order by ord) into limits from jsonb_array_elements(doc->'limits') with ordinality as x(l,ord);
  new_section := old_section || jsonb_build_object('id','samsung-happiness-v2:section:samsung-happy-education','title','학원 · 학습지 · 어린이집 · 유치원','benefit_ids',jsonb_build_array('samsung-happy-education'));
  sections := (doc->'sections') || jsonb_build_array(new_section);
  revision := (doc->'card'->>'revision')::integer;
  doc := jsonb_set(jsonb_set(jsonb_set(doc,'{benefits}',benefits),'{limits}',limits),'{sections}',sections);
  doc := jsonb_set(doc,'{card,review_status}','"pending"'::jsonb);
  perform public.yocard_catalog_save(doc,revision);
end $$;
commit;
