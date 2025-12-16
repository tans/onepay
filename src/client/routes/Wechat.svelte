<script lang="ts">
  import { onMount } from "svelte";
  import QRCode from "qrcode";

  export let id: string;

  let loading = true;
  let error = "";
  let qrDataUrl = "";

  async function loadQr() {
    try {
      const res = await fetch(`/api/${encodeURIComponent(id)}/wepay-native`);
      const data = await res.json();
      const codeUrl = data?.result?.code_url;
      if (!codeUrl) throw new Error("获取二维码失败");
      qrDataUrl = await QRCode.toDataURL(codeUrl, { margin: 1, width: 240 });
    } catch (e: any) {
      error = e?.message || "加载失败";
    } finally {
      loading = false;
    }
  }

  async function poll() {
    const res = await fetch(`/api/${encodeURIComponent(id)}/check`);
    const data = await res.json();
    if (data.status) {
      window.location.href = data.redirectUrl;
      return;
    }
    setTimeout(poll, 1000);
  }

  onMount(async () => {
    await loadQr();
    await poll();
  });
</script>

<div class="container">
  <div class="card col" style="max-width: 420px; margin: 0 auto; text-align: center;">
    <div style="font-size: 18px; font-weight: 800;">微信扫码支付</div>
    {#if loading}
      <div class="muted">加载中…</div>
    {:else if error}
      <div style="font-weight: 700;">{error}</div>
    {:else}
      <img
        alt="wechat qrcode"
        src={qrDataUrl}
        style="width: 240px; height: 240px; margin: 0 auto;"
      />
      <div class="muted">微信扫一扫</div>
    {/if}
  </div>
</div>
