const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const model=require('../catalog/model.js');
const {buildExpansion}=require('./catalog-expansion.js');
const root=path.resolve(__dirname,'..');
const context={localStorage:{getItem:()=>null,setItem:()=>{}},structuredClone:global.structuredClone};
const sources=['data/merchants.js','data/cards.js','data/membership.js','app.js'].map(file=>fs.readFileSync(path.join(root,file),'utf8'));
sources[3]=sources[3].replace(/\nsetup\(\);\s*$/,'\n');
vm.runInNewContext(sources.join('\n')+`
globalThis.legacy={
  merchants,cards,sources:cardSourceUrls,secondary:cardGorillaUrls,
  extraSources:cardAdditionalSourceUrls,references:cardReferenceUrls,
  details:Object.fromEntries(cards.map(card=>[card.id,card.benefits.map(b=>({
    id:b.id,title:cardBenefitDisplayText(b),hidden:!!b.hideInDetail,
    tags:(b.detailTags||describeBenefit(b,card)).filter(t=>!card.groupCapColumns||!t.includes('통합 월 한도'))
  }))]))
};`,context);
const seed=model.importLegacy(context.legacy);
const literal=value=>`'${JSON.stringify(value).replaceAll("'","''")}'::jsonb`;
if(process.argv.includes('--remaining')){
  const expansion=buildExpansion(context.legacy,seed.documents.map(doc=>doc.card.id));
  const used=new Set(expansion.documents.flatMap(doc=>doc.benefits.flatMap(b=>b.targets.map(t=>t.target_id))));
  const targets=expansion.targets.filter(t=>used.has(t.id));
  const sql=[
    '-- Add the remaining payment methods to an existing YOCARD catalog.',
    '-- Existing cards and merchants are left intact. Rerunning this file skips imported cards.',
    'begin;',
    `do $import$ declare operator_id uuid; begin
  select user_id into operator_id from public.yocard_catalog_admins order by created_at limit 1;
  if operator_id is null then raise exception 'Register a catalog operator before importing'; end if;
  perform set_config('request.jwt.claim.sub',operator_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',operator_id,'role','authenticated')::text,true);
end $import$;`,
    `insert into public.yocard_catalog_targets(id,name,kind,category)
select id,name,kind,category from jsonb_to_recordset(${literal(targets)}) as t(id text,name text,kind text,category text)
on conflict(id) do nothing;`,
    'do $import$ declare doc jsonb; cid text; added integer:=0; skipped integer:=0; begin',
    ...expansion.documents.map(doc=>`  doc := ${literal(doc)};
  cid := doc->'card'->>'id';
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('yocard-catalog:'||cid));
  if exists(select 1 from public.yocard_catalog_cards where id=cid) then skipped:=skipped+1;
  else perform public.yocard_catalog_save(doc,0); added:=added+1; end if;`),
    "  raise notice 'Added %, already present %',added,skipped;",
    'end $import$;',
    'commit;',''
  ].join('\n');
  fs.writeFileSync(path.join(root,'supabase/catalog-add-remaining.sql'),sql);
  console.log(`추가 결제수단 ${expansion.documents.length}개, 혜택 ${expansion.documents.reduce((n,d)=>n+d.benefits.length,0)}개`);
  process.exit(0);
}
fs.mkdirSync(path.join(root,'catalog'),{recursive:true});
fs.writeFileSync(path.join(root,'catalog/pilot.json'),JSON.stringify(seed,null,2)+'\n');
const sql=[
  '-- Draft catalog seed. Run catalog-schema.sql and register one operator first.',
  '-- Initial import only. An existing card revision raises a conflict and rolls back.',
  'begin;',
  `do $$ declare operator_id uuid; begin
  select user_id into operator_id from public.yocard_catalog_admins order by created_at limit 1;
  if operator_id is null then raise exception 'Register a catalog operator before importing'; end if;
  perform set_config('request.jwt.claim.sub',operator_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',operator_id,'role','authenticated')::text,true);
end $$;`,
  `insert into public.yocard_catalog_targets(id,name,kind,category)
select id,name,kind,category from jsonb_to_recordset(${literal(seed.targets)}) as t(id text,name text,kind text,category text)
on conflict(id) do nothing;`,
  ...seed.documents.map(doc=>`select public.yocard_catalog_save(${literal(doc)},0);`),
  'commit;',''
].join('\n');
fs.writeFileSync(path.join(root,'supabase/catalog-seed.sql'),sql);
console.log(`표본 ${seed.documents.length}장: 원본 ${seed.documents.reduce((n,d)=>n+d.card.source_snapshot.card.benefits.length,0)}행 → 구조화 ${seed.documents.reduce((n,d)=>n+d.benefits.length,0)}규칙; ${seed.targets.length}개 개별 적용 대상`);
