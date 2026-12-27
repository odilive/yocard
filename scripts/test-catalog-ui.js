const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(__dirname,'..');
const fixture=JSON.parse(fs.readFileSync(path.join(root,'artifacts/catalog-db-fixture.json'),'utf8'));
(async()=>{
  const browser=await chromium.launch({channel:process.env.TEST_BROWSER_CHANNEL||'msedge',headless:true});
  try{
    const context=await browser.newContext({viewport:{width:390,height:844}});
    const page=await context.newPage();const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/cdn.jsdelivr.net/npm/@supabase/supabase-js@2',route=>route.fulfill({contentType:'text/javascript',body:`
      window.__mockCatalog=${JSON.stringify(fixture)};window.__conflict=false;
      window.supabase={createClient:()=>({auth:{signInWithPassword:async()=>({error:null}),signOut:async()=>({})},
        from:table=>({select:()=>({order:()=>({range:async()=>({data:table==='yocard_catalog_cards'?window.__mockCatalog.documents.map(d=>({id:d.card.id})):window.__mockCatalog.targets,error:null})})})}),
        rpc:async(name,args)=>{
          if(name==='yocard_is_catalog_admin')return {data:true,error:null};
          if(name==='yocard_catalog_card')return {data:structuredClone(window.__mockCatalog.documents.find(d=>d.card.id===args.p_card_id)),error:null};
          if(name==='yocard_catalog_save'){
            if(window.__conflict)return {data:null,error:{code:'40001',message:'conflict'}};
            const doc=structuredClone(args.p_document);doc.card.revision++;
            window.__mockCatalog.documents[window.__mockCatalog.documents.findIndex(d=>d.card.id===doc.card.id)]=doc;
            return {data:doc,error:null};
          }
        }
      })};`}));
    await page.goto('http://127.0.0.1:4173/admin.html');
    assert.equal(await page.locator('.card-link').count(),0);
    assert((await page.locator('#modeLabel').innerText()).includes('로그인 필요'));
    await page.locator('#connect').click();
    await page.locator('#loginForm [name="email"]').fill('operator@example.test');
    await page.locator('#loginForm [name="password"]').fill('test-only');
    await page.locator('#loginForm [type="submit"]').click();
    await page.waitForFunction(()=>document.querySelector('#modeLabel').textContent==='DB 연결됨');
    assert.equal(await page.locator('.card-link').count(),17);
    await page.locator('[data-card="coupang-wow-card"]').click();
    const promotion=page.locator('[data-benefit-row="coupang-wow-promo-core"]');
    assert((await promotion.innerText()).includes('2026-11-01 ~ 2027-04-30'));
    assert((await promotion.innerText()).includes('15,000P'));
    await promotion.locator('[data-edit]').click();
    await page.locator('[name="valid_through"]').fill('2027-04-29');
    await page.locator('#editForm [type="submit"]').click();
    await page.locator('#saveCard').click();
    await page.waitForFunction(()=>document.querySelector('.save-state').textContent.includes('저장됨'));
    assert((await promotion.innerText()).includes('2027-04-29'));
    await page.locator('[data-card="kakaobank"]').click();
    assert((await page.locator('[data-benefit-row="kbank-base"]').innerText()).includes('평일 0.2% · 주말·공휴일 0.4%'));
    await page.locator('[data-card="hana"]').click();
    assert((await page.locator('[data-benefit-row="hana-cgv-snack"]').innerText()).includes('팝콘 스몰세트 무료'));
    await page.locator('[data-edit="hana-cgv-snack"]').click();
    assert.equal(await page.locator('[name="service_text"]').inputValue(),'팝콘 스몰세트 무료');
    await page.locator('[name="service_text"]').fill('테스트 서비스');
    await page.locator('#editForm [type="submit"]').click();
    assert((await page.locator('[data-benefit-row="hana-cgv-snack"]').innerText()).includes('테스트 서비스'));
    await page.locator('#saveCard').click();
    await page.waitForFunction(()=>document.querySelector('.save-state').textContent.includes('저장됨'));
    assert.equal(await page.evaluate(()=>window.__mockCatalog.documents.find(d=>d.card.id==='hana').benefits.find(b=>b.id==='hana-cgv-snack').rule_config.service_text),'테스트 서비스');
    await page.locator('[data-card="samsung-happiness-v2"]').click();
    assert.equal(await page.locator('[data-benefit-row="samsung-happy-voucher"]').count(),0);
    assert.equal(await page.locator('[data-benefit-row="samsung-happy-care"]').count(),1);
    assert.equal(await page.locator('[data-benefit-row="samsung-happy-education"]').count(),1);
    assert((await page.locator('[data-benefit-row="samsung-happy-fresh"]').innerText()).includes('공식 앱·홈페이지 결제만 적용'));
    assert((await page.locator('[data-benefit-row="samsung-happy-mart"]').innerText()).includes('온·오프라인'));
    await page.locator('[data-edit="samsung-happy-education"]').click();
    assert(!(await page.locator('#targetChips').innerText()).includes('산후조리원'));
    assert((await page.locator('.original').first().innerText()).includes('산후조리원'));
    await page.locator('#editForm [data-close="editor"]').last().click();
    await page.locator('[data-card="woori-point"]').click();
    assert((await page.locator('#sharedLimits').innerText()).includes('1P=1원'));
    await page.locator('[data-card="nori"]').click();
    await page.locator('[data-edit="nori-coffee"]').click();
    await page.locator('[name="rate_percent"]').fill('15');
    await page.locator('#editForm [type="submit"]').click();
    await page.evaluate(()=>{window.__conflict=true;});
    await page.locator('#saveCard').click();
    await page.waitForFunction(()=>document.querySelector('#feedback').textContent.includes('다른 창에서'));
    assert((await page.locator('.save-state').innerText()).includes('저장하지 않은 변경'));
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.deepEqual(errors,[]);
    await context.close();
    console.log('관리자 화면 통과: DB 전용 로그인·조건 표시·서비스 저장·독립 혜택·포인트 환산·저장 충돌·모바일');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
