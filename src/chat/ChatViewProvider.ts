import * as vscode from 'vscode';
import { streamChat } from './btServantApi';
import { CellContext, ChatRequest, WebviewToExtensionMessage } from './types';
import { SessionManager } from './sessions/SessionManager';
import {
  CellIdGlobalState,
  StateStoreApi,
  fetchTranslationPair,
} from '../codex/stateStore';

const SECRET_KEY = 'btServantApiKey';

export class ChatViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'bt-servant.chatView';

  private view?: vscode.WebviewView;
  private abortController?: AbortController;
  private sessionManager = new SessionManager();
  private activeSessionId: string | null = null;

  /** Current cell context from the codex editor. */
  private cellContext: CellContext | null = null;
  private stateStoreDispose?: () => void;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly secrets: vscode.SecretStorage,
  ) {}

  /**
   * Connect to the shared state store and start listening for cellId changes.
   * Called once from activate() after the state store is available.
   */
  public startListeningForCellId(stateStore: StateStoreApi): void {
    // Read the current cellId immediately
    stateStore
      .getStoreState('cellId')
      .then((value) => this.onCellIdChanged(value as CellIdGlobalState | undefined));

    // Subscribe to future changes
    this.stateStoreDispose = stateStore.storeListener(
      'cellId',
      (value) => this.onCellIdChanged(value as CellIdGlobalState | undefined),
    );
  }

  public stopListeningForCellId(): void {
    this.stateStoreDispose?.();
    this.stateStoreDispose = undefined;
  }

  private async onCellIdChanged(
    value: CellIdGlobalState | undefined,
  ): Promise<void> {
    if (!value?.cellId) {
      this.cellContext = null;
      this.view?.webview.postMessage({ type: 'cellContext', context: null });
      return;
    }

    const pair = await fetchTranslationPair(value.cellId);

    this.cellContext = {
      cellId: value.cellId,
      references: value.globalReferences ?? [],
      sourceContent: pair?.sourceCell?.content ?? '',
      targetContent: pair?.targetCell?.content ?? '',
    };

    this.view?.webview.postMessage({
      type: 'cellContext',
      context: this.cellContext,
    });
  }

  public resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken,
  ): void {
    this.view = webviewView;

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'media')],
    };

    webviewView.webview.html = this.getHtmlContent(webviewView.webview);

    webviewView.webview.onDidReceiveMessage((msg: WebviewToExtensionMessage) => {
      this.handleMessage(msg);
    });
  }

  public clearHistory(): void {
    this.view?.webview.postMessage({ type: 'clearHistory' });
  }

  public notifyApiKeyChanged(): void {
    this.sendApiKeyStatus();
  }

  /** Merge an external JSONL file into the session store */
  public async mergeSessions(): Promise<void> {
    const uris = await vscode.window.showOpenDialog({
      canSelectMany: false,
      filters: { 'JSONL files': ['jsonl', 'json'] },
      title: 'Select sessions file to merge',
    });
    if (!uris || uris.length === 0) {
      return;
    }
    try {
      const raw = await vscode.workspace.fs.readFile(uris[0]);
      const content = Buffer.from(raw).toString('utf-8');
      const added = await this.sessionManager.mergeFrom(content);
      vscode.window.showInformationMessage(
        `Merged ${added} new record(s) into sessions.`,
      );
      await this.sendSessionsList();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      vscode.window.showErrorMessage(`Failed to merge: ${message}`);
    }
  }

  /** Export sessions JSONL to a file */
  public async exportSessions(): Promise<void> {
    const uri = await vscode.window.showSaveDialog({
      filters: { 'JSONL files': ['jsonl'] },
      defaultUri: vscode.Uri.file('bt-servant-sessions.jsonl'),
      title: 'Export sessions',
    });
    if (!uri) {
      return;
    }
    try {
      const content = await this.sessionManager.exportJsonl();
      await vscode.workspace.fs.writeFile(uri, Buffer.from(content, 'utf-8'));
      vscode.window.showInformationMessage('Sessions exported successfully.');
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      vscode.window.showErrorMessage(`Failed to export: ${message}`);
    }
  }

  private async handleMessage(msg: WebviewToExtensionMessage): Promise<void> {
    switch (msg.type) {
      case 'sendMessage':
        return this.handleSendMessage(msg.text);
      case 'cancelRequest':
        this.abortController?.abort();
        return;
      case 'clearHistory':
        return;
      case 'setApiKey':
        await vscode.commands.executeCommand('bt-servant.setApiKey');
        return this.sendApiKeyStatus();
      case 'ready':
        await this.sendApiKeyStatus();
        return this.handleReady();
      case 'createSession':
        return this.handleCreateSession(msg.title);
      case 'switchSession':
        return this.handleSwitchSession(msg.sessionId);
      case 'deleteSession':
        return this.handleDeleteSession(msg.sessionId);
      case 'renameSession':
        return this.handleRenameSession(msg.sessionId, msg.title);
      case 'listSessions':
        return this.sendSessionsList();
    }
  }

  private async handleReady(): Promise<void> {
    this.sessionManager.refreshFilePath();
    const sessions = await this.sessionManager.listSessions();

    if (sessions.length === 0) {
      const userId = this.getUserId();
      const session = await this.sessionManager.createSession(userId);
      this.activeSessionId = session.id;
    } else {
      this.activeSessionId = sessions[0].id;
    }

    await this.sendSessionsList();
    if (this.activeSessionId) {
      await this.sendSessionMessages(this.activeSessionId);
    }

    // Push the current cell context (if any) to the newly-ready webview
    if (this.cellContext) {
      this.view?.webview.postMessage({
        type: 'cellContext',
        context: this.cellContext,
      });
    }
  }

  private async handleCreateSession(title?: string): Promise<void> {
    const userId = this.getUserId();
    const session = await this.sessionManager.createSession(userId, title);
    this.activeSessionId = session.id;
    this.view?.webview.postMessage({
      type: 'sessionCreated',
      sessionId: session.id,
      title: session.title,
    });
    await this.sendSessionsList();
    await this.sendSessionMessages(session.id);
  }

  private async handleSwitchSession(sessionId: string): Promise<void> {
    this.activeSessionId = sessionId;
    await this.sendSessionsList();
    await this.sendSessionMessages(sessionId);
  }

  private async handleDeleteSession(sessionId: string): Promise<void> {
    await this.sessionManager.deleteSession(sessionId);
    this.view?.webview.postMessage({ type: 'sessionDeleted', sessionId });

    if (this.activeSessionId === sessionId) {
      const sessions = await this.sessionManager.listSessions();
      this.activeSessionId = sessions.length > 0 ? sessions[0].id : null;

      if (!this.activeSessionId) {
        // Create a fresh session
        const userId = this.getUserId();
        const fresh = await this.sessionManager.createSession(userId);
        this.activeSessionId = fresh.id;
      }
    }

    await this.sendSessionsList();
    if (this.activeSessionId) {
      await this.sendSessionMessages(this.activeSessionId);
    }
  }

  private async handleRenameSession(
    sessionId: string,
    title: string,
  ): Promise<void> {
    await this.sessionManager.renameSession(sessionId, title);
    await this.sendSessionsList();
  }

  private async sendSessionsList(): Promise<void> {
    const sessions = await this.sessionManager.listSessions();
    this.view?.webview.postMessage({
      type: 'sessionsList',
      sessions,
      activeSessionId: this.activeSessionId,
    });
  }

  private async sendSessionMessages(sessionId: string): Promise<void> {
    const messages = await this.sessionManager.getSessionMessages(sessionId);
    this.view?.webview.postMessage({
      type: 'sessionMessages',
      sessionId,
      messages: messages.map((m) => ({
        role: m.role,
        content: m.content,
        timestamp: m.timestamp,
        userId: m.userId,
      })),
    });
  }

  private async sendApiKeyStatus(): Promise<void> {
    const key = await this.secrets.get(SECRET_KEY);
    this.view?.webview.postMessage({ type: 'apiKeyStatus', hasKey: !!key });
  }

  private getUserId(): string {
    return `vscode-${vscode.env.machineId.slice(0, 16)}`;
  }

  private async handleSendMessage(text: string): Promise<void> {
    const apiKey = await this.secrets.get(SECRET_KEY);
    if (!apiKey) {
      this.view?.webview.postMessage({
        type: 'streamError',
        error:
          'No API key configured. Run "BT Servant: Set API Key" from the command palette.',
      });
      return;
    }

    // Ensure we have an active session
    if (!this.activeSessionId) {
      const userId = this.getUserId();
      const session = await this.sessionManager.createSession(userId);
      this.activeSessionId = session.id;
      await this.sendSessionsList();
    }

    const userId = this.getUserId();

    // Persist the user message
    await this.sessionManager.addMessage(
      this.activeSessionId,
      'user',
      text,
      userId,
    );

    const config = vscode.workspace.getConfiguration('bt-servant');
    const baseUrl = config.get<string>('baseUrl', 'https://api.btservant.ai');
    const clientId = config.get<string>('clientId', 'vscode-extension');

    // Prepend cell context so the API has translation context
    let enrichedMessage = text;
    if (this.cellContext) {
      const ref = this.cellContext.references.join(', ') || this.cellContext.cellId;
      const contextBlock = [
        `[Active cell: ${ref}]`,
        this.cellContext.sourceContent
          ? `Source: ${this.cellContext.sourceContent}`
          : null,
        this.cellContext.targetContent
          ? `Draft translation: ${this.cellContext.targetContent}`
          : null,
      ]
        .filter(Boolean)
        .join('\n');
      enrichedMessage = `${contextBlock}\n\n${text}`;
    }

    const request: ChatRequest = {
      client_id: clientId,
      user_id: userId,
      message: enrichedMessage,
      message_type: 'text',
    };

    this.abortController = new AbortController();
    let fullAssistantText = '';

    try {
      await streamChat(
        { baseUrl, apiKey, request },
        (event) => {
          switch (event.type) {
            case 'progress':
              fullAssistantText += event.text;
              this.view?.webview.postMessage({
                type: 'streamChunk',
                text: event.text,
              });
              break;
            case 'complete': {
              const finalText =
                event.response.responses.join('\n\n') || fullAssistantText;
              this.view?.webview.postMessage({
                type: 'streamComplete',
                fullResponse: finalText,
              });
              // Persist the assistant response
              this.sessionManager.addMessage(
                this.activeSessionId!,
                'assistant',
                finalText,
                'assistant',
              );
              // Refresh session list (updated timestamp)
              this.sendSessionsList();
              break;
            }
            case 'error':
              this.view?.webview.postMessage({
                type: 'streamError',
                error: event.error,
              });
              break;
            case 'status':
              this.view?.webview.postMessage({
                type: 'streamStatus',
                message: event.message,
              });
              break;
            case 'tool_use':
              this.view?.webview.postMessage({
                type: 'toolUse',
                tool: event.tool,
                input: event.input,
              });
              break;
            case 'tool_result':
              this.view?.webview.postMessage({
                type: 'toolResult',
                tool: event.tool,
                result: event.result,
              });
              break;
          }
        },
        this.abortController.signal,
      );
    } catch (err: unknown) {
      if (err instanceof Error && err.name === 'AbortError') {
        return;
      }
      const message =
        err instanceof Error ? err.message : 'Unknown error occurred';
      this.view?.webview.postMessage({ type: 'streamError', error: message });
    }
  }

  private getHtmlContent(webview: vscode.Webview): string {
    const cssUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'media', 'chat.css'),
    );
    const jsUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'media', 'chat.js'),
    );
    const nonce = getNonce();

    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
  <link rel="stylesheet" href="${cssUri}">
  <title>BT Servant Chat</title>
</head>
<body>
  <div id="chat-container">
    <div id="session-bar">
      <select id="session-select" title="Switch session"></select>
      <button id="new-session-btn" title="New session">+</button>
      <button id="session-menu-btn" title="Session options">⋮</button>
    </div>
    <div id="cell-context">
      <span class="cell-ref" id="cell-ref"></span>
      <div class="cell-texts">
        <span class="cell-source"><span class="cell-label">src</span> <span id="cell-source-text"></span></span>
        <span class="cell-target"><span class="cell-label">tgt</span> <span id="cell-target-text"></span></span>
      </div>
    </div>
    <div id="messages"></div>
    <div id="status-bar" class="hidden"></div>
    <div id="no-key-banner" class="hidden">
      <p>No API key configured.</p>
      <button id="set-key-btn">Set API Key</button>
    </div>
    <div id="input-area">
      <textarea id="message-input" placeholder="Ask BT Servant..." rows="1"></textarea>
      <button id="send-btn" title="Send message">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
          <path d="M1 1.5L15 8L1 14.5V9.5L10 8L1 6.5V1.5Z"/>
        </svg>
      </button>
    </div>
  </div>
  <script nonce="${nonce}" src="${jsUri}"></script>
</body>
</html>`;
  }
}

function getNonce(): string {
  const chars =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let result = '';
  for (let i = 0; i < 32; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}
