<script lang="ts">
  import { onMount } from "svelte";
  import Home from "./routes/Home.svelte";
  import Pay from "./routes/Pay.svelte";
  import Wechat from "./routes/Wechat.svelte";

  type Route =
    | { name: "home" }
    | { name: "pay"; id: string | null }
    | { name: "wechat"; id: string };

  let route: Route = { name: "home" };

  function parseRoute(): Route {
    const url = new URL(window.location.href);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (path === "/") return { name: "home" };
    if (path === "/pay") return { name: "pay", id: url.searchParams.get("id") };

    const matchWechat = path.match(/^\/pay\/([^/]+)$/);
    if (matchWechat) return { name: "wechat", id: matchWechat[1] };

    return { name: "home" };
  }

  function sync() {
    route = parseRoute();
  }

  function navigate(href: string) {
    history.pushState({}, "", href);
    sync();
  }

  onMount(() => {
    sync();
    // Public homepage only. Never load a third-party script on payment or credential pages.
    const url = new URL(window.location.href);
    if (url.hostname === "onepay.minapp.xin" && url.pathname === "/" && !url.search && !url.hash && navigator.doNotTrack !== "1") {
      let referrer = "";
      try {
        const ref = new URL(document.referrer);
        if (ref.origin !== url.origin && /^https?:$/.test(ref.protocol)) referrer = ref.origin;
      } catch {}
      void fetch("https://umami.minapp.xin/api/send", {
        method: "POST", credentials: "omit", referrerPolicy: "no-referrer", keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "event", payload: {
          website: "cf8d1b45-f044-5cf5-b16f-80ebd6da145d", hostname: url.hostname,
          url: "/", title: "OnePay", referrer, language: navigator.language,
          screen: `${window.screen.width}x${window.screen.height}`,
        } }),
      }).catch(() => {});
    }
  });
</script>

<svelte:window on:popstate={sync} />

{#if route.name === "home"}
  <Home />
{:else if route.name === "pay"}
  <Pay {navigate} id={route.id} />
{:else if route.name === "wechat"}
  <Wechat id={route.id} />
{/if}
