<script lang="ts">
    let creating = false;
    let error = "";

    async function createDemoOrder() {
        creating = true;
        error = "";
        try {
            const baseUrl = window.location.origin;
            const outTradeNo = `DEMO_${Date.now()}`;
            const res = await fetch("/api/create-order", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    fee: 1,
                    outTradeNo,
                    title: "0.01元 统一收银台",
                    redirectUrl: `${baseUrl}/`,
                }),
            });
            if (!res.ok) throw new Error(`创建订单失败 (${res.status})`);
            const data = await res.json();
            if (!data?.paymentUrl)
                throw new Error("创建订单失败：缺少 paymentUrl");
            window.location.href = data.paymentUrl;
        } catch (e: any) {
            error = e?.message || "创建订单失败";
        } finally {
            creating = false;
        }
    }
</script>

<div class="container">
    <div class="card col">
        <h1 style="margin: 0; font-size: 18px;">欢迎使用 OnePay 收银台</h1>
        <div class="muted">让不同产品使用统一的支付后台</div>

        <div class="row" style="margin-top: 8px;">
            <a class="btn" href="/merchant">商家登录</a>
            <a
                class="btn ghost"
                href="https://github.com/tans/onepay"
                target="_blank"
                rel="noreferrer"
            >
                Github
            </a>
            <button
                class="btn secondary"
                disabled={creating}
                on:click={createDemoOrder}
            >
                {creating ? "创建订单中…" : "打开收银台（示例）"}
            </button>
        </div>

        {#if error}
            <div class="muted" style="color:#b91c1c;">{error}</div>
        {/if}

        <div
            class="card col"
            style="background: #f1f5f9; border-color: #e2e8f0;"
        >
            <div style="font-weight: 700;">快速接入</div>
            <div class="muted">创建订单 → 跳转收银台 → 轮询或回调获取结果</div>
            <div class="muted">
                文档：<a href="/llms.txt">/llms.txt</a>
            </div>
        </div>
    </div>
</div>
