import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export class Store {
  constructor(directory) {
    this.directory = directory;
    fs.mkdirSync(path.join(directory, 'uploads'), { recursive: true });
    this.file = path.join(directory, 'database.json');
    this.data = fs.existsSync(this.file)
      ? JSON.parse(fs.readFileSync(this.file, 'utf8'))
      : { instanceId: randomUUID(), users: [], tasks: [], attachments: [] };
    if (!fs.existsSync(this.file)) this.save();
  }

  save() {
    const temporary = this.file + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(this.data, null, 2));
    fs.renameSync(temporary, this.file);
  }
}
