/**
 * RezPad Companion Chrome Extension Background Service Worker (Manifest V3)
 *
 * Privacy Guarantees:
 * 1. Zero activity querying or transmission when monitoring is OFF.
 * 2. Removes URL query strings and fragments before sending to desktop.
 * 3. Does not read website content, inject scripts, or inspect the DOM.
 * 4. Fails closed immediately if desktop connection is terminated.
 */

const NATIVE_HOST_NAME = 'com.resumecue.native_host';
let nativePort = null;
let isMonitoringActive = false;
let isStandby = false;
let reconnectTimer = null;
let reconnectDelay = 2000;
let lastConnectAttemptAt = 0;
const MAX_RECONNECT_DELAY = 30000;
const WAKE_RECONNECT_COOLDOWN_MS = 2000;

// Tracking state for change detection (prevents duplicate records)
let lastReportedTabId = null;
let lastReportedUrl = null;
let lastReportedTitle = null;

/**
 * Strips URL query strings (?query=params) and hash fragments (#hash) for privacy.
 * Safe for storage and transmission.
 */
function sanitizeUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';

  if (
    rawUrl.startsWith('chrome://') ||
    rawUrl.startsWith('chrome-extension://') ||
    rawUrl.startsWith('devtools://')
  ) {
    return 'chrome://internal';
  }

  try {
    const parsed = new URL(rawUrl);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return rawUrl.split('?')[0].split('#')[0];
  }
}

/**
 * Diagnostic helper: extracts domain only (never exposes query params or full paths).
 */
function getSafeDomain(url) {
  try {
    const parsed = new URL(url);
    return parsed.host;
  } catch {
    return url ? url.split('/')[0] : 'unknown';
  }
}

/**
 * Diagnostic logger that outputs structured stages without sensitive data.
 */
function logDiagnostic(stage, details) {
  const timestamp = new Date().toISOString().substring(11, 23);
  console.log(`[RezPad Ext ${timestamp}] [${stage}]`, details !== undefined ? details : '');
}

/**
 * Establishes connection with the local RezPad Chrome Native Messaging Host.
 */
function connectNativeHost() {
  if (nativePort) return;
  lastConnectAttemptAt = Date.now();

  logDiagnostic('CONNECT', 'Attempting connection to ' + NATIVE_HOST_NAME);

  try {
    nativePort = chrome.runtime.connectNative(NATIVE_HOST_NAME);

    nativePort.onMessage.addListener((message) => {
      handleDesktopMessage(message);
    });

    nativePort.onDisconnect.addListener(() => {
      const error = chrome.runtime.lastError ? chrome.runtime.lastError.message : 'Disconnected';
      logDiagnostic('DISCONNECT', error);
      nativePort = null;
      isMonitoringActive = false; // Fail closed immediately: stop collecting
      isStandby = false;
      lastReportedTabId = null;
      lastReportedUrl = null;
      lastReportedTitle = null;
      scheduleReconnect();
    });

    logDiagnostic('CONNECTED', 'Native port opened. Requesting initial state from desktop...');
    // Query initial monitoring state from desktop
    nativePort.postMessage({ type: 'GET_STATE' });
  } catch (err) {
    logDiagnostic('CONNECT_ERROR', err);
    nativePort = null;
    isMonitoringActive = false;
    scheduleReconnect();
  }
}

/**
 * Handles incoming state instructions from the RezPad desktop app.
 */
function handleDesktopMessage(message) {
  if (!message || typeof message !== 'object') return;

  logDiagnostic('DESKTOP_MESSAGE', message.type);

  switch (message.type) {
    case 'MONITORING_STATE': {
      const nextState = Boolean(message.enabled);
      const changed = isMonitoringActive !== nextState;
      isMonitoringActive = nextState;
      if (message.standby !== undefined) {
        isStandby = Boolean(message.standby);
      }
      reconnectDelay = 2000; // Reset reconnection delay on successful communication

      logDiagnostic('MONITORING_STATE', { enabled: isMonitoringActive, standby: isStandby, changed });

      if (isMonitoringActive && !isStandby) {
        // Query and report current active tab context upon entering ON state
        queryAndSendActiveTab('monitoring_enabled');
      } else {
        // Reset change-detection state when monitoring is switched OFF or in standby
        lastReportedTabId = null;
        lastReportedUrl = null;
        lastReportedTitle = null;
      }
      break;
    }

    case 'MONITORING_STANDBY': {
      const nextStandby = Boolean(message.standby);
      const changed = isStandby !== nextStandby;
      isStandby = nextStandby;
      logDiagnostic('MONITORING_STANDBY', { standby: isStandby, changed });

      if (isStandby) {
        // Suppress any active reporting during standby
        lastReportedTabId = null;
        lastReportedUrl = null;
        lastReportedTitle = null;
      } else if (isMonitoringActive) {
        // Resumed from standby while monitoring remains enabled
        queryAndSendActiveTab('return_from_standby');
      }
      break;
    }

    case 'ERROR': {
      logDiagnostic('HOST_ERROR', {
        source: message.source || 'host',
        code: message.code || 'UNKNOWN_ERROR',
        message: message.message || 'Error reported by native host or desktop'
      });
      break;
    }

    case 'PING': {
      if (nativePort) {
        nativePort.postMessage({ type: 'PONG', timestamp: new Date().toISOString() });
      }
      break;
    }

    default:
      logDiagnostic('UNKNOWN_MESSAGE', message.type);
  }
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  logDiagnostic('RECONNECT_SCHEDULED', { delayMs: reconnectDelay });
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectNativeHost();
  }, reconnectDelay);
  reconnectDelay = Math.min(reconnectDelay * 2, MAX_RECONNECT_DELAY);
}

/**
 * Re-establishes native messaging when Chrome's MV3 service worker wakes up
 * after sleeping (which clears pending setTimeout reconnect timers).
 * Respects privacy guarantees: only opens the native control pipe and requests
 * GET_STATE; tab querying remains gated on isMonitoringActive && !isStandby.
 */
function ensureNativeConnection() {
  if (nativePort) return;
  const now = Date.now();
  if (now - lastConnectAttemptAt < WAKE_RECONNECT_COOLDOWN_MS) return;

  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  reconnectDelay = 2000;
  connectNativeHost();
}

/**
 * Queries the active tab using chrome.tabs.query and sends it to RezPad.
 * Only runs if monitoring is explicitly enabled.
 */
async function queryAndSendActiveTab(triggerReason) {
  if (!isMonitoringActive || isStandby || !nativePort) {
    return;
  }

  logDiagnostic('QUERY_TAB_START', { triggerReason });

  try {
    // 1. Query using active: true, lastFocusedWindow: true as required
    let tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });

    // Fallback if lastFocusedWindow returns empty (e.g. Chrome not in foreground or focus transition)
    if (!tabs || tabs.length === 0) {
      tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    }
    if (!tabs || tabs.length === 0) {
      tabs = await chrome.tabs.query({ active: true });
    }

    if (!tabs || tabs.length === 0) {
      logDiagnostic('QUERY_TAB_EMPTY', { triggerReason });
      return;
    }

    const activeTab = tabs[0];
    logDiagnostic('QUERY_TAB_SUCCESS', {
      tabId: activeTab.id,
      triggerReason,
      domain: getSafeDomain(activeTab.url || activeTab.pendingUrl)
    });

    processAndSendTab(activeTab, triggerReason);
  } catch (err) {
    logDiagnostic('QUERY_TAB_ERROR', err);
  }
}

/**
 * Validates, sanitizes, dedupes, and transmits tab activity to the native host.
 */
function processAndSendTab(tab, reason) {
  if (!isMonitoringActive || isStandby || !nativePort || !tab) return;

  const rawUrl = tab.url || tab.pendingUrl || '';

  // Ignore uninitialized empty tabs with no URL or title
  if (!rawUrl && !tab.title) {
    logDiagnostic('SKIP_EMPTY_TAB', { tabId: tab.id, reason });
    return;
  }

  const cleanUrl = sanitizeUrl(rawUrl);
  const title = tab.title || (cleanUrl === 'chrome://internal' ? 'Chrome Settings' : 'New Tab');

  // Change detection: avoid duplicate browser sessions for identical tab context
  if (
    tab.id === lastReportedTabId &&
    cleanUrl === lastReportedUrl &&
    title === lastReportedTitle
  ) {
    logDiagnostic('SKIP_DUPLICATE', {
      tabId: tab.id,
      domain: getSafeDomain(cleanUrl),
      reason
    });
    return;
  }

  lastReportedTabId = tab.id;
  lastReportedUrl = cleanUrl;
  lastReportedTitle = title;

  const payload = {
    type: 'TAB_ACTIVITY',
    tabTitle: title,
    url: cleanUrl,
    browserName: 'Google Chrome',
    timestamp: new Date().toISOString()
  };

  logDiagnostic('SEND_TAB_ACTIVITY', {
    reason,
    domain: getSafeDomain(cleanUrl),
    titlePreview: title.length > 25 ? title.substring(0, 25) + '...' : title
  });

  try {
    nativePort.postMessage(payload);
  } catch (err) {
    logDiagnostic('SEND_ERROR', err);
  }
}

// =========================================================================
// Chrome Tab & Window Event Listeners: ONLY active when monitoring is ON
// =========================================================================

// 1. Tab Activation (User switched tabs)
chrome.tabs.onActivated.addListener(async (activeInfo) => {
  ensureNativeConnection();
  if (!isMonitoringActive || isStandby) return;

  logDiagnostic('EVENT_ON_ACTIVATED', { tabId: activeInfo.tabId, windowId: activeInfo.windowId });

  try {
    // TASK 2 Requirement: Retrieve actual tab information using chrome.tabs.get(tabId)
    const tab = await chrome.tabs.get(activeInfo.tabId);
    if (tab) {
      logDiagnostic('TAB_GET_SUCCESS', { tabId: tab.id });
      processAndSendTab(tab, 'onActivated');
    }
  } catch (err) {
    logDiagnostic('TAB_GET_FALLBACK', err);
    queryAndSendActiveTab('onActivated_fallback');
  }
});

// 2. Tab Navigation & Title/URL Updates (User navigated or page loaded)
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  ensureNativeConnection();
  if (!isMonitoringActive || isStandby) return;

  // Handle asynchronous URL availability and subsequent page load updates
  if (tab && tab.active) {
    if (changeInfo.status === 'complete' || changeInfo.url || changeInfo.title) {
      logDiagnostic('EVENT_ON_UPDATED', {
        tabId,
        status: changeInfo.status,
        hasUrl: Boolean(changeInfo.url),
        hasTitle: Boolean(changeInfo.title)
      });
      processAndSendTab(tab, 'onUpdated');
    }
  }
});

// 3. Window Focus Changed (User brought Chrome into focus)
chrome.windows.onFocusChanged.addListener((windowId) => {
  ensureNativeConnection();
  if (!isMonitoringActive || isStandby) return;

  if (windowId !== chrome.windows.WINDOW_ID_NONE) {
    logDiagnostic('EVENT_ON_FOCUS_CHANGED', { windowId });
    queryAndSendActiveTab('onFocusChanged');
  }
});

// 4. Service Worker Lifecycle Hooks (reconnect cleanly on Chrome startup or extension install/update)
if (chrome.runtime && chrome.runtime.onStartup) {
  chrome.runtime.onStartup.addListener(() => {
    ensureNativeConnection();
  });
}

if (chrome.runtime && chrome.runtime.onInstalled) {
  chrome.runtime.onInstalled.addListener(() => {
    ensureNativeConnection();
  });
}

// Initialize connection on startup
connectNativeHost();
