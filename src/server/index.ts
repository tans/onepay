import { createApp } from "./app";
import db from "../lib/db";
import { log } from "./log";

const app = createApp();

db.connect()
  .then(() => log.info("db.connected"))
  .catch((err) =>
    log.error("db.connect_failed", { message: err?.message || String(err) }),
  );

Bun.serve({
  port: Number(Bun.env.PORT || 3000),
  fetch: app.fetch,
});

console.log(`OnePay server running on http://localhost:${Bun.env.PORT || 3000}`);
