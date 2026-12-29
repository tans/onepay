import { createHash, createPublicKey, randomBytes, verify, timingSafeEqual } from "node:crypto";

export const SHARED_KIND = "merchant-v2";
export const randomId = () => randomBytes(24).toString("base64url");
export const digest = (s: string) => createHash("sha256").update(s).digest("hex");
export const normalizedEmail = (v: unknown) => {
  const email = typeof v === "string" ? v.trim().toLowerCase() : "";
  return email.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email) ? email : "";
};
export const validSlug = (v: string) => /^[a-z0-9][a-z0-9-]{1,62}$/.test(v);
export function cents(value: unknown): number | null {
  const s = typeof value === "string" ? value : String(value ?? "");
  const m = /^(0|[1-9]\d{0,7})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const n = Number(m[1])*100 + Number((m[2] || "").padEnd(2,"0"));
  return n > 0 && Number.isSafeInteger(n) ? n : null;
}
export function trustedOrigin(value: string) {
  const u = new URL(value);
  if (u.username || u.password || u.pathname !== "/" || u.search || u.hash ||
      (u.protocol !== "https:" && !(u.protocol === "http:" && ["localhost","127.0.0.1","[::1]"].includes(u.hostname)))) throw Error("invalid origin");
  return u.origin;
}
export function verifyIdentity(token: string, publicKey: string, issuer: string, audience: string, now = Math.floor(Date.now()/1000)) {
  if (token.length > 4096 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) throw Error("invalid token");
  const [h,p,s] = token.split(".");
  const key = createPublicKey(publicKey);
  const head = JSON.parse(Buffer.from(h,"base64url").toString());
  const data = JSON.parse(Buffer.from(p,"base64url").toString());
  if (key.asymmetricKeyType !== "ed25519" || head.alg !== "EdDSA" ||
      !verify(null, Buffer.from(h+"."+p), key, Buffer.from(s,"base64url"))) throw Error("invalid signature");
  const email=normalizedEmail(data.email);
  if (data.iss !== issuer || data.aud !== audience || !email || email !== data.email ||
      !Number.isInteger(data.iat) || !Number.isInteger(data.exp) || data.iat > now+5 ||
      data.exp <= now || data.exp <= data.iat || data.exp-data.iat > 60) throw Error("invalid claims");
  return email;
}
export function safeEqual(a: string, b: string) {
  const x=Buffer.from(a); const y=Buffer.from(b);
  return x.length===y.length && timingSafeEqual(x,y);
}
export function checkoutSnapshot(link: any, merchantEmail: string | null, buyerEmail: string, uuid: string, origin: string, now=new Date()) {
  if (link.enabled !== true || !Number.isSafeInteger(link.fee) || link.fee<=0 || !["CNY","USD","HKD","EUR","GBP","AUD","CAD","SGD"].includes(link.currency) || !Array.isArray(link.paymentMethods) || !link.paymentMethods.length) throw Error("invalid link");
  if (link.merchantEmail && link.merchantEmail!==merchantEmail) throw Error("wrong merchant");
  return {
    _id: uuid, outTradeNo: "OP2_"+uuid.replaceAll("-","").slice(0,28), kind: SHARED_KIND, linkSlug: link._id,
    merchantEmail, title: link.title, fee: link.fee, currency:link.currency,
    paymentMethods:[...link.paymentMethods], fields:[], email:buyerEmail,
    status:"pending", createdAt:now, redirectUrl:origin+"/receipt/"+encodeURIComponent(uuid), notifyUrl:""
  };
}
export function publicOrder(order:any) {
  return {_id:String(order._id), title:order.title, fee:order.fee, currency:order.currency, fields:[], paymentMethods:order.paymentMethods, status:order.status, redirectUrl:order.redirectUrl};
}
export function paidTotals(orders:any[]) {
  const totals:Record<string,{count:number;fee:number}>={};
  for(const order of orders) if(order.status==="paid" && Number.isSafeInteger(order.fee) && order.fee>0 && /^[A-Z]{3}$/.test(order.currency)) {
    const t=totals[order.currency]??={count:0,fee:0}; t.count++;t.fee+=order.fee;
  }
  return totals;
}
export function amountMatches(amount:any, currency:string, fee:number) {
  return amount && amount.currency_code === currency && cents(amount.value) === fee;
}
export function paypalCaptureMatches(order:any, response:any, id:string, currency:string) {
  if(!order.paypalOrderId || id!==order.paypalOrderId || response?.id!==id || response?.status!=="COMPLETED") return false;
  const units=response.purchase_units;
  if(!Array.isArray(units)||units.length!==1) return false;
  const captures=units[0]?.payments?.captures;
  return Array.isArray(captures)&&captures.length===1&&captures[0].status==="COMPLETED"&&(units[0].invoice_id===String(order._id)||captures[0].invoice_id===String(order._id))&&typeof captures[0].id==="string"&&amountMatches(captures[0].amount,currency,order.fee);
}
export function paypalWebhookMatches(order:any, resource:any, currency:string) {
  return !!order.paypalOrderId && resource?.supplementary_data?.related_ids?.order_id===order.paypalOrderId &&
    (!resource.invoice_id || resource.invoice_id===String(order._id)) && resource.status==="COMPLETED" &&
    typeof resource.id==="string" && amountMatches(resource.amount,currency,order.fee);
}
