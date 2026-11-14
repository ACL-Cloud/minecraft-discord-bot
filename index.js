'use strict';

// Entry point: `npm start`. Settings come from .env (see .env.example) and,
// for several servers, from servers.json (see servers.example.json).
try {
  process.loadEnvFile();
} catch (err) {
  if (err.code !== 'ENOENT') throw err; // no .env file: environment variables only (Docker, panels)
}

require('./src/bot').start().catch((err) => {
  console.error(err);
  process.exit(1);
});
