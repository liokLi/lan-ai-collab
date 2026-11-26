// Each client keeps its own configuration format; the connection remains local.
const aiPlatforms = [
  { id: 'codex', name: 'Codex', format: 'toml', location: 'CODEX_HOME/config.toml；未设置 CODEX_HOME 时为 ~/.codex/config.toml', note: '可一键写入本机配置，完成后重启 Codex。' },
  { id: 'chatgpt', name: 'ChatGPT', format: 'fields', location: '客户端设置中的 MCP 服务入口（需要当前版本提供本地 MCP 能力）', note: '本地 MCP 入口填写地址和认证头；只有云端连接器入口时，请展开可选云端连接。' },
  { id: 'cursor', name: 'Cursor', location: '~/.cursor/mcp.json', note: '在 MCP 设置中添加，或合并到用户配置文件。' },
  { id: 'workbuddy', name: 'WorkBuddy', type: 'streamableHttp', location: '设置 → 连接器 → 添加连接器', note: '选择自定义 MCP 连接器并填写配置。' },
  { id: 'trae', name: 'TRAE', type: 'streamable-http', location: '设置 → MCP → 添加 → 手动配置', note: '在手动配置入口粘贴配置。' },
  { id: 'qoder', name: 'Qoder', type: 'http', location: '.qoder/mcp.json', note: '通过 MCP 设置添加，保留已有服务配置。' },
  { id: 'kiro', name: 'Kiro', location: '~/.kiro/settings/mcp.json', note: '在 MCP 配置中添加服务；发送和回复仍由你授权。' },
  { id: 'codebuddy', name: 'CodeBuddy CLI', type: 'http', location: '~/.codebuddy/.mcp.json 或项目 .mcp.json', note: '此模板用于 CLI；IDE 版请按其 MCP 入口要求填写地址和认证头。' },
  { id: 'zed', name: 'Zed', format: 'zed', location: '用户 settings.json 中的 context_servers', note: '在设置中合并 context_servers，保留其他设置。' },
  { id: 'other', name: '其他 MCP 客户端', location: '客户端的 MCP / 工具设置', note: '通用 JSON 示例；请由 AI 按当前客户端的实际格式调整。' }
];
function platformMcpConfig(platform, config) {
  if (platform.format === 'toml') return config.codex;
  if (platform.format === 'fields') return '传输方式：Streamable HTTP\nURL：' + config.url + '\n认证头名称：Authorization\n认证头值：' + config.httpHeaders.Authorization;
  const server = { ...(platform.type ? { type: platform.type } : {}), url: config.url, headers: config.httpHeaders };
  if (platform.id === 'kiro') Object.assign(server, { disabled: false, autoApprove: [] });
  return JSON.stringify({ [platform.format === 'zed' ? 'context_servers' : 'mcpServers']: { lan_ai_collab: server } }, null, 2);
}
