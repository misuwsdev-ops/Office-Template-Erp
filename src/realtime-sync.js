(function () {
  'use strict';
  if (window.UWS_REALTIME_SYNC_V3) return;

  const SB_URL = '__UWS_SUPABASE_URL__';
  const SB_HOST = '__UWS_SUPABASE_HOST__';
  const SB_KEY = '__UWS_SUPABASE_ANON_KEY__';
  const WS_URL = `wss://${SB_HOST}/realtime/v1/websocket?apikey=${encodeURIComponent(SB_KEY)}&vsn=1.0.0`;

  const SB_HEADERS = {
    apikey: SB_KEY,
    Authorization: 'Bearer ' + SB_KEY,
    'Content-Type': 'application/json'
  };

  const DEVICE_ID = (function () {
    try {
      let id = localStorage.getItem('SPMS_DEVICE_ID_V1');
      if (!id) {
        id = 'dev_' + Math.random().toString(36).slice(2, 10) + '_' + Date.now().toString(36);
        localStorage.setItem('SPMS_DEVICE_ID_V1', id);
      }
      return id;
    } catch (_) {
      return 'dev_' + Math.random().toString(36).slice(2, 10);
    }
  })();

  const OFFLINE_QUEUE_KEY = '__uws_rt_offline_queue_v3';
  const CHANNEL_NAME = 'uws_erp_realtime_v3';

  let ws = null;
  let refCounter = 1;
  let heartbeatTimer = null;
  let reconnectTimer = null;
  let reconnectAttempts = 0;
  let wsConnected = false;
  let fallbackPollTimer = null;
  let lastEventAt = null;
  let bc = null;

  function nextRef() {
    return String(refCounter++);
  }

  function updateStatusUI(mode, label, tooltip) {
    try {
      const topBtn = document.getElementById('masterCloudBadge');
      const topLbl = document.getElementById('masterCloudLabel');
      if (topBtn && topLbl) {
        topBtn.classList.remove('is-connected', 'is-connecting', 'is-disconnected');
        if (mode === 'live' || mode === 'polling') topBtn.classList.add('is-connected');
        else if (mode === 'connecting') topBtn.classList.add('is-connecting');
        else topBtn.classList.add('is-disconnected');
        topLbl.textContent = label;
        topBtn.title = tooltip || label;
      }

      const pill = document.getElementById('uwsCloudSyncBadge');
      if (pill) {
        const dotColor =
          mode === 'live' ? '#22c55e' :
          mode === 'polling' ? '#38bdf8' :
          mode === 'connecting' ? '#f59e0b' : '#ef4444';
        while (pill.firstChild) pill.removeChild(pill.firstChild);
        const dot = document.createElement('span');
        dot.style.cssText = `width:7px;height:7px;border-radius:50%;background:${dotColor};display:inline-block;`;
        const txt = document.createElement('span');
        txt.textContent = label;
        pill.appendChild(dot);
        pill.appendChild(txt);
        pill.title = tooltip || 'Click to force full multi-device sync';
      }
    } catch (_) {}
  }

  // Offline Write Queue (FIFO) for resilient writes when network drops
  function loadOfflineQueue() {
    try {
      const parsed = JSON.parse(localStorage.getItem(OFFLINE_QUEUE_KEY) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }

  function saveOfflineQueue(q) {
    try {
      localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(q.slice(-100)));
    } catch (_) {}
  }

  function enqueueOfflineWrite(key, value) {
    const q = loadOfflineQueue().filter(item => item && item.key !== key);
    q.push({ key, value, queuedAt: Date.now() });
    saveOfflineQueue(q);
    updateStatusUI('offline', `Offline (${q.length} queued)`, 'Changes saved locally and will sync automatically when online');
  }

  async function flushOfflineQueue() {
    if (!navigator.onLine) return;
    const q = loadOfflineQueue();
    if (!q.length) return;
    const remaining = [];
    for (const item of q) {
      try {
        const res = await fetch(`${SB_URL}/rest/v1/kv`, {
          method: 'POST',
          headers: { ...SB_HEADERS, Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: JSON.stringify([{ key: item.key, value: item.value }])
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
      } catch (_) {
        remaining.push(item);
      }
    }
    saveOfflineQueue(remaining);
    if (!remaining.length && wsConnected) {
      updateStatusUI('live', 'Realtime Live', 'Multi-device Supabase WebSocket sync active');
    }
  }

  // Notify child iframes (Wiper Planner & Purchase Desk) of remote changes
  function notifyIframes(detail) {
    const ids = ['frameWiper', 'framePurchase'];
    for (const id of ids) {
      try {
        const frame = document.getElementById(id);
        if (frame && frame.contentWindow) {
          frame.contentWindow.postMessage({ type: 'UWS_REALTIME_UPDATE', detail }, '*');
        }
      } catch (_) {}
    }
  }

  // Dispatch incoming remote DB change to all modules
  let pullDebounce = null;
  function handleRemoteChange(table, record, eventType) {
    lastEventAt = new Date().toISOString();
    const changedKey = record && record.key ? String(record.key) : '';
    const sourceDevice = record && record.value && record.value.__device ? String(record.value.__device) : '';

    // Ignore echoes from this exact device
    if (sourceDevice && sourceDevice === DEVICE_ID) return;

    // Broadcast to other tabs on this same device
    try {
      if (bc) bc.postMessage({ type: 'REMOTE_DB_CHANGE', table, key: changedKey, eventType, at: lastEventAt });
    } catch (_) {}

    if (table === 'kv') {
      if (changedKey.startsWith('uws_cloud_') || changedKey === 'uws_global_ui_layout_v1') {
        clearTimeout(pullDebounce);
        pullDebounce = setTimeout(() => {
          if (window.UWS_CLOUD_SYNC_V2 && typeof window.UWS_CLOUD_SYNC_V2.pullChanges === 'function') {
            window.UWS_CLOUD_SYNC_V2.pullChanges();
          }
        }, 180);
      }
      if (changedKey === 'data' || changedKey === 'users' || changedKey.startsWith('spms_') || changedKey.startsWith('uws_')) {
        notifyIframes({ table, key: changedKey, eventType, at: lastEventAt });
      }
    } else if (table === 'mst_materials') {
      try {
        if (window.UWS_MASTER_REGISTRY && typeof window.UWS_MASTER_REGISTRY.refresh === 'function') {
          window.UWS_MASTER_REGISTRY.refresh();
        }
      } catch (_) {}
      notifyIframes({ table, eventType, at: lastEventAt });
    }

    try {
      window.dispatchEvent(new CustomEvent('uws:realtime-sync', {
        detail: { table, key: changedKey, eventType, at: lastEventAt }
      }));
    } catch (_) {}
  }

  function sendWs(payload) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  function joinPostgresChanges() {
    sendWs({
      topic: 'realtime:public:kv',
      event: 'phx_join',
      payload: {
        config: {
          broadcast: { self: false },
          presence: { key: DEVICE_ID },
          postgres_changes: [
            { event: '*', schema: 'public', table: 'kv' },
            { event: '*', schema: 'public', table: 'mst_materials' }
          ]
        }
      },
      ref: nextRef()
    });
  }

  function startHeartbeat() {
    stopHeartbeat();
    heartbeatTimer = setInterval(() => {
      sendWs({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: nextRef() });
    }, 25000);
  }

  function stopHeartbeat() {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  function startFallbackPolling() {
    if (fallbackPollTimer) return;
    fallbackPollTimer = setInterval(() => {
      if (!wsConnected && document.visibilityState === 'visible' && navigator.onLine) {
        if (window.UWS_CLOUD_SYNC_V2 && typeof window.UWS_CLOUD_SYNC_V2.pullChanges === 'function') {
          window.UWS_CLOUD_SYNC_V2.pullChanges();
        }
      }
    }, 6000);
  }

  function stopFallbackPolling() {
    if (fallbackPollTimer) {
      clearInterval(fallbackPollTimer);
      fallbackPollTimer = null;
    }
  }

  function scheduleReconnect() {
    if (reconnectTimer) return;
    reconnectAttempts += 1;
    const delay = Math.min(30000, 1000 * Math.pow(2, Math.min(reconnectAttempts - 1, 5)));
    if (!navigator.onLine) {
      updateStatusUI('offline', 'Offline — Local Saved', 'Waiting for internet connection');
      return;
    }
    updateStatusUI(
      reconnectAttempts > 2 ? 'polling' : 'connecting',
      reconnectAttempts > 2 ? 'Live Sync (Fallback)' : 'Reconnecting…',
      `Retrying WebSocket in ${Math.round(delay / 1000)}s (fallback polling active)`
    );
    startFallbackPolling();
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, delay);
  }

  function connect() {
    if (!navigator.onLine) {
      updateStatusUI('offline', 'Offline — Local Saved', 'No internet connection');
      return;
    }
    if (!SB_HOST || SB_HOST.includes('__UWS_SUPABASE')) {
      updateStatusUI('offline', 'Config Missing', 'Set SUPABASE_URL and SUPABASE_ANON_KEY in Vercel');
      return;
    }
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    updateStatusUI('connecting', 'Connecting Realtime…', 'Establishing Supabase Realtime WebSocket');
    try {
      ws = new WebSocket(WS_URL);
    } catch (_) {
      scheduleReconnect();
      return;
    }

    ws.onopen = function () {
      reconnectAttempts = 0;
      joinPostgresChanges();
      startHeartbeat();
      flushOfflineQueue();
    };

    ws.onmessage = function (ev) {
      let msg = null;
      try { msg = JSON.parse(ev.data); } catch (_) { return; }
      if (!msg) return;

      if (msg.event === 'phx_reply' && msg.topic === 'realtime:public:kv') {
        if (msg.payload && msg.payload.status === 'ok') {
          wsConnected = true;
          stopFallbackPolling();
          updateStatusUI('live', 'Realtime Live', 'Multi-device Supabase WebSocket sync active');
        }
        return;
      }

      if (msg.event === 'postgres_changes' && msg.payload && msg.payload.data) {
        const d = msg.payload.data;
        const table = d.table || 'kv';
        const record = d.record || d.old_record || {};
        handleRemoteChange(table, record, d.type || 'UPDATE');
        return;
      }

      if (msg.event === 'INSERT' || msg.event === 'UPDATE' || msg.event === 'DELETE') {
        const p = msg.payload || {};
        handleRemoteChange(p.table || 'kv', p.record || p.old_record || {}, msg.event);
      }
    };

    ws.onerror = function () {
      wsConnected = false;
    };

    ws.onclose = function () {
      wsConnected = false;
      stopHeartbeat();
      ws = null;
      scheduleReconnect();
    };
  }

  // Same-device instant multi-tab sync
  function initBroadcastChannel() {
    if (typeof BroadcastChannel !== 'function') return;
    try {
      bc = new BroadcastChannel(CHANNEL_NAME);
      bc.onmessage = function (ev) {
        const d = ev && ev.data;
        if (!d || d.device === DEVICE_ID) return;
        if (d.type === 'LOCAL_KEY_UPDATED' || d.type === 'REMOTE_DB_CHANGE') {
          if (window.UWS_CLOUD_SYNC_V2 && typeof window.UWS_CLOUD_SYNC_V2.pullChanges === 'function') {
            window.UWS_CLOUD_SYNC_V2.pullChanges();
          }
        }
      };
    } catch (_) {}
  }

  // Listen to storage events across tabs
  window.addEventListener('storage', function (ev) {
    if (!ev || !ev.key) return;
    if (ev.key.startsWith('uws_') || ev.key.startsWith('spms_')) {
      notifyIframes({ table: 'localStorage', key: ev.key, eventType: 'STORAGE', at: new Date().toISOString() });
    }
  });

  window.addEventListener('online', function () {
    flushOfflineQueue();
    connect();
    if (window.UWS_CLOUD_SYNC_V2 && typeof window.UWS_CLOUD_SYNC_V2.syncNow === 'function') {
      window.UWS_CLOUD_SYNC_V2.syncNow(false);
    }
  });

  window.addEventListener('offline', function () {
    wsConnected = false;
    stopHeartbeat();
    updateStatusUI('offline', 'Offline — Local Saved', 'Working offline; edits will sync when reconnected');
  });

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') {
      if (!wsConnected) connect();
      if (window.UWS_CLOUD_SYNC_V2 && typeof window.UWS_CLOUD_SYNC_V2.pullChanges === 'function') {
        window.UWS_CLOUD_SYNC_V2.pullChanges();
      }
    }
  });

  function start() {
    initBroadcastChannel();
    const topBtn = document.getElementById('masterCloudBadge');
    if (topBtn) {
      topBtn.addEventListener('click', function () {
        flushOfflineQueue();
        if (!wsConnected) connect();
        if (window.UWS_CLOUD_SYNC_V2 && typeof window.UWS_CLOUD_SYNC_V2.syncNow === 'function') {
          window.UWS_CLOUD_SYNC_V2.syncNow(true);
        }
      });
    }
    connect();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }

  window.UWS_REALTIME_SYNC_V3 = {
    version: '3.0',
    deviceId: DEVICE_ID,
    isConnected: () => wsConnected,
    reconnect: () => {
      if (ws) { try { ws.close(); } catch (_) {} }
      reconnectAttempts = 0;
      connect();
    },
    enqueueOfflineWrite,
    flushOfflineQueue,
    getStatus: () => ({
      connected: wsConnected,
      mode: wsConnected ? 'websocket' : (navigator.onLine ? 'polling-fallback' : 'offline'),
      deviceId: DEVICE_ID,
      lastEventAt,
      queuedWrites: loadOfflineQueue().length
    })
  };
})();
