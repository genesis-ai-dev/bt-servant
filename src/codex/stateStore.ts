import * as vscode from 'vscode';

/**
 * Shape of the cellId value published by codex-editor to the shared state store.
 */
export interface CellIdGlobalState {
  cellId: string;
  globalReferences: string[];
  uri: string;
  timestamp?: string;
}

/**
 * Minimal mirror of the TranslationPair returned by
 * codex-editor-extension.getTranslationPairFromProject
 */
export interface TranslationPair {
  cellId: string;
  cellLabel?: string | null;
  sourceCell: { cellId?: string; content?: string; uri?: string; line?: number };
  targetCell: { cellId?: string; content?: string; uri?: string; line?: number };
}

type StateStoreKey = 'cellId' | 'uri' | 'sourceCellMap';

type DisposeFunction = () => void;

export interface StateStoreApi {
  storeListener: <K extends StateStoreKey>(
    key: K,
    callback: (value: unknown) => void,
  ) => DisposeFunction;
  getStoreState: <K extends StateStoreKey>(key: K) => Promise<unknown>;
}

const SHARED_STATE_EXTENSION_ID = 'project-accelerate.shared-state-store';

/**
 * Connect to the shared-state-store extension used by codex-editor
 * to broadcast cross-extension state (cellId, verseRef, etc.).
 */
export async function initializeStateStore(): Promise<StateStoreApi | null> {
  const ext = vscode.extensions.getExtension(SHARED_STATE_EXTENSION_ID);
  if (!ext) {
    console.warn(
      `[bt-servant] Shared state store extension (${SHARED_STATE_EXTENSION_ID}) not found.`,
    );
    return null;
  }

  const api = await ext.activate();
  if (!api?.storeListener || !api?.getStoreState) {
    console.warn('[bt-servant] Shared state store API is incomplete.');
    return null;
  }

  return {
    storeListener: api.storeListener,
    getStoreState: api.getStoreState,
  };
}

/**
 * Fetch a TranslationPair for the given cellId by calling
 * the command registered by codex-editor.
 */
export async function fetchTranslationPair(
  cellId: string,
): Promise<TranslationPair | null> {
  try {
    const pair = await vscode.commands.executeCommand<TranslationPair>(
      'codex-editor-extension.getTranslationPairFromProject',
      cellId,
    );
    return pair ?? null;
  } catch (err) {
    console.warn('[bt-servant] Failed to fetch translation pair:', err);
    return null;
  }
}
