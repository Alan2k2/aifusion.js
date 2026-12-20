import { createStarterApp } from './app.js';

const { server } = createStarterApp({
  env: {
    NODE_ENV: process.env.NODE_ENV || 'development',
    LOG_LEVEL: process.env.LOG_LEVEL || 'info',
    PORT: process.env.PORT || '3000'
  }
});

const { url } = await server.listen();
console.log(`aifusion.js starter-api listening on ${url}`);
