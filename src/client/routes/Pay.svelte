<script lang="ts">
  import { onMount } from "svelte";

  export let id: string | null;
  export let navigate: (href: string) => void;

  type Order = any;
  type PaymentMethod = "alipay" | "wechat" | "paypal";

  let loading = true;
  let error = "";
  let order: Order = null;

  let isMobile = false;
  let payWay: "alipay-pc" | "alipay-wap" | "wechat" | "paypal" = "alipay-pc";

  let email = "";
  let ship = { address: "", name: "", phone: "" };

  function hasField(field: string) {
    return Array.isArray(order?.fields) && order.fields.includes(field);
  }

  function isPaymentAllowed(method: PaymentMethod) {
    const methods = Array.isArray(order?.paymentMethods) ? order.paymentMethods : [];
    return methods.length === 0 || methods.includes(method);
  }

  function selectDefaultPayWay() {
    if (isPaymentAllowed("alipay")) {
      payWay = isMobile ? "alipay-wap" : "alipay-pc";
    } else if (isPaymentAllowed("paypal")) {
      payWay = "paypal";
    } else if (isPaymentAllowed("wechat")) {
      payWay = "wechat";
    }
  }

  async function load() {
    if (!id) {
      loading = false;
      error = "缺少订单 id（请使用 /pay?id=... 打开）";
      return;
    }

    try {
      const res = await fetch(`/api/query-order?id=${encodeURIComponent(id)}`);
      const data = await res.json();
      order = data.order;
      if (!order) error = "订单不存在";
      if (order?.status === "paid" && order?.currency && order?.redirectUrl) { location.replace(order.redirectUrl); return; }
      email = order?.email || "";
      ship = order?.ship || ship;
      if (order) selectDefaultPayWay();
    } catch (e: any) {
      error = e?.message || "加载失败";
    } finally {
      loading = false;
    }
  }

  async function updateExtraFields() {
    if (!order?.fields?.length) return;
    await fetch("/api/update-order", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: order._id, email, ship }),
    });
  }

  async function pay() {
    if (!order) return;

    if (hasField("email") && !email) {
      alert("请输入邮箱");
      return;
    }
    if (hasField("ship") && (!ship.address || !ship.name || !ship.phone)) {
      alert("请填写完整收货信息");
      return;
    }

    await updateExtraFields();

    if (payWay.startsWith("alipay") && !isPaymentAllowed("alipay")) {
      alert("该订单不支持支付宝");
      return;
    }
    if (payWay === "wechat" && !isPaymentAllowed("wechat")) {
      alert("该订单不支持微信支付");
      return;
    }
    if (payWay === "paypal" && !isPaymentAllowed("paypal")) {
      alert("该订单不支持 PayPal");
      return;
    }

    if (payWay === "alipay-pc") location.href = `/api/${order._id}/alipay-pc`;
    if (payWay === "alipay-wap") location.href = `/api/${order._id}/alipay-wap`;
    if (payWay === "wechat") navigate(`/pay/${order._id}`);
    if (payWay === "paypal") location.href = `/api/${order._id}/paypal-start`;
  }

  onMount(() => {
    isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(
      navigator.userAgent,
    );
    if (isMobile) payWay = "alipay-wap";
    load();
  });
</script>

<div class="container">
  <div class="card col" style="max-width: 420px; margin: 0 auto;">
    {#if loading}
      <div class="muted">加载中…</div>
    {:else if error}
      <div style="font-weight: 700;">{error}</div>
      <div class="muted" style="margin-top: 8px;">
        你可以先调用 <code>/api/create-order</code> 创建订单，再跳转到 <code>/pay?id=...</code>。
      </div>
    {:else}
      <div style="text-align: center;">
        <div style="font-size: 18px; font-weight: 650;">{order?.title || "收银台"}</div>
        <div style="font-size: 20px; font-weight: 700; color: #202522; margin-top: 10px;">
          {order?.currency ? order.currency + " " + (order.fee / 100).toFixed(2) : order?.fee / 100 + " 元"}
        </div>
      </div>

      {#if hasField("email")}
        <div class="col" style="gap: 6px;">
          <div class="muted">邮箱</div>
          <input bind:value={email} placeholder="请输入邮箱" />
        </div>
      {/if}

      {#if hasField("ship")}
        <div class="col" style="gap: 6px;">
          <div class="muted">收货地址</div>
          <input bind:value={ship.address} placeholder="请输入收货地址" />
          <div class="muted">收货人</div>
          <input bind:value={ship.name} placeholder="请输入收货人" />
          <div class="muted">联系电话</div>
          <input bind:value={ship.phone} placeholder="请输入联系电话" />
        </div>
      {/if}

      <div class="col" style="gap: 8px;">
        <div class="muted">选择支付方式</div>
        <div class="pay-grid">
          {#if isPaymentAllowed("alipay")}
          <button
            class="pay-option"
            on:click={() => {
              payWay = isMobile ? "alipay-wap" : "alipay-pc";
              pay();
            }}
          >
            <span class="pay-icon alipay" aria-hidden="true">
              <svg viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg">
                <path d="M789 610.3c-38.7-12.9-90.7-32.7-148.5-53.6 34.8-60.3 62.5-129 80.7-203.6H530.5v-68.6h233.6v-38.3H530.5V132h-95.4c-16.7 0-16.7 16.5-16.7 16.5v97.8H182.2v38.3h236.3v68.6H223.4v38.3h378.4c-13.8 47.6-32.4 92.3-54.5 132.9-122.8-40.4-253.8-73.2-336.1-53-52.6 13-86.5 36.1-106.5 60.3-91.4 111-25.9 279.6 167.2 279.6C386 811.2 496 747.6 581.2 643 708.3 704 960 808.7 960 808.7V659.4s-31.6-2.5-171-49.1zM253.9 746.6c-150.5 0-195-118.3-120.6-183.1 24.8-21.9 70.2-32.6 94.4-35 89.4-8.8 172.2 25.2 269.9 72.8-68.8 89.5-156.3 145.3-243.7 145.3z" />
              </svg>
            </span>
            <span class="pay-text">
              <span class="pay-title">支付宝</span>
              <span class="pay-desc">自动适配设备</span>
            </span>
          </button>
          {/if}
          {#if isPaymentAllowed("paypal")}
          <button
            class="pay-option"
            on:click={() => {
              payWay = "paypal";
              pay();
            }}
          >
            <span class="pay-icon paypal" aria-hidden="true">
              <svg viewBox="0 0 1050 1024" xmlns="http://www.w3.org/2000/svg">
                <path d="M880.64 130.784c25.696 12.576 48.096 30.496 64.512 52.48 34.528 46.304 44.224 109.376 28.832 187.456-15.552 79.04-50.4 145.728-101.152 194.048-9.28 9.696-19.232 18.752-29.792 27.072-54.368 42.816-123.008 65.44-198.496 65.44l-12.128 0L404.448 657.28 339.872 960l-132.416 0 10.08-46.304 46.144 0 64.576-302.72 188.256 0c180.256 0 330.944-111.072 371.264-299.936C933.472 97.216 780.16 0 648.352 0L199.072 0 0 913.696l152.032 0L128 1024l263.648 0 64.576-302.72 188.256 0c180.256 0 330.944-111.072 371.264-299.936C1049.472 263.648 974.944 169.408 880.64 130.784zM422.336 186.08l129.12 0c64.576 0 107.616 55.552 88.8 124.96-16.128 69.44-83.392 124.96-150.624 124.96l-123.744 0L422.336 186.08z" />
              </svg>
            </span>
            <span class="pay-text">
              <span class="pay-title">PayPal</span>
              <span class="pay-desc">信用卡或余额</span>
            </span>
          </button>
          {/if}
          {#if isPaymentAllowed("wechat")}
          <button
            class="pay-option"
            on:click={async () => {
              if (!order) return;
              if (hasField("email") && !email) {
                alert("请输入邮箱");
                return;
              }
              if (hasField("ship") && (!ship.address || !ship.name || !ship.phone)) {
                alert("请填写完整收货信息");
                return;
              }
              await updateExtraFields();
              window.location.href = `/pay/${order._id}`;
            }}
          >
            <span class="pay-icon wechat" aria-hidden="true">
              <svg viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg">
                <path d="M372.416 630.752a34.144 34.144 0 0 1-45.152-13.664l-2.208-4.864-93.216-202.848a17.248 17.248 0 0 1-1.632-7.136 17.024 17.024 0 0 1 27.296-13.568l109.984 77.664a51.2 51.2 0 0 0 45.472 5.184L930.24 243.2C837.536 134.816 684.8 64 512 64 229.216 64 0 253.44 0 487.168c0 127.488 68.992 242.272 176.896 319.84 8.672 6.112 14.368 16.192 14.368 27.552 0 3.744-0.832 7.2-1.792 10.784l-23.104 85.344c-1.056 4-2.72 8.192-2.72 12.384 0 9.344 7.648 16.928 17.056 16.928 3.712 0 6.72-1.376 9.856-3.168l112.096-64.16c8.448-4.832 17.344-7.808 27.2-7.808 5.216 0 10.272 0.8 15.04 2.24a610.56 610.56 0 0 0 167.136 23.2c282.752 0 512-189.472 512-423.168 0-70.784-21.152-137.44-58.336-196.096L372.448 630.752z" />
              </svg>
            </span>
            <span class="pay-text">
              <span class="pay-title">微信支付</span>
              <span class="pay-desc">扫码完成付款</span>
            </span>
          </button>
          {/if}
        </div>
        <div class="muted" style="text-align: center;">支付成功后将自动跳转</div>
      </div>
    {/if}
  </div>
</div>
