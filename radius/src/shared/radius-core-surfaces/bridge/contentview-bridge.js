/* eslint-disable */
(() => {
  const META_NAME = 'electron-contentview-page-config';
  const TO_HOST_EVENT = '__electron_contentview_internal_page_to_host__';
  const TO_HOST_ATTRIBUTE = 'data-electron-contentview-page-message';
  const PAGE_READY_EVENT = 'electron-contentview-page-ready';
  const listeners = new Map();
  let focusIntent = null;
  const clone = (value) => value;
  const readConfig = () => {
    const meta = document.querySelector('meta[name="' + META_NAME + '"]');
    const raw = meta && meta.getAttribute('content');
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch (_) {
      return null;
    }
  };
  const toQuery = (searchParams) => {
    const query = {};
    for (const entry of searchParams.entries()) {
      query[entry[0]] = entry[1];
    }
    return query;
  };
  const shouldLogSendDebug = (channel) => (
    channel === 'chat:command' ||
    channel === 'chat:snapshot' ||
    channel === 'newtab:start-chat'
  );
  const summarizeSendPayload = (channel, payload) => {
    if (!payload || typeof payload !== 'object') return {};
    if (channel === 'chat:command') {
      const type = typeof payload.type === 'string' ? payload.type : '(unknown)';
      return {
        commandType: type,
        chatId: typeof payload.chatId === 'string' ? payload.chatId : null,
        clientMessageId: typeof payload.clientMessageId === 'string' ? payload.clientMessageId : null,
        textLength: typeof payload.text === 'string' ? payload.text.length : 0,
        mentionContextCount: Array.isArray(payload.mentionContexts) ? payload.mentionContexts.length : 0,
        imageAttachmentCount: Array.isArray(payload.imageAttachments) ? payload.imageAttachments.length : 0,
        tabAttachmentCount: Array.isArray(payload.tabAttachments) ? payload.tabAttachments.length : 0
      };
    }
    if (channel === 'chat:snapshot') {
      const route = payload.route && typeof payload.route === 'object' ? payload.route : {};
      const session = payload.session && typeof payload.session === 'object' ? payload.session : {};
      return {
        chatId: typeof route.chatId === 'string' ? route.chatId : null,
        exists: route.exists,
        isStreaming: session.isStreaming === true,
        messageCount: typeof session.messageCount === 'number' ? session.messageCount : null,
        hasError: typeof session.errorMessage === 'string' && session.errorMessage.length > 0
      };
    }
    if (channel === 'newtab:start-chat') {
      return {
        promptLength: typeof payload.prompt === 'string' ? payload.prompt.length : 0,
        clientMessageId: typeof payload.clientMessageId === 'string' ? payload.clientMessageId : null,
        hasRuntime: Boolean(payload.runtime),
        mentionContextCount: Array.isArray(payload.mentionContexts) ? payload.mentionContexts.length : 0,
        imageAttachmentCount: Array.isArray(payload.imageAttachments) ? payload.imageAttachments.length : 0
      };
    }
    return {};
  };
  const logSendDebug = (stage, channel, payload) => {
    if (!shouldLogSendDebug(channel)) return;
    try {
      console.info('[browser-shell:chat-send-debug]', stage, {
        channel,
        ...summarizeSendPayload(channel, payload)
      });
    } catch (_) {}
  };
  const buildPageInfo = () => {
    const config = readConfig() || {};
    const url = new URL(window.location.href);
    return {
      scheme: url.protocol.replace(/:$/, ''),
      url: url.toString(),
      path: url.pathname,
      pattern: typeof config.pattern === 'string' ? config.pattern : url.pathname,
      params: config.params && typeof config.params === 'object' ? config.params : {},
      query: toQuery(url.searchParams),
      allowedEmbedderChannels: Array.isArray(config.allowedEmbedderChannels) ? config.allowedEmbedderChannels : [],
      allowedPageChannels: Array.isArray(config.allowedPageChannels) ? config.allowedPageChannels : []
    };
  };
  const writePageInfo = () => {
    const meta = document.querySelector('meta[name="' + META_NAME + '"]');
    if (meta) {
      meta.setAttribute('content', JSON.stringify(buildPageInfo()));
    }
  };
  const getBucket = (channel) => {
    let bucket = listeners.get(channel);
    if (!bucket) {
      bucket = new Set();
      listeners.set(channel, bucket);
    }
    return bucket;
  };
  const persistAppearance = (channel, payload) => {
    const persist = window.__radiusPersistInternalPageAppearance;
    if (typeof persist !== 'function' || !payload || typeof payload !== 'object') return;
    if (channel === 'theme:changed') {
      const theme = payload.theme;
      if (theme === 'light' || theme === 'dark') {
        persist({ theme });
      }
      return;
    }
    if (channel === 'profiles:updated') {
      const patch = {};
      if (typeof payload.colorHex === 'string') patch.colorHex = payload.colorHex;
      patch.offTheRecord = payload.offTheRecord === true;
      persist(patch);
    }
  };
  const dispatch = (channel, payload) => {
    if (channel === 'newtab:focus-intent') {
      if (!payload || !Number.isSafeInteger(payload.requestId) || payload.requestId <= 0) return false;
      if (focusIntent && payload.requestId <= focusIntent.requestId) return false;
      focusIntent = payload;
    }
    persistAppearance(channel, payload);
    logSendDebug('radius-core-bridge:host-to-page', channel, payload);
    const bucket = listeners.get(channel);
    if (!bucket) return false;
    for (const listener of bucket) {
      try {
        listener(clone(payload));
      } catch (_) {}
    }
    return true;
  };
  writePageInfo();
  const api = {
    get info() {
      return Object.freeze(buildPageInfo());
    },
    postMessage(channel, payload) {
      if (typeof channel !== 'string' || channel.length === 0) return;
      const pageInfo = buildPageInfo();
      if (pageInfo.allowedPageChannels.indexOf(channel) === -1) return;
      logSendDebug('radius-core-bridge:page-to-host', channel, payload);
      const directPost = window.__electronContentViewPagePostMessage;
      if (typeof directPost === 'function') {
        directPost(channel, payload);
        return;
      }
      const envelope = {
        __contentViewInternalPageEvent: TO_HOST_EVENT,
        channel,
        payload,
        sequence: Date.now().toString(36) + Math.random().toString(36).slice(2)
      };
      window.postMessage(envelope, '*');
      try {
        window.dispatchEvent(new CustomEvent(TO_HOST_EVENT, { detail: envelope }));
      } catch (_) {}
      try {
        document.documentElement.setAttribute(TO_HOST_ATTRIBUTE, JSON.stringify(envelope));
      } catch (_) {}
    },
    onMessage(channel, listener) {
      if (typeof channel !== 'string' || typeof listener !== 'function') {
        return () => {};
      }
      const bucket = getBucket(channel);
      bucket.add(listener);
      if (channel === 'newtab:focus-intent' && focusIntent) {
        try { listener(clone(focusIntent)); } catch (_) {}
      }
      return () => bucket.delete(listener);
    },
    offMessage(channel, listener) {
      const bucket = listeners.get(channel);
      if (!bucket) return;
      bucket.delete(listener);
    }
  };
  Object.defineProperty(window, 'contentViewPage', {
    configurable: true,
    enumerable: false,
    writable: false,
    value: api
  });
  window.__dispatchContentViewPageMessage = function (channel, payload) {
    if (typeof channel !== 'string' || channel.length === 0) {
      return false;
    }
    return dispatch(channel, payload);
  };
  try {
    window.dispatchEvent(new CustomEvent(PAGE_READY_EVENT, { detail: api.info }));
  } catch (_) {}
})();
