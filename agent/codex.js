import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { parse } from 'smol-toml';

const start = '# BEGIN LAN AI COLLAB';
const end = '# END LAN AI COLLAB';
export const codexConfigPath = () => path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'config.toml');

export function codexBlock(url, token) {
  return [start, '[mcp_servers.lan_ai_collab]', 'url = ' + JSON.stringify(url),
    'http_headers = { Authorization = ' + JSON.stringify('Bearer ' + token) + ' }',
    'startup_timeout_sec = 20', 'tool_timeout_sec = 60', end].join('\n');
}

export function inspectCodex({ file = codexConfigPath(), url, token }) {
  if (!fs.existsSync(file)) return { installed: false };
  try {
    const entry = parse(fs.readFileSync(file, 'utf8')).mcp_servers?.lan_ai_collab;
    return { installed: entry?.url === url && entry?.http_headers?.Authorization === 'Bearer ' + token && entry?.enabled !== false };
  } catch { return { installed: false, error: 'Codex 配置格式无法解析，请先检查原有配置。' }; }
}

export function installCodex({ file = codexConfigPath(), url, token }) {
  const original = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const parsed = parse(original);
  const lines = original.split(/\r?\n/);
  const starts = lines.flatMap((line, index) => line === start ? [index] : []);
  const ends = lines.flatMap((line, index) => line === end ? [index] : []);
  if (starts.length !== ends.length || starts.length > 1 || (starts.length && ends[0] < starts[0])) {
    throw new Error('已有的协作站配置标记不完整，请检查后重试。');
  }
  if (parsed.mcp_servers?.lan_ai_collab && !starts.length) {
    if (inspectCodex({ file, url, token }).installed) return { installed: true, changed: false };
    throw new Error('已有同名的手动 MCP 配置，未覆盖。请在 Codex 中移除 lan_ai_collab 后重试。');
  }
  const block = codexBlock(url, token);
  let updated;
  if (starts.length) {
    const owned = lines.slice(starts[0] + 1, ends[0]).join('\n');
    const ownedParsed = parse(owned);
    if (Object.keys(ownedParsed).some(key => key !== 'mcp_servers') ||
        Object.keys(ownedParsed.mcp_servers || {}).some(key => key !== 'lan_ai_collab')) {
      throw new Error('协作站配置区域内包含其他设置，未覆盖。');
    }
    lines.splice(starts[0], ends[0] - starts[0] + 1, block);
    updated = lines.join('\n');
  } else updated = original + (original && !original.endsWith('\n') ? '\n' : '') + '\n' + block + '\n';
  const expected = parse(updated);
  if (expected.mcp_servers?.lan_ai_collab?.url !== url) throw new Error('配置校验失败，未修改原文件。');
  if (updated === original) return { installed: true, changed: false };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if ((fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '') !== original) throw new Error('Codex 配置刚刚被其他程序修改，请重试。');
  const backup = original ? file + '.lan-ai-collab-' + Date.now() + '.bak' : null;
  if (backup) fs.writeFileSync(backup, original, { mode: 0o600 });
  fs.writeFileSync(file + '.lan-ai-collab.tmp', updated, { mode: 0o600 });
  fs.renameSync(file + '.lan-ai-collab.tmp', file);
  return { installed: true, changed: true, backup };
}
