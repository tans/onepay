<script lang="ts">
  export let navigate: (href: string) => void;
</script>

<div class="container">
  <div class="card col">
    <h1 style="margin: 0; font-size: 36px;">欢迎使用 OnePay 收银台</h1>
    <div class="muted">让不同产品使用统一的支付后台</div>

    <div class="row" style="margin-top: 8px;">
      <a class="btn ghost" href="https://github.com/tans/onepay" target="_blank" rel="noreferrer">
        Github
      </a>
      <button class="btn secondary" on:click={() => navigate("/pay?id=YOUR_ORDER_ID")}>
        打开收银台（示例）
      </button>
    </div>

    <div class="card col" style="background: #f1f5f9; border-color: #e2e8f0;">
      <div style="font-weight: 700;">快速接入</div>
      <div class="muted">创建订单 → 跳转收银台 → 轮询或回调获取结果</div>
      <div class="muted">
        文档：<a href="/llms.txt">/llms.txt</a>
      </div>
    </div>
  </div>
</div>

