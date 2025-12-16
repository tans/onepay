import { createApp } from "./app";

const app = createApp();

Bun.serve({
  port: Number(Bun.env.PORT || 3000),
  fetch: app.fetch,
});

console.log(`OnePay server running on http://localhost:${Bun.env.PORT || 3000}`);

