import type { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { SHARED_KIND, randomId, digest, normalizedEmail, validSlug, cents, trustedOrigin, verifyIdentity, checkoutSnapshot } from "./merchant-core";

const esc = (v: unknown) => String(v??"").replace(/[&<>"']/g, x=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[x]!));
const money = (n:number,currency="CNY") => esc(currency)+" "+(n/100).toFixed(2);
const day = (d:any) => esc(d ? new Date(d).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai",hour12:false}) : "—");
const channels:Record<string,string>={alipay:"支付宝",wechat:"微信支付",paypal:"PayPal"};
const option=(id:string,text:string)=>'<option value="'+esc(id)+'">'+esc(text)+'</option>';
const path=(s:string)=>encodeURIComponent(s);
const form=(action:string,body:string)=>'<form method="post" action="'+esc(action)+'" class="stack">'+body+'</form>';
const input=(name:string,label:string,attrs="")=>'<label>'+label+'<input class="input" name="'+name+'" '+attrs+'></label>';
const button=(text:string,cls="btn btn-primary")=>'<button class="'+cls+'" type="submit">'+text+'</button>';
const table=(heads:string[],rows:string[])=>'<div class="table-wrap"><table class="table"><thead><tr>'+heads.map(h=>'<th>'+h+'</th>').join("")+'</tr></thead><tbody>'+rows.join("")+'</tbody></table></div>';
const td=(v:string)=>'<td>'+v+'</td>';
const row=(...v:string[])=>'<tr>'+v.map(td).join("")+'</tr>';
const page=(title:string,body:string,wide=false,adminFooter=false)=>'<!doctype html><html lang="zh-CN" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+esc(title)+' · OnePay</title><link rel="stylesheet" href="/daisyui.css"><link rel="stylesheet" href="/merchant.css"></head><body><header><a href="/"><i></i> OnePay</a></header><main class="'+(wide?"wide":"narrow")+'"><h1>'+esc(title)+'</h1>'+body+'</main><footer>OnePay · v0.2.0'+(adminFooter?' · <a href="/admin">管理后台</a>':'')+'</footer></body></html>';
const card=(s:string)=>'<section class="card">'+s+'</section>';
const note=(s:string)=>'<p class="muted">'+esc(s)+'</p>';
function cookie(c:any, key:string) {
  const match=(c.req.header("cookie")||"").split(";").map((x:string)=>x.trim()).filter((x:string)=>x.startsWith(key+"="));
  return match.length===1 ? match[0].slice(key.length+1) : "";
}
function setCookie(c:any,key:string,value:string,seconds:number,origin:string) {
  c.header("Set-Cookie",key+"="+value+"; Path=/; HttpOnly; SameSite=Lax; Max-Age="+seconds+(origin.startsWith("https:")?"; Secure":""),{append:true});
}
function response(c:any, title:string,body:string, status=200,wide=false,adminFooter=false) {
  c.header("Cache-Control","no-store");c.header("Referrer-Policy","no-referrer");
  c.header("Content-Security-Policy","default-src 'none'; style-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
  return c.html(page(title,body,wide,adminFooter),status);
}
function failure(c:any, text:string,status=400) {return response(c,"操作未完成",card(esc(text)+'<p><a href="/merchant">返回</a></p>'),status);}
const active = (m:any) => m?.enabled===true;
export function registerMerchantRoutes(app:Hono, db:any, config=process.env, fetcher=fetch) {
  // No auto-registration: only administrator or pre-approved email has access.
  const admins=()=>new Set(String(config.ONEPAY_ADMIN_EMAILS||"").split(",").map(normalizedEmail).filter(Boolean));
  const origin=()=>trustedOrigin(String(config.HOST||""));
  const issuer=()=>trustedOrigin(String(config.ONEPAY_ONEAUTH_ISSUER||"https://oneauth.minapp.xin"));
  const enabled=()=>{try{return admins().size>0 && !!origin() && !!issuer()}catch{return false}};
  const isAdmin=(email:string)=>admins().has(email);
  const sessionKey="op_user",stateKey="op_state";
  const clear=(c:any,key:string)=>setCookie(c,key,"",0,origin());
  const session=async(c:any)=>{
    if(!enabled())return null;
    const token=cookie(c,sessionKey);
    if(!/^[\w-]{32}$/.test(token))return null;
    const info=await db.merchantSessions.findOne({_id:digest(token),expiresAt:{$gt:new Date()}});
    if(!info)return null;
    const merchant=await db.merchants.findOne({_id:info.email});
    return (isAdmin(info.email)||active(merchant)) ? {email:info.email,admin:isAdmin(info.email),merchant} : null;
  };
  const postOk=(c:any)=>enabled()&&c.req.header("origin")===origin()&&c.req.header("content-type")?.includes("application/x-www-form-urlencoded");
  const paidRow=(o:any)=>row(esc(o._id),esc(o.title),money(o.fee,o.currency),esc(o.paymentMethod||"—"),day(o.paidAt),esc(o.merchantEmail||"未归属"));
  const summary=async(filter:any)=>{
    const totals=await db.onepay.aggregate([{$match:{...filter,status:"paid"}},{$group:{_id:"$currency",count:{$sum:1},fee:{$sum:"$fee"}}},{$sort:{_id:1}}]).toArray();
    return totals.map((t:any)=>'<div class="metric"><strong>'+money(t.fee,t._id)+'</strong><span class="muted">已支付 '+esc(t.count)+' 笔</span></div>').join("");
  };
  app.get("/auth/oneauth/login",async c=>{
    if(!enabled())return failure(c,"商家功能尚未配置",503);
    const state=randomId(), expiresAt=new Date(Date.now()+10*60_000);
    await db.merchantStates.insertOne({_id:digest(state),expiresAt});
    // Expired documents are harmless, prune opportunistically.
    await db.merchantStates.deleteMany({expiresAt:{$lte:new Date()}});
    setCookie(c,stateKey,state,600,origin());
    const target=origin()+"/auth/oneauth/callback?state="+state;
    c.header("Cache-Control","no-store");c.header("Referrer-Policy","no-referrer");
    return c.redirect(issuer()+"/login?return_to="+encodeURIComponent(target),303);
  });
  app.get("/auth/oneauth/callback",async c=>{
    if(!enabled())return failure(c,"商家功能尚未配置",503);
    const url=new URL(c.req.url),states=url.searchParams.getAll("state"),tokens=url.searchParams.getAll("token");
    const state=states[0]||"";
    if(states.length!==1||tokens.length!==1||!/^[\w-]{32}$/.test(state)||state!==cookie(c,stateKey))return failure(c,"登录链接无效，请重新登录",401);
    clear(c,stateKey);
    const consumed=await db.merchantStates.findOneAndDelete({_id:digest(state),expiresAt:{$gt:new Date()}});
    if(!consumed.value)return failure(c,"登录链接已失效",401);
    let email:string;
    try {
      const res=await fetcher(issuer()+"/public-key.pem",{redirect:"error",signal:AbortSignal.timeout(8000)});
      if(!res.ok)throw Error("key");
      email=verifyIdentity(tokens[0],await res.text(),issuer(),origin()+"/auth/oneauth/callback?state="+state);
    }catch{return failure(c,"身份验证失败，请重新登录",401)}
    if(!isAdmin(email)&&!active(await db.merchants.findOne({_id:email})))return failure(c,"此邮箱尚未登记为合作商家",403);
    const old=cookie(c,sessionKey);if(old)await db.merchantSessions.deleteOne({_id:digest(old)});
    const token=randomId();
    await db.merchantSessions.insertOne({_id:digest(token),email,expiresAt:new Date(Date.now()+7*86400_000)});
    await db.merchantSessions.deleteMany({expiresAt:{$lte:new Date()}});
    setCookie(c,sessionKey,token,7*86400,origin());
    c.header("Cache-Control","no-store");c.header("Referrer-Policy","no-referrer");
    return c.redirect(isAdmin(email)?"/admin":"/merchant",303);
  });
  app.post("/merchant/logout",async c=>{
    if(!postOk(c))return failure(c,"请求无效",403);
    const token=cookie(c,sessionKey);if(token)await db.merchantSessions.deleteOne({_id:digest(token)});
    clear(c,sessionKey);return c.redirect("/merchant",303);
  });
  app.get("/merchant",async c=>{
    if(!enabled())return failure(c,"商家功能尚未配置",503);
    const s=await session(c);
    if(!s)return response(c,"商家登录",card(note("仅合作商家需要登录。消费者可直接付款。")+'<a class="btn btn-primary" href="/auth/oneauth/login">使用 OneAuth 登录</a>'));
    const filter={kind:SHARED_KIND,merchantEmail:s.email};
    const links=await db.paymentLinks.find({$or:[{merchantEmail:s.email},{merchantEmail:null,enabled:true}]},{sort:{_id:1}}).limit(200).toArray();
    const orders=await db.onepay.find({...filter,status:"paid"},{sort:{paidAt:-1}}).limit(200).toArray();
    const linkRows=links.map((l:any)=>row(esc(l.title),money(l.fee,l.currency),l.enabled?"启用":"停用",l.enabled?'<a href="/p/'+path(l._id)+'">打开收款链接</a>'+(!l.merchantEmail?'（买家填写商家邮箱）':''):"—"));
    return response(c,"商家后台",card('<div class="bar">'+esc(s.merchant?.name||s.email) +form("/merchant/logout",button("退出","btn btn-ghost"))+'</div>'+
      '<div class="metrics">'+await summary(filter)+'</div>'+note("累计成交，仅为订单归属统计；尚未扣除退款及手续费，不代表可提现余额。"))+
      card('<h2>如何接入收款</h2>'+note("在你的程序或网站中放置平台分配的专属收款链接，消费者打开即可付款，无需登录。专属入口自动归属你；共享入口由买家选填商家邮箱。")+note("已有独立产品可通过 API 创建订单并跳转收银台；旧 API 订单不会自动归属合作商家。当前如需专属入口或程序下单自动归属，请联系平台运营者。")+'<p><a href="/llms.txt">查看程序接入说明（API 文档）</a></p>')+
      card('<h2>收款入口</h2>'+table(["产品","金额","状态","链接"],linkRows)+(!links.length?note("暂无获分配的收款入口，可联系平台运营者。") : ''))+
      card('<h2>最新成交（最多 200 条）</h2>'+table(["订单号","产品","金额","渠道","成交时间","归属"],orders.map(paidRow))+(!orders.length?note("暂无成交"):'')),200,true,s.admin);
  });
  app.get("/admin",async c=>{
    const s=await session(c);if(!s)return c.redirect("/merchant",303);
    if(!s.admin)return failure(c,"没有管理员权限",403);
    const merchants=await db.merchants.find({},{sort:{_id:1}}).limit(200).toArray();
    const links=await db.paymentLinks.find({},{sort:{_id:1}}).limit(200).toArray();
    const orders=await db.onepay.find({kind:SHARED_KIND,status:"paid"},{sort:{paidAt:-1}}).limit(200).toArray();
    const attribution=await db.onepay.aggregate([{$match:{kind:SHARED_KIND,status:"paid"}},{$group:{_id:{merchant:"$merchantEmail",currency:"$currency"},count:{$sum:1},fee:{$sum:"$fee"}}},{$sort:{"_id.merchant":1,"_id.currency":1}}]).toArray();
    return response(c,"OnePay 管理",card('<div class="bar"><a href="/merchant">商家后台</a>'+form("/merchant/logout",button("退出","btn btn-ghost"))+'</div><div class="metrics">'+await summary({kind:SHARED_KIND})+'</div>'+note("仅管理本平台获准产品的合作商家归属；独立支付服务仍按原接口接入。"))+
      card('<h2>登记商家</h2>'+form("/admin/merchants",input("email","OneAuth 邮箱",'type="email" required maxlength="254"')+input("name","商家名称",'required maxlength="80"')+button("新增商家"))+
      table(["邮箱","名称","状态","操作"],merchants.map((m:any)=>row(esc(m._id),esc(m.name),m.enabled?"启用":"停用",form("/admin/merchants/toggle",'<input type="hidden" name="email" value="'+esc(m._id)+'"><input type="hidden" name="enabled" value="'+(m.enabled?"false":"true")+'">'+button(m.enabled?"停用":"启用","btn btn-ghost"))))))+
      card('<h2>创建收款入口</h2>'+form("/admin/links",input("slug","链接名称（小写字母、数字、短横线）",'required pattern="[a-z0-9][a-z0-9-]{1,62}"')+input("title","商品名称",'required maxlength="120"')+input("amount","固定金额",'required inputmode="decimal" placeholder="99.00"')+
      '<label>收款渠道<select class="input" name="channel">'+Object.entries(channels).map(([k,v])=>option(k,v)).join("")+'</select></label>'+
      '<label>订单归属<select class="input" name="merchant">'+option("","付款时填写合作商家邮箱（可留空）")+merchants.filter(active).map((m:any)=>option(m._id,m.name+" · "+m._id)).join("")+'</select></label>'+button("创建入口"))+
      table(["入口","金额","归属","状态","操作"],links.map((l:any)=>row('<a href="/p/'+path(l._id)+'">'+esc(l.title)+'</a>',money(l.fee,l.currency),esc(l.merchantEmail||"买家选填"),l.enabled?"启用":"停用",form("/admin/links/toggle",'<input type="hidden" name="slug" value="'+esc(l._id)+'"><input type="hidden" name="enabled" value="'+(l.enabled?"false":"true")+'">'+button(l.enabled?"停用":"启用","btn btn-ghost"))))))+
      card('<h2>合作商家成交汇总</h2>'+table(["归属","成交笔数","成交金额"],attribution.map((a:any)=>row(esc(a._id.merchant||"未归属"),esc(a.count),money(a.fee,a._id.currency)))))+
      card('<h2>最新成交（最多 200 条）</h2>'+table(["订单号","产品","金额","渠道","成交时间","归属"],orders.map(paidRow))),200,true);
  });
  app.post("/admin/merchants",async c=>{
    if(!postOk(c)||!(await session(c))?.admin)return failure(c,"没有管理员权限",403);
    const b=await c.req.parseBody(),email=normalizedEmail(b.email),name=typeof b.name==="string"?b.name.trim():"";
    if(!email||!name||name.length>80)return failure(c,"请填写有效邮箱和商家名称");
    try{await db.merchants.insertOne({_id:email,name,enabled:true,createdAt:new Date()});}catch(e:any){if(e?.code===11000)return failure(c,"该商家已登记",409);throw e;}
    return c.redirect("/admin",303);
  });
  app.post("/admin/merchants/toggle",async c=>{
    if(!postOk(c)||!(await session(c))?.admin)return failure(c,"没有管理员权限",403);
    const b=await c.req.parseBody(),email=normalizedEmail(b.email);
    if(!email||!["true","false"].includes(String(b.enabled)))return failure(c,"请求无效");
    await db.merchants.updateOne({_id:email},{$set:{enabled:b.enabled==="true"}});
    if(b.enabled==="false")await db.merchantSessions.deleteMany({email});
    return c.redirect("/admin",303);
  });
  app.post("/admin/links",async c=>{
    if(!postOk(c)||!(await session(c))?.admin)return failure(c,"没有管理员权限",403);
    const b=await c.req.parseBody(),slug=String(b.slug||""),title=typeof b.title==="string"?b.title.trim():"",fee=cents(b.amount),channel=String(b.channel||""),merchant=normalizedEmail(b.merchant);
    if(!validSlug(slug)||!title||title.length>120||!fee||!Object.hasOwn(channels,channel)||(b.merchant&&!merchant))return failure(c,"收款入口参数无效");
    if(merchant&&!active(await db.merchants.findOne({_id:merchant})))return failure(c,"商家未启用");
    const currency=channel==="paypal"?String(config.PAYPAL_CURRENCY||"USD"):"CNY";
    if(!["CNY","USD","HKD","EUR","GBP","AUD","CAD","SGD"].includes(currency))return failure(c,"不支持该币种");
    try{await db.paymentLinks.insertOne({_id:slug,title,fee,currency,paymentMethods:[channel],merchantEmail:merchant||null,enabled:true,createdAt:new Date()});}catch(e:any){if(e?.code===11000)return failure(c,"链接已存在",409);throw e;}
    return c.redirect("/admin",303);
  });
  app.post("/admin/links/toggle",async c=>{
    if(!postOk(c)||!(await session(c))?.admin)return failure(c,"没有管理员权限",403);
    const b=await c.req.parseBody(),slug=String(b.slug||"");
    if(!validSlug(slug)||!["true","false"].includes(String(b.enabled)))return failure(c,"请求无效");
    await db.paymentLinks.updateOne({_id:slug},{$set:{enabled:b.enabled==="true"}});
    return c.redirect("/admin",303);
  });
  const findLink=async(slug:string)=>{
    if(!enabled()||!validSlug(slug))return null;
    const link=await db.paymentLinks.findOne({_id:slug,enabled:true});
    if(!link)return null;
    if(link.merchantEmail&&!active(await db.merchants.findOne({_id:link.merchantEmail})))return null;
    return link;
  };
  app.get("/p/:slug",async c=>{
    const link=await findLink(c.req.param("slug"));if(!link)return failure(c,"收款入口不存在或已停用",404);
    return response(c,link.title,card('<p class="price">'+money(link.fee,link.currency)+'</p>'+note("无需注册或登录。付款由 OnePay 统一处理。")+
      form("/p/"+path(link._id),input("email","购买人邮箱（选填）",'type="email" maxlength="254"')+
      (link.merchantEmail?'':input("merchant","合作商家邮箱（选填）",'type="email" maxlength="254"'))+button("前往收银台"))));
  });
  app.post("/p/:slug",async c=>{
    if(!postOk(c))return failure(c,"请求无效",403);
    const link=await findLink(c.req.param("slug"));if(!link)return failure(c,"收款入口不存在或已停用",404);
    const b=await c.req.parseBody(), buyer=normalizedEmail(b.email), selected=normalizedEmail(b.merchant);
    if((b.email&&!buyer)||(b.merchant&&!selected))return failure(c,"请填写有效邮箱");
    if(link.merchantEmail&&selected&&link.merchantEmail!==selected)return failure(c,"不能更改订单归属");
    const merchant=link.merchantEmail||selected||null;
    if(merchant&&!active(await db.merchants.findOne({_id:merchant})))return failure(c,"合作商家未登记或已停用");
    const order=checkoutSnapshot(link,merchant,buyer,randomUUID(),origin());
    await db.onepay.insertOne(order);
    return c.redirect("/pay?id="+encodeURIComponent(order._id),303);
  });
  app.get("/receipt/:id",async c=>{
    const id=c.req.param("id");
    if(!/^[a-f0-9-]{36}$/.test(id))return failure(c,"订单不存在",404);
    const order=await db.onepay.findOne({_id:id,kind:SHARED_KIND});
    if(!order)return failure(c,"订单不存在",404);
    return response(c,order.status==="paid"?"支付成功":"等待支付确认",card('<h2>'+esc(order.title)+'</h2><p class="price">'+money(order.fee,order.currency)+'</p>'+note("订单号："+id)+
      (order.status==="paid"?note("支付渠道已确认收款。"):'<p>尚未收到支付渠道确认，请稍后刷新。</p><a class="btn btn-ghost" href="/receipt/'+path(id)+'">刷新状态</a>')));
  });
}
