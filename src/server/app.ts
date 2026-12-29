import { Hono } from "hono";
import { logger } from "hono/logger";
import { serveStatic } from "hono/bun";
import { ObjectId } from "mongodb";
import { AlipaySdk } from "alipay-sdk";
import db from "../lib/db";
import Wepay from "../lib/wepay";
import wepayHelper from "../lib/wepay/helper";
import { log } from "./log";
import { registerMerchantRoutes } from "./merchant";
import { SHARED_KIND, publicOrder, cents, safeEqual, paypalCaptureMatches, paypalWebhookMatches } from "./merchant-core";

type OrderFields = Array<string>;
type PaymentMethod = "alipay" | "wechat" | "paypal";

const PAYMENT_METHOD_ALIASES: Record<string, PaymentMethod> = {
  alipay: "alipay",
  "alipay-pc": "alipay",
  "alipay-wap": "alipay",
  wechat: "wechat",
  wepay: "wechat",
  paypal: "paypal",
};

function isObjectIdLike(id: string) {
  return /^[a-fA-F0-9]{24}$/.test(id);
}

async function findOrderById(id: string) {
  // Backward-compat: some deployments store `_id` as string.
  const byString = await db.onepay.findOne({ _id: id } as any);
  if (byString) return byString;
  if (isObjectIdLike(id)) {
    return db.onepay.findOne({ _id: new ObjectId(id) } as any);
  }
  return null;
}

function normalizeFields(input: unknown): OrderFields {
  if (Array.isArray(input)) return input.map(String).filter(Boolean);
  if (typeof input === "string") {
    const decoded = input.includes("%") ? decodeURIComponent(input) : input;
    return decoded
      .split("|")
      .map((part) => part.trim())
      .filter(Boolean);
  }
  return [];
}

function normalizePaymentMethods(input: unknown): PaymentMethod[] {
  const values = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? input
          .replaceAll(",", "|")
          .split("|")
          .map((part) => part.trim())
          .filter(Boolean)
      : [];
  const methods = new Set<PaymentMethod>();

  for (const value of values) {
    const method = PAYMENT_METHOD_ALIASES[String(value).trim().toLowerCase()];
    if (method) methods.add(method);
  }

  return [...methods];
}

function isPaymentMethodAllowed(order: any, method: PaymentMethod) {
  const allowed = normalizePaymentMethods(order?.paymentMethods);
  return allowed.length === 0 || allowed.includes(method);
}

function paymentMethodBlockedResponse(c: any, method: PaymentMethod) {
  return c.json(
    { status: false, code: 403, message: `该订单不支持 ${method} 支付` },
    403,
  );
}

async function createOrder(params: {
  fee: number;
  outTradeNo: string;
  redirectUrl: string;
  notifyUrl?: string;
  fields: OrderFields;
  paymentMethods: PaymentMethod[];
  title: string;
  email: string;
}) {
  const existing = await db.onepay.findOne({ outTradeNo: params.outTradeNo, kind: { $ne: SHARED_KIND } });
  if (existing) return existing;

  const { insertedId } = await db.onepay.insertOne({
    fee: params.fee,
    outTradeNo: params.outTradeNo,
    redirectUrl: params.redirectUrl,
    notifyUrl: params.notifyUrl || "",
    fields: params.fields,
    paymentMethods: params.paymentMethods,
    title: (params.title || "").replaceAll("null", ""),
    email: (params.email || "").replaceAll("null", ""),
    createdAt: new Date(),
  });

  const order = await db.onepay.findOne({ _id: insertedId });
  log.info("order.created", {
    orderId: order?._id?.toString(),
    outTradeNo: params.outTradeNo,
    fee: params.fee,
    fields: params.fields,
    paymentMethods: params.paymentMethods,
    hasNotifyUrl: Boolean(params.notifyUrl),
  });
  return order;
}

function getAlipaySdk() {
  return new AlipaySdk({
    appId: process.env.ALIPAY_APPID,
    privateKey: process.env.ALIPAY_PRIVATE_KEY,
    alipayPublicKey: process.env.ALIPAY_PLA_PUBLIC_KEY,
    signType: "RSA2",
  });
}

function getWepay() {
  return new Wepay(
    process.env.WEPAY_APPID,
    process.env.WEPAY_MCHID,
    process.env.WEPAY_SECRET,
  );
}

function getPayPalConfig() {
  const clientId = process.env.PAYPAL_CLIENT_ID || "";
  const clientSecret = process.env.PAYPAL_CLIENT_SECRET || "";
  if (!clientId || !clientSecret) return null;
  const baseUrl =
    process.env.PAYPAL_API_BASE ||
    (process.env.PAYPAL_MODE === "live"
      ? "https://api-m.paypal.com"
      : "https://api-m.sandbox.paypal.com");
  const currency = process.env.PAYPAL_CURRENCY || "USD";
  return { clientId, clientSecret, baseUrl, currency };
}

async function getPayPalAccessToken() {
  const config = getPayPalConfig();
  if (!config) return null;
  const auth = btoa(`${config.clientId}:${config.clientSecret}`);
  const body = new URLSearchParams({ grant_type: "client_credentials" }).toString();
  const res = await fetch(`${config.baseUrl}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });
  if (!res.ok) {
    const text = await res.text();
    log.error("paypal.token_failed", { status: res.status, body: text });
    return null;
  }
  const data = await res.json().catch(() => ({}));
  return data.access_token as string | undefined;
}

async function createPayPalOrder(order: any, host: string) {
  const config = getPayPalConfig();
  if (!config) return null;
  const accessToken = await getPayPalAccessToken();
  if (!accessToken) return null;

  if (order.kind===SHARED_KIND && order.currency!==config.currency) return null;
  const value = (Number(order?.fee || 0) / 100).toFixed(2);
  const payload = {
    intent: "CAPTURE",
    purchase_units: [
      {
        amount: { currency_code: config.currency, value },
        custom_id: order?.outTradeNo || order?._id?.toString(),
        invoice_id: order?._id?.toString(),
        description: order?.title || "OnePay order",
      },
    ],
    application_context: {
      brand_name: "OnePay",
      landing_page: "LOGIN",
      user_action: "PAY_NOW",
      return_url: `${host}/api/${order?._id?.toString()}/paypal-return`,
      cancel_url: `${host}/api/${order?._id?.toString()}/paypal-cancel`,
    },
  };

  const res = await fetch(`${config.baseUrl}/v2/checkout/orders`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      "PayPal-Request-Id": String(order._id),
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const text = await res.text();
    log.error("paypal.order_create_failed", { status: res.status, body: text });
    return null;
  }

  const data = await res.json().catch(() => ({}));
  const approvalUrl = data?.links?.find((link: any) => link?.rel === "approve")?.href;
  return { id: data?.id, status: data?.status, approvalUrl };
}

async function capturePayPalOrder(paypalOrderId: string) {
  const config = getPayPalConfig();
  if (!config) return null;
  const accessToken = await getPayPalAccessToken();
  if (!accessToken) return null;
  const res = await fetch(`${config.baseUrl}/v2/checkout/orders/${paypalOrderId}/capture`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
  });
  if (!res.ok) {
    const text = await res.text();
    log.error("paypal.capture_failed", { status: res.status, body: text });
    return null;
  }
  return res.json().catch(() => ({}));
}

async function verifyPayPalWebhook(params: {
  event: any;
  transmissionId: string;
  transmissionTime: string;
  transmissionSig: string;
  certUrl: string;
  authAlgo: string;
}) {
  const config = getPayPalConfig();
  const webhookId = process.env.PAYPAL_WEBHOOK_ID || "";
  if (!config || !webhookId) return false;

  const accessToken = await getPayPalAccessToken();
  if (!accessToken) return false;

  const payload = {
    auth_algo: params.authAlgo,
    cert_url: params.certUrl,
    transmission_id: params.transmissionId,
    transmission_sig: params.transmissionSig,
    transmission_time: params.transmissionTime,
    webhook_id: webhookId,
    webhook_event: params.event,
  };

  const res = await fetch(`${config.baseUrl}/v1/notifications/verify-webhook-signature`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const text = await res.text();
    log.error("paypal.webhook.verify_failed", { status: res.status, body: text });
    return false;
  }
  const data = await res.json().catch(() => ({}));
  return data?.verification_status === "SUCCESS";
}

export function createApp() {
  const app = new Hono();
  const corsHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      "Origin, Accept, X-Requested-With, Content-Type, Authorization, Access-Control-Request-Method, Access-Control-Request-Headers",
  };

  app.use("*", async (c, next) => {
    Object.entries(corsHeaders).forEach(([key, value]) => c.header(key, value));
    if (c.req.method === "OPTIONS") {
      return c.body(null, 204, corsHeaders);
    }
    await next();
  });

  app.use("*", async (c, next) => {
    const requestId = crypto.randomUUID();
    c.set("requestId", requestId);
    c.header("x-request-id", requestId);
    await next();
  });

  const requestLogger = logger();
  app.use("*", (c,next) => new URL(c.req.url).pathname.startsWith("/auth/oneauth/") ? next() : requestLogger(c,next));
  registerMerchantRoutes(app, db);

  app.onError((err, c) => {
    const requestId = c.get("requestId");
    log.error("request.error", {
      requestId,
      method: c.req.method,
      path: new URL(c.req.url).pathname,
      message: err?.message || String(err),
    });
    return c.json({ success: false, message: "Internal Server Error", requestId }, 500);
  });

  // --- API: create order ---
  app.get("/api/create-order", async (c) => {
    const fee = Number(c.req.query("fee") || 0);
    const redirectUrl = c.req.query("redirectUrl") || "";
    const notifyUrl = c.req.query("notifyUrl") || "";
    const outTradeNo = c.req.query("outTradeNo") || Date.now().toString();
    const email = c.req.query("email") || "";
    const title = c.req.query("title") || "";
    const fields = normalizeFields(c.req.query("fields") || "");
    const paymentMethods = normalizePaymentMethods(
      c.req.query("paymentMethods") || c.req.query("paymentMethod") || "",
    );

    if (outTradeNo.startsWith("OP2_")) return c.json({status:false,message:"保留的订单号前缀"},400);
    const order = await createOrder({
      fee,
      outTradeNo,
      redirectUrl,
      notifyUrl,
      fields,
      paymentMethods,
      title,
      email,
    });

    const host = process.env.HOST || new URL(c.req.url).origin;
    const paymentUrl = `${host}/pay?id=${order?._id?.toString()}`;
    log.info("checkout.redirect", { requestId: c.get("requestId"), orderId: order?._id?.toString() });
    return c.redirect(paymentUrl);
  });

  app.post("/api/create-order", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const fee = Number(body.fee || 0);
    const outTradeNo = String(body.outTradeNo || Date.now().toString());
    const redirectUrl = String(body.redirectUrl || "");
    const notifyUrl = String(body.notifyUrl || "");
    const title = String(body.title || "");
    const email = String(body.email || "");
    const fields = normalizeFields(body.fields);
    const paymentMethods = normalizePaymentMethods(body.paymentMethods || body.paymentMethod);

    if (outTradeNo.startsWith("OP2_")) return c.json({status:false,message:"保留的订单号前缀"},400);
    const order = await createOrder({
      fee,
      outTradeNo,
      redirectUrl,
      notifyUrl,
      fields,
      paymentMethods,
      title,
      email,
    });

    const host = process.env.HOST || new URL(c.req.url).origin;
    const paymentUrl = `${host}/pay?id=${order?._id?.toString()}`;
    log.info("checkout.created", { requestId: c.get("requestId"), orderId: order?._id?.toString() });
    return c.json({ paymentUrl, order });
  });

  // --- API: update order (optional extra fields) ---
  app.post("/api/update-order", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const id = body.id ? String(body.id) : "";
    if (!id) return c.json({ success: false, message: "id 不能为空" }, 400);

    const order = await findOrderById(id);
    if (!order) return c.json({ success: false, message: "订单不存在" }, 404);

    if (order.kind === SHARED_KIND || order.status === "paid") return c.json({success:false,message:"订单不可修改"},403);
    const locked = new Set(["_id","id","fee","outTradeNo","status","paidAt","createdAt","redirectUrl","notifyUrl","fields","paymentMethods","paymentMethod","kind","linkSlug","merchantEmail","currency","paypalOrderId","paypalStatus","paypalCaptureId","providerTransactionId","verifiedAt","__proto__","constructor","prototype"]);
    const allowed: string[] = Array.isArray(order.fields) ? order.fields.filter((k:string)=>/^[a-zA-Z][a-zA-Z0-9_]*$/.test(k)&&!locked.has(k)) : [];
    const update: Record<string, unknown> = {};
    for (const key of allowed) {
      if (key in body) update[key] = body[key];
    }

    await db.onepay.updateOne({ _id: order._id } as any, { $set: update });
    log.info("order.updated", {
      requestId: c.get("requestId"),
      orderId: String(order._id),
      keys: Object.keys(update),
    });
    return c.json({ success: true });
  });

  // --- API: query order ---
  app.get("/api/query-order", async (c) => {
    c.header("Cache-Control","no-store");
    const start = Date.now();
    const id = c.req.query("id");
    const outTradeNo = c.req.query("outTradeNo") || c.req.query("out_trade_no");
    const email = c.req.query("email");

    if (!id && !outTradeNo && !email) {
      return c.json(
        { status: false, code: 400, message: "id 或 outTradeNo/out_trade_no 或 email 不能为空" },
        400,
        { "Access-Control-Allow-Origin": "*" },
      );
    }

    const query: Record<string, unknown> = {};
    if (id) {
      query._id = isObjectIdLike(id) ? { $in: [id, new ObjectId(id)] } : id;
    }
    else if (outTradeNo) {
      query.outTradeNo = outTradeNo;
      query.status = "paid";
    } else if (email) {
      query.email = email;
      query.status = "paid";
    }

    if (!id) query.kind = { $ne: SHARED_KIND };
    const orders = (await db.onepay.find(query, { sort: { _id: -1 } }).toArray()).map(o=>o.kind===SHARED_KIND?publicOrder(o):o);
    log.info("order.queried", {
      requestId: c.get("requestId"),
      by: id ? "id" : outTradeNo ? "outTradeNo" : "email",
      count: orders.length,
      ms: Date.now() - start,
    });
    return c.json(
      { status: true, orders, order: orders[0] },
      200,
      { "Access-Control-Allow-Origin": "*" },
    );
  });

  // --- API: payment check (polling) ---
  app.get("/api/:id/check", async (c) => {
    const id = c.req.param("id");
    const order = await findOrderById(id);
    if (order?.status === "paid") {
      return c.json({ status: true, redirectUrl: order.redirectUrl });
    }
    return c.json({ status: false });
  });

  // --- API: WeChat notify (server-to-server) ---
  app.post("/api/:id/notify", async (c) => {
    const body = await c.req.text();
    let result: any = wepayHelper.fromXML(body);
    result = result.xml || result;

    const order = await findOrderById(c.req.param("id"));
    if (!order) {
      log.warn("wepay.notify.order_not_found", {
        requestId: c.get("requestId"),
        outTradeNo: result?.out_trade_no,
      });
      return c.text(
        `<xml>
            <return_code><![CDATA[FAIL]]></return_code>
            <return_msg><![CDATA[ORDER NOT FOUND]]></return_msg>
        </xml>`,
        200,
        { "Content-Type": "application/xml" },
      );
    }

    // Validate the actual provider result and immutable amount/order before any ledger transition.
    const validSignType = result.sign_type === "HMAC-SHA256" ? "HMAC-SHA256" : (!result.sign_type || result.sign_type === "MD5") ? "MD5" : "";
    const secret = process.env.WEPAY_SECRET || "";
    const confirmed = !!secret && !!validSignType && typeof result.sign === "string" &&
      safeEqual(result.sign.toUpperCase(), wepayHelper.sign(validSignType,result,secret)) &&
      result.return_code === "SUCCESS" && result.result_code === "SUCCESS" &&
      result.appid === process.env.WEPAY_APPID && result.mch_id === process.env.WEPAY_MCHID &&
      result.out_trade_no === order.outTradeNo && Number(result.total_fee) === Number(order.fee) &&
      typeof result.transaction_id === "string" && !!result.transaction_id &&
      isPaymentMethodAllowed(order,"wechat") && (order.kind !== SHARED_KIND || order.currency === "CNY");
    if (confirmed) {
      const updated = await db.onepay.updateOne(
        { _id: order._id, status: { $ne: "paid" } },
        { $set: { status: "paid", paidAt: new Date(), paymentMethod:"wechat", providerTransactionId:result.transaction_id } },
      );
      if (updated.modifiedCount > 0) {
        log.info("wepay.notify.paid", {
          requestId: c.get("requestId"),
          orderId: order._id?.toString(),
          outTradeNo: order.outTradeNo,
        });
        if (order.notifyUrl) {
          await fetch(order.notifyUrl, { method: "POST", body: JSON.stringify(order) });
        }
      }
    } else {
      log.warn("wepay.notify.failed", {
        requestId: c.get("requestId"),
        orderId: order._id?.toString(),
        outTradeNo: order.outTradeNo,
        return_code: result?.return_code,
      });
      return c.text("<xml><return_code><![CDATA[FAIL]]></return_code><return_msg><![CDATA[INVALID NOTIFICATION]]></return_msg></xml>",200,{"Content-Type":"application/xml"});
    }

    return c.text(
      `<xml>
        <return_code><![CDATA[SUCCESS]]></return_code>
        <return_msg><![CDATA[OK]]></return_msg>
      </xml>`,
      200,
      { "Content-Type": "application/xml" },
    );
  });

  // --- API: WeChat native order (QR code url) ---
  app.get("/api/:id/wepay-native", async (c) => {
    const id = c.req.param("id");
    const order = await findOrderById(id);
    if (!order) return c.json({ status: false, code: 404, message: "订单不存在" }, 404);
    if (!isPaymentMethodAllowed(order, "wechat")) {
      return paymentMethodBlockedResponse(c, "wechat");
    }

    if (order.status === "paid") return c.json({status:false,message:"订单已支付"},400);
    const wepay = getWepay();
    const host = process.env.HOST || new URL(c.req.url).origin;
    const options = {
      trade_type: "NATIVE",
      body: order.title || "onepay 支付",
      product_id: order.outTradeNo,
      out_trade_no: order.outTradeNo,
      total_fee: order.fee,
      spbill_create_ip: "127.0.0.1",
      notify_url: `${host}/api/${order._id.toString()}/notify`,
    };
    const result = await wepay.unifiedorder(options as any);
    return c.json({ status: true, result });
  });

  // --- API: Alipay (PC/WAP) ---
  app.get("/api/:id/alipay-pc", async (c) => {
    const id = c.req.param("id");
    const order = await findOrderById(id);
    if (!order) return c.json({ status: false, message: "订单不存在" }, 404);
    if (order.status === "paid") return c.json({ status: false, message: "订单已支付" }, 400);
    if (!isPaymentMethodAllowed(order, "alipay")) {
      return paymentMethodBlockedResponse(c, "alipay");
    }

    const alipaySdk = getAlipaySdk();
    const host = process.env.HOST || new URL(c.req.url).origin;
    const html = await alipaySdk.pageExecute("alipay.trade.page.pay", {
      bizContent: {
        out_trade_no: order._id.toString(),
        total_amount: order.fee / 100,
        subject: order.title || "订单支付",
        body: order.body || "-",
        product_code: "FAST_INSTANT_TRADE_PAY",
      },
      notifyUrl: `${host}/api/${id}/alipay-notify`,
      returnUrl: order.redirectUrl || "",
    });

    return c.html(html);
  });

  app.get("/api/:id/alipay-wap", async (c) => {
    const id = c.req.param("id");
    const order = await findOrderById(id);
    if (!order) return c.json({ status: false, message: "订单不存在" }, 404);
    if (order.status === "paid") return c.json({ status: false, message: "订单已支付" }, 400);
    if (!isPaymentMethodAllowed(order, "alipay")) {
      return paymentMethodBlockedResponse(c, "alipay");
    }

    const alipaySdk = getAlipaySdk();
    const host = process.env.HOST || new URL(c.req.url).origin;
    const html = await alipaySdk.pageExecute("alipay.trade.wap.pay", {
      bizContent: {
        out_trade_no: order._id.toString(),
        total_amount: order.fee / 100,
        subject: order.title || "订单支付",
        body: order.body || "-",
        product_code: "QUICK_WAP_WAY",
      },
      notifyUrl: `${host}/api/${id}/alipay-notify`,
      returnUrl: order.redirectUrl || "",
    });

    return c.html(html);
  });

  app.post("/api/:id/alipay-notify", async (c) => {
    const id = c.req.param("id");
    const order = await findOrderById(id);
    if (!order) return c.json({ success: false, message: "订单不存在" }, 404);
    const body = await c.req.parseBody().catch(() => ({}));
    let verified=false;
    try { verified = getAlipaySdk().checkNotifySignV2(body as any); } catch {}
    const confirmed=verified && body.app_id===process.env.ALIPAY_APPID &&
      body.out_trade_no===String(order._id) && ["TRADE_SUCCESS","TRADE_FINISHED"].includes(String(body.trade_status)) &&
      cents(body.total_amount)===Number(order.fee) && typeof body.trade_no==="string" && !!body.trade_no &&
      isPaymentMethodAllowed(order,"alipay") && (order.kind!==SHARED_KIND||order.currency==="CNY");
    if(!confirmed)return c.text("failure",400);
    const result=await db.onepay.updateOne({_id:order._id,status:{$ne:"paid"}} as any,
      {$set:{status:"paid",paidAt:new Date(),paymentMethod:"alipay",providerTransactionId:body.trade_no}});
    if(result.modifiedCount>0) {
      log.info("alipay.notify.paid",{orderId:String(order._id)});
      if(order.notifyUrl)await fetch(order.notifyUrl,{method:"POST",body:JSON.stringify(order)});
    }
    return c.text("success");
  });

  // --- API: PayPal (redirect) ---
  app.get("/api/:id/paypal-start", async (c) => {
    const id = c.req.param("id");
    const order = await findOrderById(id);
    if (!order) return c.json({ status: false, message: "订单不存在" }, 404);
    if (order.status === "paid") return c.json({ status: false, message: "订单已支付" }, 400);
    if (!isPaymentMethodAllowed(order, "paypal")) {
      return paymentMethodBlockedResponse(c, "paypal");
    }

    const host = process.env.HOST || new URL(c.req.url).origin;
    const created = await createPayPalOrder(order, host);
    if (!created?.approvalUrl) {
      return c.json({ status: false, message: "创建 PayPal 订单失败" }, 500);
    }

    await db.onepay.updateOne(
      { _id: order._id } as any,
      { $set: { paypalOrderId: created.id, paypalStatus: created.status } },
    );
    log.info("paypal.order.created", {
      requestId: c.get("requestId"),
      orderId: order._id?.toString(),
      paypalOrderId: created.id,
    });

    return c.redirect(created.approvalUrl);
  });

  app.get("/api/:id/paypal-return", async (c) => {
    const id = c.req.param("id");
    const paypalOrderId = c.req.query("token") || "";
    const order = await findOrderById(id);
    if (!order) return c.json({ status: false, message: "订单不存在" }, 404);
    if (!paypalOrderId) return c.json({ status: false, message: "缺少 PayPal 订单号" }, 400);

    if (order.status === "paid") {
      if (order.redirectUrl) return c.redirect(order.redirectUrl);
      return c.html("<h2>支付成功</h2>");
    }

    if (!order.paypalOrderId || order.paypalOrderId !== paypalOrderId || !isPaymentMethodAllowed(order,"paypal")) return c.json({status:false,message:"PayPal 订单不匹配"},400);
    const capture = await capturePayPalOrder(paypalOrderId);
    const captureId =
      capture?.purchase_units?.[0]?.payments?.captures?.[0]?.id ||
      capture?.purchase_units?.[0]?.payments?.authorizations?.[0]?.id;
    const captureStatus =
      capture?.status ||
      capture?.purchase_units?.[0]?.payments?.captures?.[0]?.status ||
      capture?.purchase_units?.[0]?.payments?.authorizations?.[0]?.status;

    if (!paypalCaptureMatches(order,capture,paypalOrderId,order.currency||getPayPalConfig()?.currency||"")) {
      log.warn("paypal.capture.not_completed", {
        requestId: c.get("requestId"),
        orderId: order._id?.toString(),
        paypalOrderId,
        captureStatus,
      });
      return c.json({ status: false, message: "PayPal 付款未完成" }, 400);
    }

    const updated = await db.onepay.updateOne(
      { _id: order._id, status: { $ne: "paid" } } as any,
      {
        $set: {
          status: "paid",
          paidAt: new Date(),
          paypalOrderId,
          paypalCaptureId: captureId,
          paymentMethod:"paypal",
        },
      },
    );
    if (updated.modifiedCount > 0) {
      log.info("paypal.capture.paid", {
        requestId: c.get("requestId"),
        orderId: order._id?.toString(),
        paypalOrderId,
      });
      if (order.notifyUrl) {
        await fetch(order.notifyUrl, { method: "POST", body: JSON.stringify(order) });
      }
    }

    if (order.redirectUrl) return c.redirect(order.redirectUrl);
    return c.html("<h2>支付成功</h2>");
  });

  app.get("/api/:id/paypal-cancel", async (c) => {
    const id = c.req.param("id");
    const order = await findOrderById(id);
    if (!order) return c.json({ status: false, message: "订单不存在" }, 404);
    const host = process.env.HOST || new URL(c.req.url).origin;
    return c.redirect(`${host}/pay?id=${order._id.toString()}`);
  });

  // --- API: PayPal webhook (server-to-server) ---
  app.post("/api/paypal-webhook", async (c) => {
    const event = await c.req.json().catch(() => ({}));

    const transmissionId = c.req.header("paypal-transmission-id") || "";
    const transmissionTime = c.req.header("paypal-transmission-time") || "";
    const transmissionSig = c.req.header("paypal-transmission-sig") || "";
    const certUrl = c.req.header("paypal-cert-url") || "";
    const authAlgo = c.req.header("paypal-auth-algo") || "";

    const verified = await verifyPayPalWebhook({
      event,
      transmissionId,
      transmissionTime,
      transmissionSig,
      certUrl,
      authAlgo,
    });

    if (!verified) {
      log.warn("paypal.webhook.invalid", {
        requestId: c.get("requestId"),
        transmissionId,
        eventType: event?.event_type,
      });
      return c.json({ status: false }, 400);
    }

    const eventType = String(event?.event_type || "");
    if (eventType !== "PAYMENT.CAPTURE.COMPLETED") {
      return c.json({ status: true });
    }

    const paypalOrderId = event?.resource?.supplementary_data?.related_ids?.order_id || "";
    const invoiceId = event?.resource?.invoice_id || "";

    let order = null as any;
    if (invoiceId) order = await findOrderById(String(invoiceId));
    if (!order && paypalOrderId) {
      order = await db.onepay.findOne({ paypalOrderId });
    }
    if (!order) {
      log.warn("paypal.webhook.order_not_found", {
        requestId: c.get("requestId"),
        paypalOrderId,
        invoiceId,
      });
      return c.json({ status: true });
    }

    if (!isPaymentMethodAllowed(order,"paypal") || !paypalWebhookMatches(order,event.resource,order.currency||getPayPalConfig()?.currency||"")) return c.json({status:false},400);
    const captureId = event?.resource?.id;
    const updated = await db.onepay.updateOne(
      { _id: order._id, status: { $ne: "paid" } } as any,
      {
        $set: {
          status: "paid",
          paidAt: new Date(),
          paypalOrderId: paypalOrderId || order.paypalOrderId,
          paypalCaptureId: captureId,
          paymentMethod:"paypal",
        },
      },
    );
    if (updated.modifiedCount > 0) {
      log.info("paypal.webhook.paid", {
        requestId: c.get("requestId"),
        orderId: order._id?.toString(),
        paypalOrderId: paypalOrderId || order.paypalOrderId,
        paypalCaptureId: captureId,
      });
      if (order.notifyUrl) {
        await fetch(order.notifyUrl, { method: "POST", body: JSON.stringify(order) });
      }
    }

    return c.json({ status: true });
  });

  // --- Static files ---
  app.get("/daisyui.css", serveStatic({path:"./public/daisyui.css"}));
  app.get("/merchant.css", serveStatic({path:"./public/merchant.css"}));
  app.get("/llms.txt", serveStatic({ path: "./public/llms.txt" }));

  // Client assets (built by Vite)
  app.use("/assets/*", serveStatic({ root: "./dist/client" }));
  app.use("/favicon.svg", serveStatic({ path: "./public/favicon.svg" }));

  // SPA fallback
  app.get("*", serveStatic({ path: "./dist/client/index.html" }));

  return app;
}
