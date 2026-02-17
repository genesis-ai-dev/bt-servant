import { ChatRequest, SseEvent } from './types';

export interface StreamChatParams {
  baseUrl: string;
  apiKey: string;
  request: ChatRequest;
}

export type SseEventCallback = (event: SseEvent) => void;

function buildApiError(status: number, body: string): Error {
  switch (status) {
    case 401:
      return new Error('Missing or invalid API key. Use "BT Servant: Set API Key" to configure it.');
    case 403:
      return new Error('API key rejected. Please check your key and try again.');
    case 429:
      return new Error('Another request is already in progress. Please wait a moment and retry.');
    case 400:
      return new Error(`Bad request: ${body}`);
    default:
      return new Error(`API error (${status}): ${body}`);
  }
}

function parseSseLines(buffer: string): { events: string[]; remainder: string } {
  const parts = buffer.split('\n\n');
  const remainder = parts.pop() ?? '';
  return { events: parts, remainder };
}

function parseSseEvent(raw: string): SseEvent | null {
  for (const line of raw.split('\n')) {
    if (line.startsWith('data: ')) {
      try {
        return JSON.parse(line.slice(6)) as SseEvent;
      } catch {
        return null;
      }
    }
  }
  return null;
}

export async function streamChat(
  params: StreamChatParams,
  onEvent: SseEventCallback,
  signal?: AbortSignal,
): Promise<void> {
  const url = `${params.baseUrl}/api/v1/chat/stream`;

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(params.request),
    signal,
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw buildApiError(res.status, body);
  }

  if (!res.body) {
    throw new Error('No response body received from API');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) { break; }

      buffer += decoder.decode(value, { stream: true });
      const { events, remainder } = parseSseLines(buffer);
      buffer = remainder;

      for (const raw of events) {
        const event = parseSseEvent(raw);
        if (event) { onEvent(event); }
      }
    }

    // Flush any remaining data
    if (buffer.trim()) {
      const event = parseSseEvent(buffer);
      if (event) { onEvent(event); }
    }
  } finally {
    reader.releaseLock();
  }
}
