import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

export class AgentState {
  constructor(directory) {
    fs.mkdirSync(directory, { recursive: true });
    this.file = path.join(directory, 'agent.json');
    this.data = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : {
      aiToken: randomBytes(32).toString('hex'), hub: null, profiles: {}, revisions: {},
      preferences: { notifications: true, startOnLogin: false }
    };
    this.data.preferences.notifications = true;
    this.data.oauth ||= { clients: [], codes: [], tokens: [] };
    this.data.chatgpt ||= { mode: null, url: null, tunnelToken: null };
    this.data.taskMeta ||= {};
    this.save();
  }

  save() {
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(this.file + '.tmp', this.file);
  }

  get profile() { return this.data.profiles[this.data.hub?.instanceId]; }
  connection() { return { url: this.data.hub?.url, token: this.profile?.token }; }
}
