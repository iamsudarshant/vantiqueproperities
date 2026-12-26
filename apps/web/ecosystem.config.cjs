// PM2 process file for a VPS / Windows server deployment:
//   npm ci && npm run build && pm2 start ecosystem.config.cjs && pm2 save
// Environment comes from apps/web/.env.local (or the host's environment); never commit secrets.
module.exports = {
  apps: [
    {
      name: "mmr-property-map",
      cwd: __dirname,
      script: "node_modules/next/dist/bin/next",
      args: "start -p 3000",
      instances: 1, // the in-memory rate limiter assumes one instance; use a shared store before scaling out
      autorestart: true,
      max_memory_restart: "1G",
      env: { NODE_ENV: "production" },
    },
    {
      // Email outbox (lead email retries, staff alerts) every 5 minutes, and the daily database backup.
      // Set BACKUP_COPY_DIR (off the app disk) in .env.local for the off-site copy. See scripts/jobs.ts.
      name: "mmr-jobs",
      cwd: __dirname,
      script: "node_modules/tsx/dist/cli.mjs",
      args: "--conditions=react-server --env-file=.env.local scripts/jobs.ts --loop",
      instances: 1,
      autorestart: true,
      max_memory_restart: "300M",
      env: { NODE_ENV: "production" },
    },
  ],
};
