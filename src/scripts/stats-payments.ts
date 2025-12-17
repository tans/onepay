import db from "../lib/db";

type GroupBy = "day" | "hour" | "title" | "email" | "status";
type OutputFormat = "table" | "json" | "csv";
type StatusFilter = "paid" | "unpaid" | "all";

type Args = {
  from?: Date;
  to?: Date;
  groupBy: GroupBy;
  format: OutputFormat;
  status: StatusFilter;
  limit: number;
};

function usage(exitCode = 0) {
  const msg = `
统计 OnePay 支付数据（MongoDB: collection=onepay）

用法:
  bun src/scripts/stats-payments.ts [options]

选项:
  --from <YYYY-MM-DD|ISO>   起始日期/时间（包含）
  --to <YYYY-MM-DD|ISO>     结束日期/时间（包含）
  --status <paid|unpaid|all> 只看已支付/未支付/全部（默认 paid）
  --group-by <day|hour|title|email|status> 分组维度（默认 day）
  --format <table|json|csv> 输出格式（默认 table）
  --limit <n>               分组结果条数（默认 50；day/hour 按时间倒序，其它按金额倒序）
  -h, --help                显示帮助

示例:
  bun src/scripts/stats-payments.ts --from 2025-01-01 --to 2025-01-31
  bun src/scripts/stats-payments.ts --status all --group-by status
  bun src/scripts/stats-payments.ts --from 2025-01-01 --to 2025-01-02 --group-by hour
  bun src/scripts/stats-payments.ts --group-by email --format csv > paid_by_email.csv
`.trim();
  console.log(msg);
  process.exit(exitCode);
}

function parseDateInput(input: string): Date {
  const s = input.trim();
  if (!s) throw new Error("日期不能为空");
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return new Date(`${s}T00:00:00`);
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new Error(`无法解析日期: ${input}`);
  return d;
}

function endOfDay(d: Date) {
  const x = new Date(d);
  x.setHours(23, 59, 59, 999);
  return x;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    groupBy: "day",
    format: "table",
    status: "paid",
    limit: 50,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") usage(0);
    if (a === "--from") args.from = parseDateInput(argv[++i] || "");
    else if (a === "--to") args.to = endOfDay(parseDateInput(argv[++i] || ""));
    else if (a === "--group-by") args.groupBy = (argv[++i] as GroupBy) || "day";
    else if (a === "--format") args.format = (argv[++i] as OutputFormat) || "table";
    else if (a === "--status") args.status = (argv[++i] as StatusFilter) || "paid";
    else if (a === "--limit") args.limit = Math.max(1, Number(argv[++i] || 50));
    else if (a?.startsWith("-")) throw new Error(`未知参数: ${a}`);
  }

  if (!["day", "hour", "title", "email", "status"].includes(args.groupBy)) {
    throw new Error(`--group-by 不支持: ${args.groupBy}`);
  }
  if (!["table", "json", "csv"].includes(args.format)) {
    throw new Error(`--format 不支持: ${args.format}`);
  }
  if (!["paid", "unpaid", "all"].includes(args.status)) {
    throw new Error(`--status 不支持: ${args.status}`);
  }
  return args;
}

function csvEscape(value: unknown) {
  const s = value == null ? "" : String(value);
  if (/[",\n]/.test(s)) return `"${s.replaceAll('"', '""')}"`;
  return s;
}

function toYmd(date: Date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  await db.connect();

  const match: Record<string, unknown> = {};
  if (args.status === "paid") match.status = "paid";
  if (args.status === "unpaid") match.status = { $ne: "paid" };

  const statDateExpr =
    args.status === "unpaid" ? "$createdAt" : { $ifNull: ["$paidAt", "$createdAt"] };

  const dateRangeMatch: Record<string, unknown> = {};
  if (args.from || args.to) {
    dateRangeMatch._statDate = {};
    if (args.from) (dateRangeMatch._statDate as any).$gte = args.from;
    if (args.to) (dateRangeMatch._statDate as any).$lte = args.to;
  }

  const groupId =
    args.groupBy === "day"
      ? { $dateToString: { format: "%Y-%m-%d", date: "$_statDate" } }
      : args.groupBy === "hour"
        ? { $dateToString: { format: "%Y-%m-%d %H:00", date: "$_statDate" } }
        : args.groupBy === "title"
          ? { $ifNull: ["$title", ""] }
          : args.groupBy === "email"
            ? { $ifNull: ["$email", ""] }
            : { $ifNull: ["$status", ""] };

  const [summary] = await db.onepay
    .aggregate([
      { $match: match },
      { $addFields: { _statDate: statDateExpr } },
      ...(Object.keys(dateRangeMatch).length ? [{ $match: dateRangeMatch }] : []),
      {
        $group: {
          _id: null,
          orderCount: { $sum: 1 },
          paidCount: { $sum: { $cond: [{ $eq: ["$status", "paid"] }, 1, 0] } },
          paidFeeSum: { $sum: { $cond: [{ $eq: ["$status", "paid"] }, "$fee", 0] } },
          feeSum: { $sum: { $ifNull: ["$fee", 0] } },
          minCreatedAt: { $min: "$createdAt" },
          maxCreatedAt: { $max: "$createdAt" },
          minPaidAt: { $min: "$paidAt" },
          maxPaidAt: { $max: "$paidAt" },
        },
      },
    ])
    .toArray();

  const grouped = await db.onepay
    .aggregate([
      { $match: match },
      { $addFields: { _statDate: statDateExpr } },
      ...(Object.keys(dateRangeMatch).length ? [{ $match: dateRangeMatch }] : []),
      {
        $group: {
          _id: groupId,
          orderCount: { $sum: 1 },
          paidCount: { $sum: { $cond: [{ $eq: ["$status", "paid"] }, 1, 0] } },
          paidFeeSum: { $sum: { $cond: [{ $eq: ["$status", "paid"] }, "$fee", 0] } },
          feeSum: { $sum: { $ifNull: ["$fee", 0] } },
        },
      },
      ...(args.groupBy === "day" || args.groupBy === "hour"
        ? [{ $sort: { _id: -1 } }]
        : [{ $sort: { paidFeeSum: -1 } }]),
      { $limit: args.limit },
    ])
    .toArray();

  const summaryOut = {
    range: {
      from: args.from ? args.from.toISOString() : undefined,
      to: args.to ? args.to.toISOString() : undefined,
      groupBy: args.groupBy,
      status: args.status,
    },
    totals: {
      orderCount: summary?.orderCount || 0,
      paidCount: summary?.paidCount || 0,
      unpaidCount: (summary?.orderCount || 0) - (summary?.paidCount || 0),
      paidAmountYuan: (summary?.paidFeeSum || 0) / 100,
      paidFeeSumFen: summary?.paidFeeSum || 0,
    },
    createdAt: {
      min: summary?.minCreatedAt ? new Date(summary.minCreatedAt).toISOString() : undefined,
      max: summary?.maxCreatedAt ? new Date(summary.maxCreatedAt).toISOString() : undefined,
    },
    paidAt: {
      min: summary?.minPaidAt ? new Date(summary.minPaidAt).toISOString() : undefined,
      max: summary?.maxPaidAt ? new Date(summary.maxPaidAt).toISOString() : undefined,
    },
  };

  const rows = grouped.map((r: any) => ({
    [args.groupBy]: r._id || "(empty)",
    orderCount: r.orderCount || 0,
    paidCount: r.paidCount || 0,
    paidAmountYuan: (r.paidFeeSum || 0) / 100,
    paidFeeSumFen: r.paidFeeSum || 0,
  }));

  if (args.format === "json") {
    console.log(JSON.stringify({ summary: summaryOut, rows }, null, 2));
    return;
  }

  if (args.format === "csv") {
    const header = [args.groupBy, "orderCount", "paidCount", "paidAmountYuan", "paidFeeSumFen"];
    console.log(header.map(csvEscape).join(","));
    for (const row of rows) {
      console.log(header.map((k) => csvEscape((row as any)[k])).join(","));
    }
    return;
  }

  const rangeLabel =
    (args.from ? toYmd(args.from) : "(all)") + " ~ " + (args.to ? toYmd(args.to) : "(all)");
  console.log(`范围: ${rangeLabel}  状态: ${args.status}  分组: ${args.groupBy}`);
  console.log(
    `总订单: ${summaryOut.totals.orderCount}  已支付: ${summaryOut.totals.paidCount}  未支付: ${summaryOut.totals.unpaidCount}  已支付金额: ${summaryOut.totals.paidAmountYuan} 元`,
  );
  console.table(rows);
}

main().catch((err) => {
  const msg = err?.message || String(err);
  if (msg.includes("Missing env")) {
    console.error(`${msg}\n\n请先配置环境变量: MONGODB_URI, MONGO_DB（可参考项目根目录的 env 文件）`);
    process.exit(2);
  }
  console.error(msg);
  usage(1);
});
