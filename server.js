'use strict';

const path = require('node:path');

// Local development: load .env if present. On Vercel, env vars come from project settings.
try {
  process.loadEnvFile(path.join(__dirname, '.env'));
} catch (err) {
  if (err.code !== 'ENOENT') throw err;
}

const { loadConfig } = require('./src/config');
const { createApp } = require('./src/app');
const { createGitHubClient } = require('./src/github/client');
const { createWrappedService } = require('./src/service');
const { createCache } = require('./src/lib/cache');

const config = loadConfig();
const service = createWrappedService({
  client: createGitHubClient(),
  serverToken: config.githubToken,
  cache: createCache(config.cache),
});
const app = createApp({ config, service });

if (require.main === module) {
  app.listen(config.port, () => {
    console.log(`GitHub Wrapped API listening on http://localhost:${config.port}`);
  });
}

// Vercel's @vercel/node build uses the exported Express app as the request handler.
module.exports = app;
