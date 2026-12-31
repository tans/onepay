# 欢迎使用 OnePay收银台

让不同产品使用统一的支付后台


### 快速部署

- Bun + Hono + Svelte：一套接口 + 一个收银台页面。

### 多种支付方式

- 集成微信支付、支付宝、PayPal 等。

## 主要功能

- 每次开发新产品，都需要重新开发支付后台，成本高，维护难。
- 通过 OnePay，可以轻松集成多种支付方式，让不同产品使用统一的支付后台。
- 免去重复的开发，避免密钥泄露风险，统一管理支付渠道。

## 使用步骤

### 步骤 1: 部署 OnePay

- 部署到任意可运行 Bun 的平台
- 配置环境变量

```
# 主机
HOST=https://域名

# 微信支付
WEPAY_APPID=公众号appid
WEPAY_MCHID=商户号
WEPAY_SECRET=商户密钥

# 数据库
MONGODB_URI=mongodb://用户名:密码@主机:端口/数据库名?authSource=数据库名
MONGO_DB=数据库名

# PayPal
# PAYPAL_MODE=sandbox 或 live（默认 sandbox）
PAYPAL_CLIENT_ID=你的ClientID
PAYPAL_CLIENT_SECRET=你的ClientSecret
PAYPAL_CURRENCY=USD
PAYPAL_WEBHOOK_ID=你的WebhookID
```

本地开发：

```bash
bun install
bun run dev
```

构建（生成前端静态文件到 `dist/client`）：

```bash
bun run build
bun run start
```

### 统计支付数据

> 统计 MongoDB `onepay` 集合的订单/支付数据（按时间范围过滤、按维度分组、支持 table/json/csv 输出）。

```bash
bun run stats:pay --from 2025-01-01 --to 2025-01-31
bun run stats:pay --status all --group-by status
bun run stats:pay --from 2025-01-01 --to 2025-01-02 --group-by hour
bun run stats:pay --group-by email --format csv > paid_by_email.csv
```

### 步骤 2: 创建支付订单

- 跳转到 `HOST/api/create-order`

#### 参数:

- `fee`: 单位为分，100 表示 1元
- `redirectUrl`: 支付完成后跳转的地址

### 步骤 3: 获取支付结果

- 回调: 创建订单时传入的回调地址参数 `notifyUrl`
- 轮询: 根据订单号查询支付结果

## API 文档

### 创建订单 `/api/create-order`

- `fee`: 单位为分，100 表示 1元
- `redirectUrl`: 支付完成后跳转的地址
- `notifyUrl`: 支付结果回调地址

### 查询订单 `/api/query-order`

- `outTradeNo`: 订单号

## v0.2.0 合作商家模式（可选）
现有独立部署与旧接口不变。平台运营者仅为授权合作销售的本平台产品登记商家，配置固定金额、支付渠道/币种及收款入口；非持牌主体不要代无关第三方收取、归集或划转资金。该模式只做订单归属与成交记录，不提供支付账户、余额、提现、分账或资金结算。

配置以下环境变量（仅部署者设置，不提交实际邮箱或密钥）：

```
HOST=https://onepay.example.com
ONEPAY_ONEAUTH_ISSUER=https://oneauth.minapp.xin
ONEPAY_ADMIN_EMAILS=admin@example.com
```

- 管理员访问 /admin，通过 OneAuth 登录。登记合作商家（已验证邮箱）并为产品创建固定收款入口 /p/:slug，可固定归属商家或让消费者选填已登记合作商家邮箱。登记不对消费者开放。
- 商家访问 /merchant，只能查看自己的收款入口和已付款订单。共享入口可按邮箱归属；专属入口归属固定，不允许通过请求更改。消费者访问收款链接免登录，完成付款后查看 /receipt/:id。
- 商家可在自己的程序里放置平台分配的固定收款链接 `/p/:slug`（消费者打开链接即可付款，无需登录）；专属入口自动归属该商家，共享入口由购买人选填已登记商家邮箱。已有独立产品程序可按上文的 `POST /api/create-order` 获取 `paymentUrl`，但该旧接口不会自动归属合作商家，也不会计入其后台成交统计。当前未提供商家自行创建专属入口的 API；如需专属入口或程序下单自动归属，请联系平台运营者。
- 按实际渠道币种统计已支付订单 gross 金额，不把不同币种相加；尚未扣除退款和手续费，不是可提现余额。线下对账与结算先由运营者处理。
- 开启前在隔离环境验证所有实际配置支付渠道的通知、签名、金额、订单绑定、重复通知和异常回跳；配置网关限流及访问日志脱敏，尤其 OneAuth callback 的 token，保护 MongoDB。旧版本曾将微信签名密钥输出到日志，若实际生产运行过该代码，请由运营者妥善审计日志及轮换受影响密钥。不要在日志中输出密钥。
- 不设置 ONEPAY_ADMIN_EMAILS 则商家模式关闭，旧 API 和收银台仍可使用。新增 Mongo 集合按需创建；原有订单不迁移或推断归属。上线前建议为 onepay 建索引（kind, merchantEmail, status, paidAt）并为 merchant_sessions/merchant_states 建 expiresAt TTL 索引（expireAfterSeconds:0），按需启用并备份。
- 保留 /api/create-order、/api/query-order、/api/:id/check、支付通知及回调结构；注意 /api/query-order 的 status 是查询成功，不是付款成功。旧回调有效签名及金额校验才可更新已支付状态。
