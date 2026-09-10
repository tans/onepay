import db from "../lib/db";
import { createWriteStream } from "fs";
import { mkdir } from "fs/promises";
import path from "path";

type OutputFormat = "csv" | "json" | "ndjson";
type MatchMode = "contains" | "exact" | "regex";
type DateField = "auto" | "paidAt" | "createdAt";
type SortField = "stat" | "paidAt" | "createdAt" | "_id";
type SortOrder = "asc" | "desc";

type Args = {
  from?: Date;
  to?: Date;
  productNames: string[];
  matchMode: MatchMode;
  caseSensitive: boolean;
  format: OutputFormat;
  fields: string[];
  addFields: string[];
  includeExtra: boolean;
  dateField: DateField;
  sortField: SortField;
  sortOrder: SortOrder;
  limit?: number;
  output?: string;
  stdout: boolean;
};

const DEFAULT_FIELDS = [
  "_id",
  "outTradeNo",
  "title",
  "feeFen",
  "feeYuan",
  "email",
  "name",
  "phone",
  "address",
  "status",
  "createdAt",
  "paidAt",
];

function usage(exitCode = 0) {
  const msg = `
导出 OnePay 已支付订单（MongoDB: collection=onepay）

用法:
  bun src/scripts/export-paid-orders.ts [options]

选项:
  --product <name>          按产品名筛选（可重复，默认模糊包含，匹配 title 字段）
  --match <contains|exact|regex> 产品名匹配方式（默认 contains）
  --case-sensitive          产品名匹配区分大小写（默认不区分）
  --from <YYYY-MM-DD|ISO>   起始日期/时间（包含）
  --to <YYYY-MM-DD|ISO>     结束日期/时间（包含）
  --date-field <auto|paidAt|createdAt> 日期过滤字段（默认 auto=paidAt ?? createdAt）
  --format <csv|json|ndjson> 输出格式（默认 csv）
  --fields <a,b,c>          覆盖导出字段列表
  --add-fields <a,b,c>      在默认字段上追加字段
  --include-extra           追加 extra 字段（未包含在字段列表中的原始字段）
  --output <path>           输出到文件（默认 exports/paid_orders_YYYYMMDD_HHmmss.<ext>）
  --stdout                  输出到标准输出
  --sort <stat|paidAt|createdAt|_id> 排序字段（默认 stat）
  --order <asc|desc>        排序方向（默认 desc）
  --limit <n>               限制导出条数
  -h, --help                显示帮助

示例:
  bun src/scripts/export-paid-orders.ts --product "高级会员"
  bun src/scripts/export-paid-orders.ts --product "课程A" --product "课程B" --format csv > paid_orders.csv
  bun src/scripts/export-paid-orders.ts --from 2025-01-01 --to 2025-01-31 --date-field paidAt
  bun src/scripts/export-paid-orders.ts --fields _id,title,email,feeYuan,paidAt --format json --output exports/paid.json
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

function parseList(input: string): string[] {
  return input
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    productNames: [],
    matchMode: "contains",
    caseSensitive: false,
    format: "csv",
    fields: [],
    addFields: [],
    includeExtra: false,
    dateField: "auto",
    sortField: "stat",
    sortOrder: "desc",
    stdout: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") usage(0);
    if (a === "--product") args.productNames.push(argv[++i] || "");
    else if (a === "--match")
      args.matchMode = (argv[++i] as MatchMode) || "contains";
    else if (a === "--case-sensitive") args.caseSensitive = true;
    else if (a === "--from") args.from = parseDateInput(argv[++i] || "");
    else if (a === "--to") args.to = endOfDay(parseDateInput(argv[++i] || ""));
    else if (a === "--date-field")
      args.dateField = (argv[++i] as DateField) || "auto";
    else if (a === "--format")
      args.format = (argv[++i] as OutputFormat) || "csv";
    else if (a === "--fields") args.fields = parseList(argv[++i] || "");
    else if (a === "--add-fields") args.addFields = parseList(argv[++i] || "");
    else if (a === "--include-extra") args.includeExtra = true;
    else if (a === "--output") args.output = argv[++i] || "";
    else if (a === "--stdout") args.stdout = true;
    else if (a === "--sort")
      args.sortField = (argv[++i] as SortField) || "stat";
    else if (a === "--order")
      args.sortOrder = (argv[++i] as SortOrder) || "desc";
    else if (a === "--limit") args.limit = Math.max(1, Number(argv[++i] || 1));
    else if (a?.startsWith("-")) throw new Error(`未知参数: ${a}`);
  }

  if (!args.productNames.every((name) => name.trim())) {
    throw new Error("--product 不能为空");
  }

  if (!(["csv", "json", "ndjson"] as OutputFormat[]).includes(args.format)) {
    throw new Error(`--format 不支持: ${args.format}`);
  }
  if (
    !(["contains", "exact", "regex"] as MatchMode[]).includes(args.matchMode)
  ) {
    throw new Error(`--match 不支持: ${args.matchMode}`);
  }
  if (
    !(["auto", "paidAt", "createdAt"] as DateField[]).includes(args.dateField)
  ) {
    throw new Error(`--date-field 不支持: ${args.dateField}`);
  }
  if (
    !(["stat", "paidAt", "createdAt", "_id"] as SortField[]).includes(
      args.sortField,
    )
  ) {
    throw new Error(`--sort 不支持: ${args.sortField}`);
  }
  if (!(["asc", "desc"] as SortOrder[]).includes(args.sortOrder)) {
    throw new Error(`--order 不支持: ${args.sortOrder}`);
  }

  return args;
}

function csvEscape(value: unknown) {
  const s = value == null ? "" : String(value);
  if (/[",\n]/.test(s)) return `"${s.replaceAll('"', '""')}"`;
  return s;
}

function escapeRegex(input: string) {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function pickFieldValue(
  field: string,
  doc: any,
  extra: Record<string, unknown> | null,
) {
  if (field === "_id") return doc?._id?.toString?.() ?? "";
  if (field === "feeFen") return doc?.fee ?? 0;
  if (field === "feeYuan") return (Number(doc?.fee || 0) / 100).toFixed(2);
  if (field === "fields" && Array.isArray(doc?.fields))
    return doc.fields.join("|");
  if (field === "extra") return extra ? JSON.stringify(extra) : "";
  if (field === "address") return doc?.ship?.address ?? doc?.address ?? "";
  if (field === "name") return doc?.ship?.name ?? doc?.name ?? "";
  if (field === "phone") return doc?.ship?.phone ?? doc?.phone ?? "";

  const value = getNestedValue(doc, field);
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === "object") return JSON.stringify(value);
  return value ?? "";
}

function getNestedValue(doc: any, pathValue: string) {
  if (!pathValue.includes(".")) return doc?.[pathValue];
  const parts = pathValue.split(".").filter(Boolean);
  let current: any = doc;
  for (const part of parts) {
    if (current == null) return undefined;
    current = current[part];
  }
  return current;
}

function getTimestampLabel(date = new Date()) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    date.getFullYear() +
    pad(date.getMonth() + 1) +
    pad(date.getDate()) +
    "_" +
    pad(date.getHours()) +
    pad(date.getMinutes()) +
    pad(date.getSeconds())
  );
}

async function createOutputWriter(args: Args, format: OutputFormat) {
  if (args.stdout) {
    return {
      path: null as string | null,
      write: async (chunk: string) => {
        process.stdout.write(chunk);
      },
      end: async () => {},
    };
  }

  const ext = format === "ndjson" ? "ndjson" : format;
  const outputPath =
    args.output && args.output.trim()
      ? args.output.trim()
      : path.join("exports", `paid_orders_${getTimestampLabel()}.${ext}`);

  await mkdir(path.dirname(outputPath), { recursive: true });
  const stream = createWriteStream(outputPath, { encoding: "utf8" });

  const write = (chunk: string) =>
    new Promise<void>((resolve, reject) => {
      if (!stream.write(chunk)) stream.once("drain", resolve);
      else resolve();
      stream.once("error", reject);
    });

  const end = () =>
    new Promise<void>((resolve, reject) => {
      stream.end(() => resolve());
      stream.once("error", reject);
    });

  return { path: outputPath, write, end };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  await db.connect();

  const match: Record<string, unknown> = { status: "paid" };

  if (args.productNames.length) {
    const options = args.caseSensitive ? "" : "i";
    const or = args.productNames.map((name) => {
      if (args.matchMode === "regex")
        return { title: { $regex: name, $options: options } };
      const escaped = escapeRegex(name);
      const pattern = args.matchMode === "exact" ? `^${escaped}$` : escaped;
      return { title: { $regex: pattern, $options: options } };
    });
    match.$or = or;
  }

  const statDateExpr =
    args.dateField === "paidAt"
      ? "$paidAt"
      : args.dateField === "createdAt"
        ? "$createdAt"
        : { $ifNull: ["$paidAt", "$createdAt"] };

  const dateRangeMatch: Record<string, unknown> = {};
  if (args.from || args.to) {
    dateRangeMatch._statDate = {};
    if (args.from) (dateRangeMatch._statDate as any).$gte = args.from;
    if (args.to) (dateRangeMatch._statDate as any).$lte = args.to;
  }

  const sortDir = args.sortOrder === "asc" ? 1 : -1;
  const sortField =
    args.sortField === "stat"
      ? "_statDate"
      : args.sortField === "paidAt"
        ? "paidAt"
        : args.sortField === "createdAt"
          ? "createdAt"
          : "_id";

  const pipeline: Record<string, unknown>[] = [
    { $match: match },
    { $addFields: { _statDate: statDateExpr } },
    ...(Object.keys(dateRangeMatch).length ? [{ $match: dateRangeMatch }] : []),
    { $sort: { [sortField]: sortDir } },
    ...(args.limit ? [{ $limit: args.limit }] : []),
  ];

  const fields = (args.fields.length ? args.fields : DEFAULT_FIELDS).concat(
    args.addFields,
  );
  const includeExtra = args.includeExtra || fields.includes("extra");
  const wantExtra =
    includeExtra && !fields.includes("extra") ? [...fields, "extra"] : fields;

  const cursor = db.onepay.aggregate(pipeline);
  const writer = await createOutputWriter(args, args.format);

  if (args.format === "json") {
    const rows: Record<string, unknown>[] = [];
    for await (const doc of cursor) {
      const extra = includeExtra ? buildExtra(doc, wantExtra) : null;
      const row: Record<string, unknown> = {};
      for (const field of wantExtra) {
        row[field] = pickFieldValue(field, doc, extra);
      }
      rows.push(row);
    }
    await writer.write(`${JSON.stringify(rows, null, 2)}\n`);
    await writer.end();
    if (writer.path) process.stderr.write(`已导出: ${writer.path}\n`);
    return;
  }

  if (args.format === "ndjson") {
    for await (const doc of cursor) {
      const extra = includeExtra ? buildExtra(doc, wantExtra) : null;
      const row: Record<string, unknown> = {};
      for (const field of wantExtra) {
        row[field] = pickFieldValue(field, doc, extra);
      }
      await writer.write(`${JSON.stringify(row)}\n`);
    }
    await writer.end();
    if (writer.path) process.stderr.write(`已导出: ${writer.path}\n`);
    return;
  }

  await writer.write(`${wantExtra.map(csvEscape).join(",")}\n`);
  for await (const doc of cursor) {
    const extra = includeExtra ? buildExtra(doc, wantExtra) : null;
    const row = wantExtra.map((field) =>
      csvEscape(pickFieldValue(field, doc, extra)),
    );
    await writer.write(`${row.join(",")}\n`);
  }
  await writer.end();
  if (writer.path) process.stderr.write(`已导出: ${writer.path}\n`);
}

function buildExtra(doc: any, fields: string[]) {
  const exclude = new Set<string>();
  for (const field of fields) {
    if (field === "extra") continue;
    const root = field.split(".")[0];
    if (root) exclude.add(root);
  }
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(doc || {})) {
    if (exclude.has(key)) continue;
    extra[key] = value;
  }
  return Object.keys(extra).length ? extra : null;
}

main().catch((err) => {
  const msg = err?.message || String(err);
  if (msg.includes("Missing env")) {
    console.error(
      `${msg}\n\n请先配置环境变量: MONGODB_URI, MONGO_DB（可参考项目根目录的 env 文件）`,
    );
    process.exit(2);
  }
  console.error(msg);
  usage(1);
});
