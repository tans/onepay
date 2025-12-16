module.exports = {
  apps: [
    {
      name: "onepay",
      script: "bun",
      args: "src/server/index.ts",
      cwd: __dirname,
      autorestart: true,
      max_restarts: 10,
      env: {
        NODE_ENV: "production",
      },
    },
  ],
};

