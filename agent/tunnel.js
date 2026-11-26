import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';

const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

export class Tunnel {
  constructor(directory) { this.directory = directory; this.child = null; }

  async binary() {
    if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('内置隧道目前支持 Windows x64；其他系统请使用已有的 HTTPS 转发地址。');
    fs.mkdirSync(this.directory, { recursive: true });
    const metadataFile = path.join(this.directory, 'cloudflared.json');
    if (fs.existsSync(metadataFile)) {
      const cached = JSON.parse(fs.readFileSync(metadataFile, 'utf8'));
      const binary = path.join(this.directory, 'cloudflared.exe');
      if (fs.existsSync(binary) && createHash('sha256').update(fs.readFileSync(binary)).digest('hex') === cached.sha256) return binary;
    }
    const response = await fetch('https://api.github.com/repos/cloudflare/cloudflared/releases/latest', { headers: { 'User-Agent': 'lan-ai-collab' }, signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error('无法取得官方隧道工具，请检查网络或使用已有的 HTTPS 地址。');
    const release = await response.json();
    const asset = release.assets.find(item => item.name === 'cloudflared-windows-amd64.exe');
    if (!asset || !/^sha256:[a-f0-9]{64}$/.test(asset.digest || '') || !asset.browser_download_url.startsWith('https://github.com/cloudflare/cloudflared/releases/download/')) throw new Error('官方工具缺少可验证的文件摘要，未安装。');
    const download = await fetch(asset.browser_download_url, { signal: AbortSignal.timeout(120000) });
    if (!download.ok) throw new Error('隧道工具下载失败，请稍后重试。');
    const buffer = Buffer.from(await download.arrayBuffer());
    const sha256 = createHash('sha256').update(buffer).digest('hex');
    if ('sha256:' + sha256 !== asset.digest) throw new Error('隧道工具校验失败，未安装。');
    const destination = path.join(this.directory, 'cloudflared.exe');
    fs.writeFileSync(destination, buffer);
    fs.writeFileSync(metadataFile, JSON.stringify({ version: release.tag_name, sha256 }));
    return destination;
  }

  async start({ target, token, fixedUrl }) {
    this.stop();
    const binary = await this.binary();
    const log = path.join(this.directory, 'tunnel.log');
    const output = fs.openSync(log, 'w');
    const args = token ? ['tunnel', '--no-autoupdate', 'run'] : ['tunnel', '--no-autoupdate', '--url', target];
    const child = spawn(binary, args, { windowsHide: true, stdio: ['ignore', output, output], env: { ...process.env, ...(token ? { TUNNEL_TOKEN: token } : {}) } });
    this.child = child;
    let error;
    child.on('error', value => { error = value; });
    child.once('close', () => { fs.closeSync(output); });
    for (let attempt = 0; attempt < 100; attempt += 1) {
      await delay(300);
      if (error || child.exitCode !== null) throw new Error('隧道启动失败，请检查网络或固定隧道令牌。');
      if (this.child !== child) throw new Error('连接已取消');
      const content = fs.readFileSync(log, 'utf8');
      if (token && /Registered tunnel connection/.test(content)) return fixedUrl;
      const url = content.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
      if (url) return url[0];
    }
    this.stop();
    throw new Error('隧道启动超时，请检查网络后重试。');
  }

  stop() { if (this.child) { this.child.kill(); this.child = null; } }
}
