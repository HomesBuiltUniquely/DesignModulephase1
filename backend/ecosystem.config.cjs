/**
 * PM2 process manager config for EC2.
 * Start:  cd backend && source env.sh && pm2 start ecosystem.config.cjs --env production --update-env
 *
 * Logs:    pm2 logs backend
 * Restart: pm2 restart backend --update-env
 * Stop:    pm2 stop backend
 */
const path = require("path");

module.exports = {
  apps: [
    {
      name: "backend",
      script: path.join(__dirname, "server.ts"),
      interpreter: "node",
      interpreter_args: "-r ts-node/register/transpile-only",
      cwd: __dirname,
      instances: 1,
      autorestart: true,
      exp_backoff_restart_delay: 2000,
      min_uptime: "10s",
      listen_timeout: 30000,
      kill_timeout: 8000,
      watch: false,
      max_memory_restart: "2500M",
      env: {
        PORT: 3001,
        TS_NODE_TRANSPILE_ONLY: "1",
        NODE_OPTIONS: "--max-old-space-size=2048",
      },
      env_production: {
        NODE_ENV: "production",
        PORT: 3001,
        TS_NODE_TRANSPILE_ONLY: "1",
        NODE_OPTIONS: "--max-old-space-size=2048",
      },
    },
  ],
};
