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
