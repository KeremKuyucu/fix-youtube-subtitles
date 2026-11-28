(function (root) {
    'use strict';

    /**
     * Cross-browser WebExtension API adapter supporting both Promise-native
     * Firefox (`browser.*`) and callback-based Chromium (`chrome.*`) runtimes.
     */
    const hasBrowserApi = typeof globalThis.browser !== 'undefined' && Boolean(globalThis.browser && globalThis.browser.runtime);
    const rawApi = hasBrowserApi
        ? globalThis.browser
        : (typeof globalThis.chrome !== 'undefined' ? globalThis.chrome : null);

    function isFirefoxRuntime() {
        if (hasBrowserApi && globalThis.browser.runtime && typeof globalThis.browser.runtime.getBrowserInfo === 'function') {
            return true;
        }
        return typeof navigator !== 'undefined' && /Firefox\//i.test(navigator.userAgent || '');
    }

    function hasStorage() {
        return Boolean(rawApi && rawApi.storage && rawApi.storage.local);
    }

    function storageGet(defaults) {
        if (!hasStorage()) {
            const copy = defaults && typeof defaults === 'object' ? { ...defaults } : {};
            return Promise.resolve(copy);
        }
        if (hasBrowserApi) {
            return globalThis.browser.storage.local.get(defaults).catch(() => ({ ...defaults }));
        }
        return new Promise((resolve) => {
            try {
                globalThis.chrome.storage.local.get(defaults, (res) => {
                    if (globalThis.chrome.runtime && globalThis.chrome.runtime.lastError) {
                        resolve(defaults && typeof defaults === 'object' ? { ...defaults } : {});
                        return;
                    }
                    resolve(res || {});
                });
            } catch (e) {
                resolve(defaults && typeof defaults === 'object' ? { ...defaults } : {});
            }
        });
    }

    function storageSet(patch) {
        if (!hasStorage()) return Promise.resolve({ ok: false });
        if (hasBrowserApi) {
            return globalThis.browser.storage.local.set(patch)
                .then(() => ({ ok: true }))
                .catch((err) => ({ ok: false, error: err && err.message ? err.message : 'Storage write failed' }));
        }
        return new Promise((resolve) => {
            try {
                globalThis.chrome.storage.local.set(patch, () => {
                    const lastErr = globalThis.chrome.runtime && globalThis.chrome.runtime.lastError;
                    if (lastErr) {
                        resolve({ ok: false, error: lastErr.message || 'Storage write failed' });
                        return;
                    }
                    resolve({ ok: true });
                });
            } catch (e) {
                resolve({ ok: false, error: e && e.message ? e.message : 'Storage write failed' });
            }
        });
    }

    function onStorageChanged(listener) {
        if (!rawApi || !rawApi.storage || !rawApi.storage.onChanged) return;
        rawApi.storage.onChanged.addListener(listener);
    }

    function runtimeSendMessage(message) {
        if (!rawApi || !rawApi.runtime || !rawApi.runtime.sendMessage) {
            return Promise.resolve({ ok: false, code: 'network', message: 'Runtime messaging unavailable' });
        }
        if (hasBrowserApi) {
            return globalThis.browser.runtime.sendMessage(message).catch((err) => ({
                ok: false,
                code: 'network',
                message: (err && err.message) || 'Background error'
            }));
        }
        return new Promise((resolve) => {
            try {
                globalThis.chrome.runtime.sendMessage(message, (resp) => {
                    if (globalThis.chrome.runtime && globalThis.chrome.runtime.lastError) {
                        resolve({
                            ok: false,
                            code: 'network',
                            message: globalThis.chrome.runtime.lastError.message || 'Background error'
                        });
                        return;
                    }
                    resolve(resp || { ok: false, code: 'network', message: 'Empty background response' });
                });
            } catch (e) {
                resolve({ ok: false, code: 'network', message: e && e.message ? e.message : 'Runtime messaging failed' });
            }
        });
    }

    /**
     * Registers a runtime.onMessage listener using native Promise return on Firefox
     * and safe sendResponse + return true on Chromium so message channels never hang.
     */
    function onRuntimeMessage(handler) {
        if (!rawApi || !rawApi.runtime || !rawApi.runtime.onMessage) return;
        if (hasBrowserApi) {
            globalThis.browser.runtime.onMessage.addListener((msg, sender) => {
                const result = handler(msg, sender);
                if (result === undefined) return undefined;
                return Promise.resolve(result).catch((err) => ({
                    ok: false,
                    code: 'network',
                    message: (err && err.message) || 'Unhandled handler error'
                }));
            });
            return;
        }
        globalThis.chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
            const result = handler(msg, sender);
            if (result === undefined) return;
            Promise.resolve(result)
                .then((resp) => sendResponse(resp))
                .catch((err) => sendResponse({
                    ok: false,
                    code: 'network',
                    message: (err && err.message) || 'Unhandled handler error'
                }));
            return true;
        });
    }

    function tabsQuery(queryInfo) {
        if (!rawApi || !rawApi.tabs || !rawApi.tabs.query) return Promise.resolve([]);
        if (hasBrowserApi) {
            return globalThis.browser.tabs.query(queryInfo).catch(() => []);
        }
        return new Promise((resolve) => {
            try {
                globalThis.chrome.tabs.query(queryInfo, (tabs) => {
                    if (globalThis.chrome.runtime && globalThis.chrome.runtime.lastError) {
                        resolve([]);
                        return;
                    }
                    resolve(Array.isArray(tabs) ? tabs : []);
                });
            } catch (e) {
                resolve([]);
            }
        });
    }

    function tabsSendMessage(tabId, message) {
        if (!rawApi || !rawApi.tabs || !rawApi.tabs.sendMessage) return Promise.resolve(null);
        if (hasBrowserApi) {
            return globalThis.browser.tabs.sendMessage(tabId, message).catch(() => null);
        }
        return new Promise((resolve) => {
            try {
                globalThis.chrome.tabs.sendMessage(tabId, message, (resp) => {
                    if (globalThis.chrome.runtime && globalThis.chrome.runtime.lastError) {
                        resolve(null);
                        return;
                    }
                    resolve(resp || null);
                });
            } catch (e) {
                resolve(null);
            }
        });
    }

    function permissionsContains(perms) {
        if (!rawApi || !rawApi.permissions || !rawApi.permissions.contains) {
            return Promise.resolve(true);
        }
        if (hasBrowserApi) {
            return globalThis.browser.permissions.contains(perms).catch(() => true);
        }
        return new Promise((resolve) => {
            try {
                globalThis.chrome.permissions.contains(perms, (granted) => {
                    if (globalThis.chrome.runtime && globalThis.chrome.runtime.lastError) {
                        resolve(true);
                        return;
                    }
                    resolve(Boolean(granted));
                });
            } catch (e) {
                resolve(true);
            }
        });
    }

    function permissionsRequest(perms) {
        if (!rawApi || !rawApi.permissions || !rawApi.permissions.request) {
            return Promise.resolve(true);
        }
        if (hasBrowserApi) {
            return globalThis.browser.permissions.request(perms).catch(() => false);
        }
        return new Promise((resolve) => {
            try {
                globalThis.chrome.permissions.request(perms, (granted) => {
                    if (globalThis.chrome.runtime && globalThis.chrome.runtime.lastError) {
                        resolve(false);
                        return;
                    }
                    resolve(Boolean(granted));
                });
            } catch (e) {
                resolve(false);
            }
        });
    }

    const api = {
        hasBrowserApi,
        isFirefoxRuntime,
        hasStorage,
        storageGet,
        storageSet,
        onStorageChanged,
        runtimeSendMessage,
        onRuntimeMessage,
        tabsQuery,
        tabsSendMessage,
        permissionsContains,
        permissionsRequest
    };

    root.FixYtSubCompat = api;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : self);
