-- 기존 검수 내용을 보존하면서 확인된 가져오기 오류만 수정합니다.
-- 관리자 등록과 최초 가져오기를 마친 프로젝트에서 한 번 실행합니다.
begin;
do $$
declare
  operator_id uuid;
  doc jsonb;
  updated_benefits jsonb;
  cid text;
  expected integer;
begin
  select user_id into operator_id from public.yocard_catalog_admins order by created_at limit 1;
  if operator_id is null then raise exception '등록된 카탈로그 관리자가 없습니다'; end if;
  perform set_config('request.jwt.claim.sub',operator_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',operator_id,'role','authenticated')::text,true);
  foreach cid in array array['nori','hana'] loop
    doc := public.yocard_catalog_card(cid);
    if doc is null then continue; end if;
    select jsonb_agg(
      case
        when cid='nori' and b->>'id' in ('nori-coffee','nori-mobile','nori-ticket','nori-beauty','nori-store')
             and b->>'min_amount_state'='unknown' and b->'min_amount'='null'::jsonb
          then b || jsonb_build_object('min_amount_state','none')
        when cid='hana' and b->>'id'='hana-cgv-snack' and b->>'rule_type'='service'
          then b || jsonb_build_object(
            'display_name', case when b->>'display_name'='CGV · 8,000원' then 'CGV · 팝콘 스몰세트 무료' else b->>'display_name' end,
            'notes', trim(replace(b->>'notes','기존 flat 8,000원은 현금 지급액으로 이관하지 않음.','')))
        else b
      end order by ordinal
    ) into updated_benefits
    from jsonb_array_elements(doc->'benefits') with ordinality as items(b,ordinal);
    if updated_benefits is distinct from doc->'benefits' then
      expected := (doc->'card'->>'revision')::integer;
      perform public.yocard_catalog_save(jsonb_set(doc,'{benefits}',updated_benefits),expected);
    end if;
  end loop;
end $$;
commit;
