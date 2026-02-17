export interface ChatRequest {
  client_id: string;
  user_id: string;
  message: string;
  message_type: 'text';
}

export interface ChatResponse {
  responses: string[];
  response_language: string;
  voice_audio_base64: string | null;
}

// SSE event types from the streaming endpoint
export interface SseProgressEvent {
  type: 'progress';
  text: string;
}

export interface SseCompleteEvent {
  type: 'complete';
  response: ChatResponse;
}

export interface SseErrorEvent {
  type: 'error';
  error: string;
}

export interface SseStatusEvent {
  type: 'status';
  message: string;
}

export interface SseToolUseEvent {
  type: 'tool_use';
  tool: string;
  input: unknown;
}

export interface SseToolResultEvent {
  type: 'tool_result';
  tool: string;
  result: unknown;
}

export type SseEvent =
  | SseProgressEvent
  | SseCompleteEvent
  | SseErrorEvent
  | SseStatusEvent
  | SseToolUseEvent
  | SseToolResultEvent;

// Messages from webview -> extension
export type WebviewToExtensionMessage =
  | { type: 'sendMessage'; text: string }
  | { type: 'cancelRequest' }
  | { type: 'clearHistory' }
  | { type: 'setApiKey' }
  | { type: 'ready' }
  | { type: 'createSession'; title?: string }
  | { type: 'switchSession'; sessionId: string }
  | { type: 'deleteSession'; sessionId: string }
  | { type: 'renameSession'; sessionId: string; title: string }
  | { type: 'listSessions' };

/** Cell context sent from the extension when the active cell changes. */
export interface CellContext {
  cellId: string;
  /** Bible reference labels, e.g. ["GEN 1:1"] */
  references: string[];
  sourceContent: string;
  targetContent: string;
}

// Messages from extension -> webview
export type ExtensionToWebviewMessage =
  | { type: 'streamChunk'; text: string }
  | { type: 'streamComplete'; fullResponse: string }
  | { type: 'streamError'; error: string }
  | { type: 'streamStatus'; message: string }
  | { type: 'toolUse'; tool: string; input: unknown }
  | { type: 'toolResult'; tool: string; result: unknown }
  | { type: 'apiKeyStatus'; hasKey: boolean }
  | { type: 'clearHistory' }
  | { type: 'cellContext'; context: CellContext | null }
  | { type: 'sessionsList'; sessions: SessionListItem[]; activeSessionId: string | null }
  | { type: 'sessionMessages'; sessionId: string; messages: SessionMessageItem[] }
  | { type: 'sessionCreated'; sessionId: string; title: string }
  | { type: 'sessionDeleted'; sessionId: string };

export interface SessionListItem {
  id: string;
  title: string;
  updatedAt: string;
  messageCount: number;
}

export interface SessionMessageItem {
  role: 'user' | 'assistant' | 'error';
  content: string;
  timestamp: string;
  userId: string;
}
