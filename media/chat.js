// @ts-nocheck
(function () {
  const vscode = acquireVsCodeApi();

  const messagesEl = document.getElementById('messages');
  const inputEl = document.getElementById('message-input');
  const sendBtn = document.getElementById('send-btn');
  const statusBar = document.getElementById('status-bar');
  const noKeyBanner = document.getElementById('no-key-banner');
  const setKeyBtn = document.getElementById('set-key-btn');
  const sessionSelect = document.getElementById('session-select');
  const newSessionBtn = document.getElementById('new-session-btn');
  const sessionMenuBtn = document.getElementById('session-menu-btn');
  const cellContextEl = document.getElementById('cell-context');
  const cellRefEl = document.getElementById('cell-ref');
  const cellSourceTextEl = document.getElementById('cell-source-text');
  const cellTargetTextEl = document.getElementById('cell-target-text');

  let isStreaming = false;
  let currentAssistantEl = null;
  let streamedText = '';
  let activeSessionId = null;

  // Notify extension we're ready (triggers session load)
  vscode.postMessage({ type: 'ready' });

  // Handle messages from extension
  window.addEventListener('message', function (e) {
    var msg = e.data;
    switch (msg.type) {
      case 'streamChunk':
        handleStreamChunk(msg.text);
        break;
      case 'streamComplete':
        handleStreamComplete(msg.fullResponse);
        break;
      case 'streamError':
        handleStreamError(msg.error);
        break;
      case 'streamStatus':
        showStatus(msg.message);
        break;
      case 'toolUse':
        showToolIndicator('Using: ' + msg.tool);
        break;
      case 'toolResult':
        showToolIndicator(msg.tool + ' complete');
        break;
      case 'apiKeyStatus':
        toggleNoKeyBanner(!msg.hasKey);
        break;
      case 'clearHistory':
        clearChat();
        break;
      case 'cellContext':
        handleCellContext(msg.context);
        break;
      case 'sessionsList':
        handleSessionsList(msg.sessions, msg.activeSessionId);
        break;
      case 'sessionMessages':
        handleSessionMessages(msg.messages);
        break;
      case 'sessionCreated':
        activeSessionId = msg.sessionId;
        break;
      case 'sessionDeleted':
        break;
    }
  });

  // --- Session UI -----------------------------------------------------------

  sessionSelect.addEventListener('change', function () {
    var selectedId = sessionSelect.value;
    if (selectedId && selectedId !== activeSessionId) {
      vscode.postMessage({ type: 'switchSession', sessionId: selectedId });
    }
  });

  newSessionBtn.addEventListener('click', function () {
    vscode.postMessage({ type: 'createSession' });
  });

  sessionMenuBtn.addEventListener('click', function () {
    showSessionMenu();
  });

  function handleSessionsList(sessions, currentActiveId) {
    activeSessionId = currentActiveId;

    // Rebuild the dropdown
    sessionSelect.innerHTML = '';
    sessions.forEach(function (s) {
      var opt = document.createElement('option');
      opt.value = s.id;
      opt.textContent = s.title + (s.messageCount > 0 ? ' (' + s.messageCount + ')' : '');
      if (s.id === currentActiveId) {
        opt.selected = true;
      }
      sessionSelect.appendChild(opt);
    });
  }

  function handleSessionMessages(messages) {
    // Replace displayed messages with session content
    messagesEl.innerHTML = '';
    currentAssistantEl = null;
    streamedText = '';

    messages.forEach(function (m) {
      appendRenderedMessage(m.role, m.content, false);
    });
    scrollToBottom();
  }

  function showSessionMenu() {
    // Create a simple context menu overlay
    var existing = document.getElementById('session-menu');
    if (existing) {
      existing.remove();
      return;
    }

    var menu = document.createElement('div');
    menu.id = 'session-menu';
    menu.className = 'session-menu';

    var items = [
      { label: 'Rename session', action: 'rename' },
      { label: 'Delete session', action: 'delete' },
    ];

    items.forEach(function (item) {
      var btn = document.createElement('button');
      btn.className = 'session-menu-item';
      btn.textContent = item.label;
      btn.addEventListener('click', function () {
        menu.remove();
        handleMenuAction(item.action);
      });
      menu.appendChild(btn);
    });

    // Close on outside click
    function closeMenu(e) {
      if (!menu.contains(e.target) && e.target !== sessionMenuBtn) {
        menu.remove();
        document.removeEventListener('click', closeMenu);
      }
    }
    setTimeout(function () {
      document.addEventListener('click', closeMenu);
    }, 0);

    document.getElementById('session-bar').appendChild(menu);
  }

  function handleMenuAction(action) {
    if (!activeSessionId) { return; }

    if (action === 'rename') {
      var currentTitle = sessionSelect.options[sessionSelect.selectedIndex]?.textContent || '';
      // Simple inline prompt: use the input field temporarily
      var newTitle = prompt('Rename session:', currentTitle.replace(/ \(\d+\)$/, ''));
      if (newTitle && newTitle.trim()) {
        vscode.postMessage({
          type: 'renameSession',
          sessionId: activeSessionId,
          title: newTitle.trim(),
        });
      }
    } else if (action === 'delete') {
      if (confirm('Delete this session and all its messages?')) {
        vscode.postMessage({ type: 'deleteSession', sessionId: activeSessionId });
      }
    }
  }

  // --- Cell context ---------------------------------------------------------

  function handleCellContext(ctx) {
    if (!ctx) {
      cellContextEl.classList.remove('visible');
      return;
    }
    var ref = (ctx.references && ctx.references.length > 0)
      ? ctx.references.join(', ')
      : ctx.cellId;
    cellRefEl.textContent = ref;
    cellSourceTextEl.textContent = ctx.sourceContent || '—';
    cellTargetTextEl.textContent = ctx.targetContent || '(no translation yet)';
    cellContextEl.classList.add('visible');
  }

  // --- Input handling -------------------------------------------------------

  inputEl.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  });

  inputEl.addEventListener('input', function () {
    autoResize();
  });

  sendBtn.addEventListener('click', function () {
    sendMessage();
  });

  setKeyBtn.addEventListener('click', function () {
    vscode.postMessage({ type: 'setApiKey' });
  });

  function sendMessage() {
    var text = inputEl.value.trim();
    if (!text || isStreaming) { return; }

    appendRenderedMessage('user', text, false);

    vscode.postMessage({ type: 'sendMessage', text: text });

    inputEl.value = '';
    autoResize();
    setStreaming(true);
  }

  // --- Streaming ------------------------------------------------------------

  function handleStreamChunk(text) {
    if (!currentAssistantEl) {
      currentAssistantEl = createMessageEl('assistant');
      currentAssistantEl.classList.add('streaming');
      messagesEl.appendChild(currentAssistantEl);
      streamedText = '';
    }
    streamedText += text;
    currentAssistantEl.innerHTML = renderMarkdown(streamedText);
    scrollToBottom();
  }

  function handleStreamComplete(fullResponse) {
    if (currentAssistantEl) {
      currentAssistantEl.classList.remove('streaming');
      var finalText = fullResponse || streamedText;
      currentAssistantEl.innerHTML = renderMarkdown(finalText);
    }
    currentAssistantEl = null;
    streamedText = '';
    setStreaming(false);
    hideStatus();
    scrollToBottom();
  }

  function handleStreamError(error) {
    if (currentAssistantEl) {
      currentAssistantEl.classList.remove('streaming');
    }
    currentAssistantEl = null;
    streamedText = '';

    var el = createMessageEl('error');
    el.textContent = error;
    messagesEl.appendChild(el);

    setStreaming(false);
    hideStatus();
    scrollToBottom();
  }

  // --- Status / Tools -------------------------------------------------------

  function showStatus(message) {
    statusBar.classList.remove('hidden');
    statusBar.innerHTML = '<span class="spinner"></span><span>' + escapeHtml(message) + '</span>';
  }

  function hideStatus() {
    statusBar.classList.add('hidden');
    statusBar.innerHTML = '';
  }

  function showToolIndicator(text) {
    var el = document.createElement('div');
    el.className = 'tool-indicator';
    el.textContent = text;
    messagesEl.appendChild(el);
    scrollToBottom();
  }

  function toggleNoKeyBanner(show) {
    noKeyBanner.classList.toggle('hidden', !show);
  }

  function clearChat() {
    messagesEl.innerHTML = '';
    currentAssistantEl = null;
    streamedText = '';
  }

  // --- DOM helpers ----------------------------------------------------------

  function createMessageEl(role) {
    var el = document.createElement('div');
    el.className = 'message ' + role;
    return el;
  }

  /**
   * @param {string} role
   * @param {string} text
   * @param {boolean} persist - whether to also persist to webview state (legacy)
   */
  function appendRenderedMessage(role, text, persist) {
    var el = createMessageEl(role);
    if (role === 'error') {
      el.textContent = text;
    } else {
      el.innerHTML = renderMarkdown(text);
    }
    messagesEl.appendChild(el);
  }

  function setStreaming(active) {
    isStreaming = active;
    sendBtn.disabled = active;
    inputEl.disabled = active;
    if (!active) {
      inputEl.focus();
    }
  }

  function scrollToBottom() {
    requestAnimationFrame(function () {
      messagesEl.scrollTop = messagesEl.scrollHeight;
    });
  }

  function autoResize() {
    inputEl.style.height = 'auto';
    inputEl.style.height = Math.min(inputEl.scrollHeight, 120) + 'px';
  }

  // --- Minimal markdown rendering -------------------------------------------

  function renderMarkdown(text) {
    if (!text) { return ''; }

    var html = escapeHtml(text);

    // Code blocks: ```...```
    html = html.replace(/```(\w*)\n([\s\S]*?)```/g, function (_match, _lang, code) {
      return '<pre><code>' + code.trim() + '</code></pre>';
    });

    // Inline code: `...`
    html = html.replace(/`([^`]+)`/g, '<code>$1</code>');

    // Bold: **...**
    html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

    // Italic: *...*
    html = html.replace(/\*([^*]+)\*/g, '<em>$1</em>');

    // Line breaks
    html = html.replace(/\n/g, '<br>');

    return html;
  }

  function escapeHtml(text) {
    var div = document.createElement('div');
    div.appendChild(document.createTextNode(text));
    return div.innerHTML;
  }
})();
