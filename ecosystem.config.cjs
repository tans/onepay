module.exports = {
  apps: [
    {
      name: "onepay",
      script: "bun",
      args: "src/server/index.ts",
      cwd: __dirname,
      autorestart: true,
      max_restarts: 10,
      merge_logs: true,
      time: true,
      log_date_format: "YYYY-MM-DD HH:mm:ss.SSS Z",
      out_file: "./logs/onepay.out.log",
      error_file: "./logs/onepay.err.log",
      env: {
        NODE_ENV: "production",
      },
    },
  ],
};
