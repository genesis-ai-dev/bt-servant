import * as vscode from 'vscode';
import { ChatViewProvider } from './chat/ChatViewProvider';
import { initializeStateStore } from './codex/stateStore';

const API_KEY_SECRET = 'btServantApiKey';

export function activate(context: vscode.ExtensionContext) {
	const chatProvider = new ChatViewProvider(context.extensionUri, context.secrets);

	context.subscriptions.push(
		vscode.window.registerWebviewViewProvider(ChatViewProvider.viewType, chatProvider, {
			webviewOptions: { retainContextWhenHidden: true },
		}),
	);

	// Connect to shared state store (non-blocking; logs a warning if unavailable)
	initializeStateStore().then((stateStore) => {
		if (stateStore) {
			chatProvider.startListeningForCellId(stateStore);
			context.subscriptions.push({ dispose: () => chatProvider.stopListeningForCellId() });
		}
	});

	context.subscriptions.push(
		vscode.commands.registerCommand('bt-servant.setApiKey', async () => {
			const key = await vscode.window.showInputBox({
				prompt: 'Enter your BT Servant API key',
				password: true,
				placeHolder: 'Paste your API key here',
				ignoreFocusOut: true,
			});

			if (key !== undefined) {
				if (key === '') {
					await context.secrets.delete(API_KEY_SECRET);
					vscode.window.showInformationMessage('BT Servant API key removed.');
				} else {
					await context.secrets.store(API_KEY_SECRET, key);
					vscode.window.showInformationMessage('BT Servant API key saved.');
				}
				chatProvider.notifyApiKeyChanged();
			}
		}),
	);

	context.subscriptions.push(
		vscode.commands.registerCommand('bt-servant.clearHistory', () => {
			chatProvider.clearHistory();
			vscode.window.showInformationMessage('BT Servant chat history cleared.');
		}),
	);

	context.subscriptions.push(
		vscode.commands.registerCommand('bt-servant.mergeSessions', () => {
			chatProvider.mergeSessions();
		}),
	);

	context.subscriptions.push(
		vscode.commands.registerCommand('bt-servant.exportSessions', () => {
			chatProvider.exportSessions();
		}),
	);
}

export function deactivate() {}
