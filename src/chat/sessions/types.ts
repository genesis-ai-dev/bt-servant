/**
 * JSONL record types for chat sessions.
 *
 * Each record is one line in a .jsonl file. Records are designed to be
 * independently mergeable: every record has a unique `id` and a `timestamp`,
 * so two users' files can be concatenated and deduplicated by id (latest wins).
 */

export interface SessionRecord {
  type: 'session';
  id: string;
  title: string;
  createdAt: string; // ISO 8601
  updatedAt: string; // ISO 8601
  userId: string;
}

export interface MessageRecord {
  type: 'message';
  id: string;
  sessionId: string;
  role: 'user' | 'assistant' | 'error';
  content: string;
  timestamp: string; // ISO 8601
  userId: string;
}

export type JournalRecord = SessionRecord | MessageRecord;

/** Lightweight session summary for the UI session list */
export interface SessionSummary {
  id: string;
  title: string;
  updatedAt: string;
  messageCount: number;
}
