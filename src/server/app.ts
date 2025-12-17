import { Hono } from "hono";
import { logger } from "hono/logger";
import { serveStatic } from "hono/bun";
import { ObjectId } from "mongodb";
import { AlipaySdk } from "alipay-sdk";
import db from "../lib/db";
import Wepay from "../lib/wepay";
import wepayHelper from "../lib/wepay/helper";
import { log } from "./log";

type OrderFields = Array<string>;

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

async function createOrder(params: {
  fee: number;
  outTradeNo: string;
  redirectUrl: string;
  notifyUrl?: string;
  fields: OrderFields;
  title: string;
  email: string;
}) {
  const existing = await db.onepay.findOne({ outTradeNo: params.outTradeNo });
  if (existing) return existing;

  const { insertedId } = await db.onepay.insertOne({
    fee: params.fee,
    outTradeNo: params.outTradeNo,
    redirectUrl: params.redirectUrl,
    notifyUrl: params.notifyUrl || "",
    fields: params.fields,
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

export function createApp() {
  const app = new Hono();

  app.use("*", async (c, next) => {
    const requestId = crypto.randomUUID();
    c.set("requestId", requestId);
    c.header("x-request-id", requestId);
    await next();
  });

  app.use("*", logger());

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

    const order = await createOrder({
      fee,
      outTradeNo,
      redirectUrl,
      notifyUrl,
      fields,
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

    const order = await createOrder({
      fee,
      outTradeNo,
      redirectUrl,
      notifyUrl,
      fields,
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

    const allowed: string[] = Array.isArray(order.fields) ? order.fields : [];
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
  app.options("/api/query-order", (c) => {
    return c.body(null, 204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers":
        "Access-Control-Allow-Headers, Access-Control-Allow-Origin, Origin, Accept, X-Requested-With, Content-Type, Access-Control-Request-Method, Access-Control-Request-Headers",
    });
  });

  app.get("/api/query-order", async (c) => {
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

    const orders = await db.onepay.find(query, { sort: { _id: -1 } }).toArray();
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

    const order = await db.onepay.findOne({ outTradeNo: result.out_trade_no });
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

    if (result.return_code === "SUCCESS") {
      const updated = await db.onepay.updateOne(
        { _id: order._id, status: { $ne: "paid" } },
        { $set: { status: "paid", paidAt: new Date() } },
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
    if (order.status === "paid") return c.json({ success: false, message: "订单已支付" }, 400);

    // Alipay sends x-www-form-urlencoded; keep it parsed but don't expose.
    await c.req.parseBody().catch(() => ({}));

    await db.onepay.updateOne(
      { _id: order._id },
      { $set: { status: "paid", paidAt: new Date() } },
    );
    log.info("alipay.notify.paid", {
      requestId: c.get("requestId"),
      orderId: order._id?.toString(),
      outTradeNo: order.outTradeNo,
    });
    if (order.notifyUrl) {
      await fetch(order.notifyUrl, { method: "POST", body: JSON.stringify(order) });
    }

    return c.json({ success: true });
  });

  // --- Static files ---
  app.get("/llms.txt", serveStatic({ path: "./public/llms.txt" }));

  // Client assets (built by Vite)
  app.use("/assets/*", serveStatic({ root: "./dist/client" }));
  app.use("/favicon.svg", serveStatic({ path: "./public/favicon.svg" }));

  // SPA fallback
  app.get("*", serveStatic({ path: "./dist/client/index.html" }));

  return app;
}
