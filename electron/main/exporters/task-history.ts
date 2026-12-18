import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { TaskDestination, TaskOutcome } from '../../shared/export.js';

/** The normal receipt is the existing exportedTo flag. An empty marker covers
 * the interval between starting a non-idempotent call and recording success.
 * A crash, timeout or failed receipt write leaves it for explicit review. */
export class TaskHistory {
  private readonly directory: string;

  constructor(folder: string, private readonly destination: TaskDestination) {
    this.directory = path.join(folder, 'exports', '.delivery', destination);
  }

  private marker(id: string): string {
    return path.join(this.directory, createHash('sha256').update(id).digest('hex'));
  }

  read(rows: { id: string; exportedTo: string[] }[]): TaskOutcome[] {
    const history: TaskOutcome[] = [];
    for (const row of rows) {
      if (row.exportedTo.includes(this.destination)) history.push({ id: row.id, status: 'sent' });
      else if (fs.existsSync(this.marker(row.id))) history.push({ id: row.id, status: 'uncertain' });
    }
    return history;
  }

  reserve(id: string, resend: boolean): (sent: boolean) => void {
    fs.mkdirSync(this.directory, { recursive: true });
    const file = this.marker(id);
    // A previous, ambiguous attempt must remain protected even if a later
    // explicit resend fails. Clear it only after a confirmed successful retry.
    const guarded = resend && fs.existsSync(file);
    if (!guarded) fs.writeFileSync(file, '', { flag: 'wx', mode: 0o600 });
    return (sent) => {
      if (sent || !guarded) fs.unlinkSync(file);
    };
  }
}
