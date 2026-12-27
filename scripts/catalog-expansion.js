// Normalize the remaining payment methods before importing them into the catalog.
const model=require('../catalog/model.js');

function buildExpansion(legacy,pilotIds){
  const cardIds=legacy.cards.map(card=>card.id).filter(id=>!pilotIds.includes(id));
  const result=model.importLegacy(legacy,{cardIds});
  for(const doc of result.documents){
    const source=doc.card.source_snapshot.card;
    const benefit=id=>doc.benefits.find(row=>row.id===id);
    const limit=(id,period,metric,cap,ids,options={})=>{
      const unit=metric==='count'?'COUNT':metric==='spend'?'KRW':benefit(ids[0]).reward_unit;
      const row={id:`${source.id}:${id}`,card_id:source.id,name:options.name||`${model.periodLabels[period]} ${model.metricLabels[metric]} 한도`,scope:options.scope||'benefit',period,metric,unit,state:'value',tiers:[{min_spend:options.minSpend||0,cap}],benefit_ids:ids,parent_id:null,sort_order:doc.limits.length};
      doc.limits.push(row);
      return row;
    };
    const addNote=(row,line)=>{row.notes=[...new Set([...row.notes.split('\n').filter(Boolean),line])].join('\n');};
    const amountText=(row,value)=>{
      row.rule_type='service';row.rate_percent=null;row.reward_amount=null;
      row.rule_config.service_text=value;
    };
    const originalLine=title=>title.split(/\s+·\s+/).at(-1);
    const addRelation=(from,to,kind)=>doc.relations.push({benefit_id:from,related_id:to,kind});
    const markReview=(row,message)=>{row.review_status='needs_review';row.review_note=message;};

    for(const link of legacy.extraSources[source.id]||[])doc.card.sources.push({kind:'official',...link,checked_at:null});
    if(legacy.references[source.id])doc.card.sources.push({kind:'secondary',url:legacy.references[source.id],checked_at:null});

    for(const original of source.benefits){
      const row=benefit(original.id);
      // Explicit tags can supply a condition if it was not modeled in the calculator.
      const tags=original.detailTags||[];
      const hasTag=pattern=>tags.some(tag=>pattern.test(tag));
      if(row.min_spend_state==='unknown'&&hasTag(/^전월 실적 조건 없음(?:\s+·|$)/))row.min_spend_state='none';
      if(original.domesticOnly&&!hasTag(/국내 이용만 적용/))addNote(row,'국내 이용만 적용');
      if(original.requiresEvent)addNote(row,'행사 대상 품목에 적용');
      if(original.membershipDiscountBlocked||source.membershipDiscountBlocked)row.membership_policy.discount='blocked';
      if(original.stack)row.rule_config.relation_summary_text='다른 카드 혜택과 중복 적용 가능';
      if(original.rateSchedule?.type==='weekday'){
        row.rule_type='percent';row.rate_percent=original.rateSchedule.weekday*100;
        row.rule_config.weekend_rate_percent=original.rateSchedule.weekend*100;
        row.notes='';
      }else if(original.valueLabel){
        // Calculator approximations are not issuer rates (e.g. MR and fuel).
        amountText(row,original.valueLabel);
        row.notes=row.notes.split('\n').filter(line=>!line.startsWith('추천 금액은')).join('\n');
      }else if(row.rule_type==='service'){
        row.rule_config.service_text=original.resultText||originalLine(row.display_name);
      }
      if(original.displayMerchants?.length||original.valueLabel||row.rule_type==='service'){
        const names=original.displayMerchants?.join(' · ');
        row.rule_config.title_text=names||row.display_name.split(/\s+·\s+/).slice(0,-1).join(' · ')||original.label;
        if(row.rule_config.title_text===row.rule_config.service_text)delete row.rule_config.title_text;
      }
      if(original.merchantCategories?.length){
        row.rule_config.target_categories=original.merchantCategories;
        addNote(row,`대상 업종: ${original.merchantCategories.join(' · ')}`);
      }
    }

    if(source.id==='nh-flex'){
      const streaming=benefit('nh-flex-streaming');
      doc.limits=doc.limits.filter(row=>row.id!=='nh-flex-streaming:monthlyCount');
      for(const row of doc.benefits.filter(row=>row.id!=='nh-flex-pay'))addRelation('nh-flex-pay',row.id,'add');
      if(!streaming.notes.includes('각 서비스 월 1회'))addNote(streaming,'서비스별 월 1회');
    }
    if(source.id==='soltravel'){
      limit('lounge-half-year','half_year','count',1,['sol-lounge']);
      const cu=benefit('sol-cu-event');
      doc.limits.push({id:'sol-cu-event:unlimited',card_id:source.id,name:'월 한도 없음',scope:'benefit',period:'month',metric:'reward',unit:cu.reward_unit,state:'unlimited',tiers:[],benefit_ids:[cu.id],parent_id:null,sort_order:doc.limits.length});
    }
    if(source.id==='deepdream'){
      limit('gas-monthly-spend','month','spend',200000,['dream-gas']);
      limit('bank-fee-count','month','count',10,['dream-bank-fee']);
      doc.card.note=doc.card.note.replace('주유는 리터당 적립이라 실제 주유량·유가가 필요해 자동 금액 계산에서는 제외했습니다.','주유 적립액은 실제 주유량을 기준으로 계산합니다.');
    }
    if(source.id==='kakaobank'){
      for(const row of doc.benefits.filter(row=>row.id!=='kbank-base')){
        Object.assign(row.rule_config,{valid_from:'2026-02-01',valid_through:'2027-01-31'});
      }
      const base=benefit('kbank-base');base.min_spend_state='none';base.min_amount_state='none';
      base.rule_config.weekend_includes_holidays=true;
      doc.card.sources.push({kind:'official',label:'프렌즈 캐시백 행사 기간',url:'https://blog.kakaobank.com/posts/kakaobank-market-cashback',checked_at:null});
      doc.limits=doc.limits.filter(row=>!['kbank-gs25:monthlyCount','kbank-coffee:monthlyCount'].includes(row.id));
      limit('gs25-coffee-count','month','count',10,['kbank-gs25','kbank-coffee'],{scope:'shared',minSpend:300000,name:'GS25·커피 통합 이용 횟수'});
      for(const id of ['kbank-gs25','kbank-coffee'])markReview(benefit(id),'기존 정리의 통합 월 10회를 이관했습니다. 2026년 행사 앱 상세 조건과 대조해 주세요.');
    }
    if(source.id==='gaon-biz'){
      const business=benefit('gaon-business');
      business.rate_percent=0.6;
      doc.relations=doc.relations.filter(row=>row.related_id!=='gaon-domestic');
      addRelation('gaon-business','gaon-domestic','add');
      addRelation('gaon-large','gaon-domestic','add');
      benefit('gaon-large').rule_config.tiers.forEach((tier,i)=>{tier.rate_percent=source.benefits.find(row=>row.id==='gaon-large').rateTiers[i].additionalRate*100;});
      addNote(benefit('gaon-large'),'통합 한도는 추가 적립분에만 적용됩니다.');
    }
    if(source.id==='kakaopay'){
      const overseas=benefit('kakao-overseas');
      markReview(overseas,'해외 적립 및 ATM 서비스의 구체적인 조건은 카드사 원문과 대조해 주세요.');
    }
    if(source.id==='samsungmoney'){
      doc.card.note='온라인은 삼성월렛 머니 제휴처에서만 이용할 수 있습니다. 계좌 연결 및 월별 이벤트 추가 적립은 삼성월렛에서 별도로 안내합니다.';
    }
    if(source.id==='amex-platinum'){
      doc.card.note='멤버십 리워즈(MR)의 실제 가치는 사용처와 전환 비율에 따라 달라집니다.';
    }
    if(source.id==='love'){
      doc.limits=doc.limits.filter(row=>!['love-restaurant20:monthlyCount','love-restaurant30:monthlyCount','love-gas:monthlyCap'].includes(row.id));
      limit('restaurant-count','month','count',2,['love-restaurant20','love-restaurant30'],{scope:'shared',minSpend:200000,name:'패밀리 레스토랑 통합 이용 횟수'});
      limit('gas-monthly-spend','month','spend',300000,['love-gas']);
      doc.card.note='GS칼텍스의 리터당 할인액은 카드사 기준유가로 주유량을 환산해 적용합니다.';
    }
    if(source.id==='coupang-wow-card')addCoupangPromotions(doc,limit,addRelation);

    const errors=model.validateDocument(doc,result.targets);
    if(errors.length)throw new Error(`${source.id}\n${errors.join('\n')}`);
  }
  return result;
}

function addCoupangPromotions(doc,limit,addRelation){
  const find=id=>doc.benefits.find(row=>row.id===`coupang-wow-${id}`);
  const [core,convenience,general]=['core','convenience','general'].map(find);
  doc.card.note='카드 발급에는 쿠팡 와우 멤버십 가입이 필요합니다.';
  const dateRange={valid_from:'2026-11-01',valid_through:'2027-04-30'};
  doc.card.sources.push({kind:'official',label:'2026년 11월 이후 추가 적립',url:'https://card.kbcard.com/BON/DVIEW/HBBMCXCRVNEC0001?eventNum=1002272&mainCC=a',checked_at:null});
  core.min_spend_state='none';general.min_spend_state='none';
  general.notes='';
  general.rule_config.title_text='쿠팡 외 국내·외 가맹점';
  // The old convenience rule was a promotion, not a separate permanent cap.
  convenience.rate_percent=2.4;
  convenience.min_spend_state='none';
  Object.assign(convenience.rule_config,{valid_from:'2026-04-15',valid_through:'2026-10-31'});
  doc.limits.find(row=>row.id==='coupang-wow-convenience:monthlyCap').tiers[0].cap=24000;
  const add=(suffix,title,targetIds,rate,cap,related,notes,channel='any')=>{
    const id=`coupang-wow-promo-${suffix}`;
    const index=doc.benefits.length;
    doc.benefits.push({...model.clone(general),id,display_name:title,sort_order:index,rate_percent:rate,channel,notes,
      targets:targetIds.map(target_id=>({target_id,effect:'include'})).concat(suffix==='general'?general.targets.filter(t=>t.effect==='exclude'):[]),
      rule_config:{version:1,title_text:title,...dateRange}});
    doc.sections.push({id:`${doc.card.id}:section:${id}`,card_id:doc.card.id,title,sort_order:index,benefit_ids:[id]});
    limit(id,'month','reward',cap,[id]);
    addRelation(id,related.id,'add');
    return find(`promo-${suffix}`);
  };
  add('core','쿠팡 · 쿠팡이츠 · 쿠팡플레이 추가 적립',core.targets.map(t=>t.target_id),1.5,15000,core,core.notes);
  const extra=add('general','쿠팡 외 국내·외 가맹점 추가 적립',['*'],0.8,8000,general,'쿠팡플레이 앱 마켓 결제는 이 혜택의 적용 대상입니다.');
  const inStore='오프라인 카드 결제, KB Pay, 삼성페이 대상. 다른 간편결제, 키오스크, 앱·온라인, 일부 특수 매장은 제외될 수 있습니다.';
  const cafe=add('cafe','커피·음료 업종 추가 적립',['coffee'],1,10000,general,`KB국민카드의 커피·음료 업종 분류 기준. ${inStore}`,'offline');
  const store=add('convenience','CU · GS25 · 세븐일레븐 · 이마트24 추가 적립',convenience.targets.map(t=>t.target_id),1,10000,general,inStore,'offline');
  const overseas=add('overseas','해외 이용 추가 적립',['overseas','overseas-transit'],1,10000,general,'해외 온·오프라인 결제 대상. 국내 승인으로 처리된 결제는 제외됩니다.');
  for(const row of [cafe,store,overseas])addRelation(row.id,extra.id,'add');
}

module.exports={buildExpansion};
