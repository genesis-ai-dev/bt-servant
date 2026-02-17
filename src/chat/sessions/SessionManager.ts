import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import {
  JournalRecord,
  SessionRecord,
  MessageRecord,
  SessionSummary,
} from './types';

const SESSIONS_DIR = '.bt-servant';
const SESSIONS_FILE = 'sessions.jsonl';

/**
 * Manages chat sessions stored as JSONL in the workspace.
 *
 * The file format is one JSON object per line. Two record types exist:
 *   - "session" records (metadata: title, created/updated timestamps)
 *   - "message" records (role, content, linked to a session by sessionId)
 *
 * Merge strategy: concatenate two files, deduplicate by `id` keeping the
 * record with the latest timestamp. This works across users because every
 * record carries a globally-unique id.
 */
export class SessionManager {
  private filePath: string | undefined;

  constructor() {
    this.filePath = this.resolveFilePath();
  }

  // --- Public API -----------------------------------------------------------

  /** Create a new session and return its record */
  async createSession(userId: string, title?: string): Promise<SessionRecord> {
    const now = new Date().toISOString();
    const record: SessionRecord = {
      type: 'session',
      id: generateId(),
      title: title || `Chat ${new Date().toLocaleDateString()}`,
      createdAt: now,
      updatedAt: now,
      userId,
    };
    await this.appendRecord(record);
    return record;
  }

  /** Rename a session */
  async renameSession(sessionId: string, title: string): Promise<void> {
    const records = await this.readAllRecords();
    const session = records.find(
      (r): r is SessionRecord => r.type === 'session' && r.id === sessionId,
    );
    if (session) {
      session.title = title;
      session.updatedAt = new Date().toISOString();
      await this.writeAllRecords(records);
    }
  }

  /** Delete a session and all its messages */
  async deleteSession(sessionId: string): Promise<void> {
    const records = await this.readAllRecords();
    const filtered = records.filter(
      (r) =>
        !(r.type === 'session' && r.id === sessionId) &&
        !(r.type === 'message' && r.sessionId === sessionId),
    );
    await this.writeAllRecords(filtered);
  }

  /** Append a chat message to a session */
  async addMessage(
    sessionId: string,
    role: MessageRecord['role'],
    content: string,
    userId: string,
  ): Promise<MessageRecord> {
    const now = new Date().toISOString();
    const record: MessageRecord = {
      type: 'message',
      id: generateId(),
      sessionId,
      role,
      content,
      timestamp: now,
      userId,
    };
    await this.appendRecord(record);

    // Touch session updatedAt
    await this.touchSession(sessionId, now);

    return record;
  }

  /** Get all sessions as lightweight summaries, newest first */
  async listSessions(): Promise<SessionSummary[]> {
    const records = await this.readAllRecords();

    const sessions = records.filter(
      (r): r is SessionRecord => r.type === 'session',
    );
    const messages = records.filter(
      (r): r is MessageRecord => r.type === 'message',
    );

    const countMap = new Map<string, number>();
    for (const m of messages) {
      countMap.set(m.sessionId, (countMap.get(m.sessionId) || 0) + 1);
    }

    return sessions
      .map((s) => ({
        id: s.id,
        title: s.title,
        updatedAt: s.updatedAt,
        messageCount: countMap.get(s.id) || 0,
      }))
      .sort(
        (a, b) =>
          new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
      );
  }

  /** Load all messages for a given session, in chronological order */
  async getSessionMessages(sessionId: string): Promise<MessageRecord[]> {
    const records = await this.readAllRecords();
    return records
      .filter(
        (r): r is MessageRecord =>
          r.type === 'message' && r.sessionId === sessionId,
      )
      .sort(
        (a, b) =>
          new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime(),
      );
  }

  /**
   * Merge another JSONL string (e.g. from a teammate's file) into the
   * current session store. Deduplicates by record id, keeping the record
   * with the latest timestamp.
   *
   * Returns the number of new records added.
   */
  async mergeFrom(jsonlContent: string): Promise<number> {
    const existing = await this.readAllRecords();
    const incoming = parseJsonl(jsonlContent);

    const merged = mergeRecords(existing, incoming);
    const added = merged.length - existing.length;

    await this.writeAllRecords(merged);
    return added;
  }

  /** Export current sessions as a JSONL string (for sharing) */
  async exportJsonl(): Promise<string> {
    const records = await this.readAllRecords();
    return records.map((r) => JSON.stringify(r)).join('\n') + '\n';
  }

  // --- Internals ------------------------------------------------------------

  private resolveFilePath(): string | undefined {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) {
      return undefined;
    }
    return path.join(folders[0].uri.fsPath, SESSIONS_DIR, SESSIONS_FILE);
  }

  /** Re-resolve (e.g. if workspace changed) */
  refreshFilePath(): void {
    this.filePath = this.resolveFilePath();
  }

  private async ensureDir(): Promise<void> {
    if (!this.filePath) {
      return;
    }
    const dir = path.dirname(this.filePath);
    await fs.promises.mkdir(dir, { recursive: true });
  }

  private async readAllRecords(): Promise<JournalRecord[]> {
    if (!this.filePath) {
      return [];
    }
    try {
      const raw = await fs.promises.readFile(this.filePath, 'utf-8');
      return parseJsonl(raw);
    } catch {
      return [];
    }
  }

  private async writeAllRecords(records: JournalRecord[]): Promise<void> {
    if (!this.filePath) {
      return;
    }
    await this.ensureDir();
    const content = records.map((r) => JSON.stringify(r)).join('\n') + '\n';
    await fs.promises.writeFile(this.filePath, content, 'utf-8');
  }

  private async appendRecord(record: JournalRecord): Promise<void> {
    if (!this.filePath) {
      return;
    }
    await this.ensureDir();
    await fs.promises.appendFile(
      this.filePath,
      JSON.stringify(record) + '\n',
      'utf-8',
    );
  }

  private async touchSession(sessionId: string, now: string): Promise<void> {
    const records = await this.readAllRecords();
    const session = records.find(
      (r): r is SessionRecord => r.type === 'session' && r.id === sessionId,
    );
    if (session) {
      session.updatedAt = now;
      await this.writeAllRecords(records);
    }
  }
}

// --- Pure helpers (exported for testing) ------------------------------------

/** Parse a JSONL string into records, skipping malformed lines */
export function parseJsonl(raw: string): JournalRecord[] {
  return raw
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => {
      try {
        return JSON.parse(line) as JournalRecord;
      } catch {
        return null;
      }
    })
    .filter((r): r is JournalRecord => r !== null);
}

/**
 * Merge two arrays of records. Deduplicates by `id`, keeping the record
 * with the latest timestamp (updatedAt for sessions, timestamp for messages).
 */
export function mergeRecords(
  base: JournalRecord[],
  incoming: JournalRecord[],
): JournalRecord[] {
  const map = new Map<string, JournalRecord>();

  for (const r of base) {
    map.set(r.id, r);
  }

  for (const r of incoming) {
    const existing = map.get(r.id);
    if (!existing) {
      map.set(r.id, r);
    } else {
      const existingTs = recordTimestamp(existing);
      const incomingTs = recordTimestamp(r);
      if (incomingTs > existingTs) {
        map.set(r.id, r);
      }
    }
  }

  // Stable order: sessions first (by createdAt), then messages (by timestamp)
  return Array.from(map.values()).sort((a, b) => {
    if (a.type !== b.type) {
      return a.type === 'session' ? -1 : 1;
    }
    return recordTimestamp(a) - recordTimestamp(b);
  });
}

function recordTimestamp(r: JournalRecord): number {
  if (r.type === 'session') {
    return new Date(r.updatedAt).getTime();
  }
  return new Date(r.timestamp).getTime();
}

/** Generate a compact unique id (timestamp + random suffix) */
function generateId(): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `${ts}-${rand}`;
}
