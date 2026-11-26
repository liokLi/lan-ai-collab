import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAgent } from './app.js';

export function startAgent({ port = 43120, dataDir = path.resolve('data/agent'), ...options } = {}) {
  const agent = createAgent({ dataDir, ...options });
  const server = agent.app.listen(port, '127.0.0.1', async () => {
    const address = 'http://127.0.0.1:' + server.address().port;
    agent.start(address);
    try { await agent.bootstrap(); }
    catch (error) { console.error('恢复连接失败：' + error.message); }
    console.log('AI 接入已启动：' + address);
  });
  server.once('close', () => agent.close());
  return { ...agent, server };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const agent = startAgent();
  agent.server.on('error', error => { console.error(error.message); process.exitCode = 1; });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { agent.server.closeAllConnections(); agent.server.close(); });
}
