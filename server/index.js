import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { advertise, localAddresses } from './discovery.js';

export function startServer({ port = Number(process.env.PORT || 4310), dataDir = process.env.DATA_DIR || path.resolve('data') } = {}) {
  const { app, store } = createApp({ dataDir });
  const server = app.listen(port, '0.0.0.0', () => {
    const actualPort = server.address().port;
    const stopDiscovery = advertise(store.data.instanceId, actualPort);
    server.once('close', stopDiscovery);
    console.log('局域网 AI 协作站：http://localhost:' + actualPort);
    for (const address of localAddresses(actualPort)) console.log('同事访问：' + address);
  });
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = startServer();
  server.on('error', error => {
    console.error('启动失败：' + error.message);
    process.exitCode = 1;
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close());
}
