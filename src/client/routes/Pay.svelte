<script lang="ts">
  import { onMount } from "svelte";

  export let id: string | null;
  export let navigate: (href: string) => void;

  type Order = any;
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
      email = order?.email || "";
      ship = order?.ship || ship;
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
        <div style="font-size: 22px; font-weight: 800;">{order?.title || "收银台"}</div>
        <div style="font-size: 20px; font-weight: 900; color: #b91c1c; margin-top: 10px;">
          {order?.fee / 100} 元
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
        <div class="row" style="justify-content: center; flex-wrap: wrap;">
          <button
            class="btn"
            style="min-width: 160px;"
            on:click={() => {
              payWay = isMobile ? "alipay-wap" : "alipay-pc";
              pay();
            }}
          >
            支付宝支付
          </button>
          <button
            class="btn"
            style="min-width: 160px;"
            on:click={() => {
              payWay = "paypal";
              pay();
            }}
          >
            PayPal 支付
          </button>
          <button
            class="btn secondary"
            style="min-width: 160px;"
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
            微信扫码支付
          </button>
        </div>
        <div class="muted" style="text-align: center;">支付成功后将自动跳转</div>
      </div>
    {/if}
  </div>
</div>
