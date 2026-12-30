'use strict';
window.BailiPricing=(()=>{
  // USD per million tokens. CodexDragonGirl 1.8.9, shared/pricing.js and core/usage-parser.js.
  const priceDate='2026-11-30';
  const priceSource='https://developers.openai.com/api/docs/pricing';
  const stamp=t=>typeof t==='string'?Date.parse(t):t;
  const has=(o,k)=>o!=null&&Object.prototype.hasOwnProperty.call(o,k);
  const money=n=>Number.isFinite(n)&&n>=0;
  const tokens=n=>Number.isSafeInteger(n)&&n>=0;
  const base=(effective,input,cached,cacheWrite,output,extra={})=>({
    effective:stamp(effective),input,cached,cacheWrite,output,longThreshold:272000,
    fast:2,flex:0.5,...extra
  });
  const release62='2026-11-17T00:00:00-08:00';
  const ultra62={ultrafast:6,promo:3,promoEnd:stamp('2027-03-01T00:00:00-08:00')};
  const release6='2026-09-22T00:00:00-07:00';
  const release56='2026-07-09T00:00:00-07:00';
  const cut56=stamp('2026-07-30T00:00:00-07:00');
  const sale56=stamp('2026-08-21T00:00:00-07:00');
  const fast56={fastFrom:cut56,fastLongFrom:stamp('2026-08-05T00:00:00-07:00')};
  const history={
    'gpt-6.2-astra':[base(release62,8,0.4,10,40,ultra62)],
    'gpt-6.2-sol':[base(release62,2,0.1,2.5,10,ultra62)],
    'gpt-6.1-sol':[base('2026-09-29T00:00:00-07:00',2,0.1,2.5,10,{
      ultrafast:6,ultrafastFrom:stamp('2026-10-08T00:00:00-07:00')
    })],
    'gpt-6.1-terra':[base('2026-10-26T00:00:00-07:00',1,0.05,1.25,5)],
    'gpt-6-astra':[base('2026-09-03T00:00:00-07:00',10,1,12.5,50,{
      ultrafast:6,ultrafastFrom:stamp('2026-09-29T00:00:00-07:00')
    })],
    'gpt-6-sol':[base(release6,2,0.2,2.5,10)],
    'gpt-6-luna':[base(release6,0.1,0.01,0.125,0.5)],
    'gpt-5.6-sol':[
      base(release56,5,0.5,6.25,30,{...fast56,until:sale56}),
      base(sale56,4,0.4,5,20,{...fast56,until:stamp('2026-12-01T00:00:00-08:00')})
    ],
    'gpt-5.6-terra':[
      base(release56,2.5,0.25,3.125,15,{...fast56,until:cut56}),
      base(cut56,2,0.2,2.5,12,fast56)
    ],
    'gpt-5.6-luna':[
      base(release56,1,0.1,1.25,6,{...fast56,until:cut56}),
      base(cut56,0.2,0.02,0.25,1.2,fast56)
    ]
  };

  // Custom token rates are a set. Never silently combine two providers' unit prices.
  function rate(model,settings={},time=Date.now()){
    time=stamp(time);
    if(typeof model!=='string'||!model.trim()||!Number.isFinite(time))return null;
    const prices=settings?.prices;
    const custom=has(prices,model)?prices[model]:null;
    const rows=has(history,model)?history[model]:[];
    const builtin=rows.find(p=>time>=p.effective&&(!p.until||time<p.until));
    if(!custom)return builtin?{...builtin}:null;
    if(custom.effective&&!(time>=stamp(custom.effective)))return null;
    const keys=['input','cached','output'];
    const priced=keys.some(k=>has(custom,k));
    if(priced&&!keys.every(k=>money(custom[k])))return null;
    if(!priced&&!money(custom.perImage))return null;
    const p={...(builtin|| (priced?rows[rows.length-1]:null)),...custom};
    if(has(custom,'fast')){
      delete p.fastFrom;
      delete p.fastLongFrom;
    }
    if(priced&&!has(custom,'cacheWrite'))p.cacheWrite=p.input;
    return p;
  }

  function tierFactor(p,tier,long,time){
    if(!tier||['standard','auto','unknown','default'].includes(tier))return 1;
    if(tier==='flex')return p.flex;
    if(tier==='fast'||tier==='priority'){
      const from=long&&p.fastLongFrom||p.fastFrom;
      return time<from?null:p.fast;
    }
    if(tier==='ultrafast'&&!(time<p.ultrafastFrom))return time<p.promoEnd?p.promo:p.ultrafast;
    return null;
  }

  // Reported amounts stay in the provider's currency. Only estimates use the multiplier.
  function quote(record,settings={}){
    if(!record)return null;
    const usage=record.usage??record;
    const cost=usage.cost??record.cost;
    const currency=usage.currency??record.currency;
    if(money(cost)&&typeof currency==='string'&&/^[a-z]{3}$/i.test(currency))return cost;
    if(usage.cacheWriteStandalone&&usage.cacheWrite>0)return null;
    const time=stamp(record.time??record.at??usage.time??Date.now());
    const model=usage.model||record.model;
    const p=rate(model,settings,time);
    const multiplier=settings?.multiplier===undefined?1:settings.multiplier;
    if(!p||!money(multiplier))return null;
    const images=record.images??usage.images;
    const kind=record.kind??(images==null?'chat':'image');
    if(kind==='image'){
      if(!money(p.perImage)||!tokens(images)||!images)return null;
      const amount=images*p.perImage*multiplier;
      return money(amount)?amount:null;
    }
    const {input,output,cacheWrite=0}=usage;
    if(kind!=='chat'||!tokens(input)||!tokens(output)||!tokens(cacheWrite))return null;
    // A missing cache count is immaterial only when the two input prices are equal
    // or there are no remaining input tokens. Reasoning is already included in output.
    const cached=usage.cached??(p.input===p.cached||input===cacheWrite?0:null);
    if(!tokens(cached)||cached+cacheWrite>input)return null;
    const long=p.longThreshold>0&&input>p.longThreshold;
    const tier=tierFactor(p,usage.tier??record.tier,long,time);
    if(!money(tier))return null;
    const prompt=(input-cached-cacheWrite)*p.input+cached*p.cached+cacheWrite*(p.cacheWrite??p.input);
    const amount=(prompt*(long?2:1)+output*p.output*(long?1.5:1))/1e6*tier*multiplier;
    return money(amount)?amount:null;
  }
  return Object.freeze({quote,rate,priceDate,priceSource,models:Object.freeze(Object.keys(history))});
})();
