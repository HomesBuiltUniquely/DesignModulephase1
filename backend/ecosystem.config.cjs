/**
 * PM2 process manager config for EC2.
 * Start:  cd backend && source env.sh && npm install && pm2 start ecosystem.config.cjs --env production --update-env
 */
const path = require("path");
const fs = require("fs");

const tsNodeBin = path.join(__dirname, "node_modules", "ts-node", "dist", "bin.js");
const serverTs = path.join(__dirname, "server.ts");
const hasTsNode = fs.existsSync(tsNodeBin);

const app = hasTsNode
  ? {
      name: "backend",
      cwd: __dirname,
      script: tsNodeBin,
      interpreter: "node",
      args: `--transpile-only ${serverTs}`,
      instances: 1,
      exec_mode: "fork",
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
    }
  : {
      name: "backend",
      cwd: __dirname,
      script: "server.ts",
      interpreter: "npx",
      interpreter_args: "ts-node --transpile-only",
      instances: 1,
      exec_mode: "fork",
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
    };

module.exports = { apps: [app] };
