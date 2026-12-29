import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign, randomUUID } from "node:crypto";
import { verifyIdentity, checkoutSnapshot, publicOrder, paidTotals, cents, trustedOrigin, paypalCaptureMatches, paypalWebhookMatches, normalizedEmail } from "../src/server/merchant-core.ts";
const issuer="https://oneauth.example.com",destination="https://pay.example.com/auth/oneauth/callback?state=sample",now=1800000000;
const {publicKey,privateKey}=generateKeyPairSync("ed25519");
const pem=publicKey.export({type:"spki",format:"pem"});
const claims={iss:issuer,aud:destination,email:"merchant@example.com",iat:now,exp:now+60};
function token(data=claims,header={alg:"EdDSA",typ:"JWT"},key=privateKey){const parts=[header,data].map(v=>Buffer.from(JSON.stringify(v)).toString("base64url")).join(".");return parts+"."+sign(null,Buffer.from(parts),key).toString("base64url")}
test("OneAuth exact audience, issuer, signature and expiry",()=>{
  assert.equal(verifyIdentity(token(),pem,issuer,destination,now),"merchant@example.com");
  for(const c of [{aud:destination+"x"},{iss:"https://wrong.test"},{exp:now},{exp:now+61},{iat:now+20},{email:"bad"}])assert.throws(()=>verifyIdentity(token({...claims,...c}),pem,issuer,destination,now));
  assert.throws(()=>verifyIdentity(token(claims,{alg:"none"}),pem,issuer,destination,now));
  const other=generateKeyPairSync("ed25519").privateKey;
  assert.throws(()=>verifyIdentity(token(claims,undefined,other),pem,issuer,destination,now));
});
test("fixed checkout snapshot retains merchant and amount, hides identity",()=>{
  const link={_id:"course",title:"Course",fee:9900,currency:"CNY",paymentMethods:["wechat"],enabled:true,merchantEmail:"a@example.com"};
  const order=checkoutSnapshot(link,"a@example.com","buyer@example.com",randomUUID(),"https://pay.example.com");
  assert.equal(order.fee,9900);assert.equal(order.status,"pending");assert.equal(order.merchantEmail,"a@example.com");
  assert.match(order.outTradeNo,/^OP2_[a-f0-9]{28}$/);assert.deepEqual(publicOrder(order).fields,[]);
  assert.equal(publicOrder(order).merchantEmail,undefined);assert.equal(publicOrder(order).email,undefined);
  assert.throws(()=>checkoutSnapshot(link,"b@example.com","",randomUUID(),"https://pay.example.com"));
  assert.throws(()=>checkoutSnapshot({...link,enabled:false},"a@example.com","",randomUUID(),"https://pay.example.com"));
});
test("currency and pending amounts separated",()=>{
  assert.deepEqual(paidTotals([{status:"paid",currency:"USD",fee:500},{status:"pending",currency:"USD",fee:999},{status:"paid",currency:"CNY",fee:9900}]),{USD:{count:1,fee:500},CNY:{count:1,fee:9900}});
  assert.equal(cents("0.01"),1);assert.equal(cents("99.9"),9990);for(const s of ["0","-1","1.001","1e3","NaN"," 1.00"])assert.equal(cents(s),null);
  assert.equal(normalizedEmail(" A@Example.com "),"a@example.com");
  assert.throws(()=>trustedOrigin("https://pay.example.com/path"));assert.throws(()=>trustedOrigin("http://pay.example.com"));
});
test("PayPal provider order and actual captured amount required",()=>{
  const order={_id:"ORDER1",paypalOrderId:"PAY1",fee:1234};
  const resource={id:"C1",invoice_id:"ORDER1",status:"COMPLETED",amount:{currency_code:"USD",value:"12.34"},supplementary_data:{related_ids:{order_id:"PAY1"}}};
  const capture={id:"PAY1",status:"COMPLETED",purchase_units:[{invoice_id:"ORDER1",payments:{captures:[resource]}}]};
  assert.equal(paypalCaptureMatches(order,capture,"PAY1","USD"),true);
  assert.equal(paypalCaptureMatches(order,capture,"OTHER","USD"),false);
  assert.equal(paypalCaptureMatches(order,capture,"PAY1","CNY"),false);
  assert.equal(paypalWebhookMatches(order,resource,"USD"),true);
  assert.equal(paypalWebhookMatches(order,{...resource,amount:{...resource.amount,value:"0.01"}},"USD"),false);
  assert.equal(paypalWebhookMatches(order,{...resource,status:"PENDING"},"USD"),false);
  assert.equal(paypalWebhookMatches(order,{...resource,invoice_id:"OTHER"},"USD"),false);
});
