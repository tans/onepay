type LogLevel = "debug" | "info" | "warn" | "error";

function write(level: LogLevel, event: string, data?: Record<string, unknown>) {
  const payload = {
    time: new Date().toISOString(),
    level,
    event,
    ...(data || {}),
  };
  const line = JSON.stringify(payload);
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export const log = {
  debug: (event: string, data?: Record<string, unknown>) => write("debug", event, data),
  info: (event: string, data?: Record<string, unknown>) => write("info", event, data),
  warn: (event: string, data?: Record<string, unknown>) => write("warn", event, data),
  error: (event: string, data?: Record<string, unknown>) => write("error", event, data),
};

