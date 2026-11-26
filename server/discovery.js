import dgram from 'node:dgram';
import os from 'node:os';

const DISCOVERY_PORT = 43119;
const SIGNATURE = 'lan-ai-collab/v1';

export function localAddresses(port) {
  return Object.values(os.networkInterfaces()).flat()
    .filter(item => item && item.family === 'IPv4' && !item.internal)
    .map(item => 'http://' + item.address + ':' + port);
}

function broadcastAddresses() {
  const addresses = new Set(['255.255.255.255']);
  for (const item of Object.values(os.networkInterfaces()).flat()) {
    if (!item || item.family !== 'IPv4' || item.internal) continue;
    const address = item.address.split('.').map(Number);
    const mask = item.netmask.split('.').map(Number);
    addresses.add(address.map((part, index) => part | (~mask[index] & 255)).join('.'));
  }
  return [...addresses];
}

export function advertise(instanceId, httpPort) {
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  socket.on('error', error => console.warn('局域网发现不可用：', error.message));
  socket.on('message', (buffer, remote) => {
    try {
      const message = JSON.parse(buffer.toString());
      if (message.signature !== SIGNATURE || message.type !== 'discover') return;
      const reply = Buffer.from(JSON.stringify({
        signature: SIGNATURE, type: 'service', instanceId, port: httpPort, name: os.hostname()
      }));
      socket.send(reply, remote.port, remote.address);
    } catch { /* Ignore unrelated LAN traffic. */ }
  });
  socket.bind(DISCOVERY_PORT);
  return () => { try { socket.close(); } catch {} };
}

export function discover(timeout = 1100) {
  return new Promise(resolve => {
    const results = new Map();
    const socket = dgram.createSocket('udp4');
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try { socket.close(); } catch {}
      resolve([...results.values()]);
    };
    const timer = setTimeout(finish, timeout);
    socket.on('error', finish);
    socket.on('message', (buffer, remote) => {
      try {
        const value = JSON.parse(buffer.toString());
        if (value.signature !== SIGNATURE || value.type !== 'service' ||
            !Number.isInteger(value.port) || value.port < 1 || value.port > 65535 ||
            typeof value.instanceId !== 'string') return;
        results.set(value.instanceId, {
          id: value.instanceId, name: String(value.name).slice(0, 100),
          url: 'http://' + remote.address + ':' + value.port
        });
      } catch {}
    });
    socket.bind(0, () => {
      socket.setBroadcast(true);
      const packet = Buffer.from(JSON.stringify({ signature: SIGNATURE, type: 'discover' }));
      for (const address of ['127.0.0.1', ...broadcastAddresses()]) socket.send(packet, DISCOVERY_PORT, address, () => {});
    });
  });
}
