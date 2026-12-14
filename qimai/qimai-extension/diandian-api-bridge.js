(function () {
  'use strict';
  if (window.__ddApiBridgeV2) return;
  window.__ddApiBridgeV2 = true;

  // 后台只会通过 chrome.tabs.sendMessage 精确投递到扩展创建的专用签名标签主框架；普通点点标签不会收到请求。
  // 实际 Edge 可能阻止 scripting API 的 MAIN world 注入；由已授权的 ISOLATED 桥接加载公开扩展资源。
  var mainScript = document.createElement('script');
  mainScript.src = chrome.runtime.getURL('diandian-api-main.js');
  mainScript.onload = function() { mainScript.remove(); };
  (document.head || document.documentElement).appendChild(mainScript);

  var pending = {};
  window.addEventListener('message', function(event) {
    var message = event.data;
    if (!message || message.source !== 'dd-api-main-v2' || message.type !== 'response' || !message.token) return;
    var item = pending[message.token];
    if (!item) return;
    delete pending[message.token];
    clearTimeout(item.timer);
    item.resolve({ success: !!message.success, data: message.data, error: message.error || '', status: message.status || 0 });
  });

  chrome.runtime.onMessage.addListener(function(message, sender, sendResponse) {
    if (message.type === 'dd-api-ping') {
      sendResponse({ success: true });
      return true;
    }
    if (message.type !== 'dd-api-request') return false;
    var token = 'api-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
    new Promise(function(resolve) {
      pending[token] = {
        resolve: resolve,
        timer: setTimeout(function() {
          if (!pending[token]) return;
          delete pending[token];
          resolve({ success: false, error: '点点签名请求超时' });
        }, 22000)
      };
      window.postMessage({ source: 'dd-api-bridge-v2', type: 'request', token: token, path: message.path, params: message.params || {}, noCancel: !!message.noCancel }, '*');
    }).then(sendResponse);
    return true;
  });
})();
