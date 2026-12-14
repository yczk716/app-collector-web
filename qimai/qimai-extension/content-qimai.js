// 七麦数据采集助手 - Content Script (注入到 qimai.cn 页面)
// 在七麦页面内提取 analysis token 并发送给 background

(function() {
  'use strict';

  if (window.__qimaiCredentialBridgeReady) return;
  window.__qimaiCredentialBridgeReady = true;

  let lastToken = null;
  let autoSearchTriggered = false;
  let restrictionUntil = 0;
  chrome.runtime.sendMessage({ type: 'check-status' }).then(function(response) {
    restrictionUntil = response && response.restriction ? response.restriction.until : 0;
  }).catch(function() {});

  // 从页面中提取 token
  function extractToken() {
    // 七麦首页和 iOS 搜索也会产生 analysis；从最新真实 API 请求提取，
    // 不把存储中的登录 token 当作 analysis，也不限定 Android 接口。
    const entries = performance.getEntriesByType('resource');
    for (let i = entries.length - 1; i >= 0; i--) {
      try {
        const url = new URL(entries[i].name);
        if (url.hostname !== 'api.qimai.cn') continue;
        const match = url.search.match(/[?&]analysis=([^&]+)/);
        if (match) return decodeURIComponent(match[1]);
      } catch (e) {}
    }

    return null;
  }

  // 首次检测用于确认登录连接。后续签名由官网客户端逐次生成，
  // 不再因 analysis 变化重新触发登录验证。
  function watchForToken() {
    const token = extractToken();
    if (token && !lastToken) {
      lastToken = token;
      chrome.runtime.sendMessage({
        type: 'token-found',
        token: token,
        url: location.href
      }).catch(function() { lastToken = null; });
    }
  }

  function setNativeValue(input, value) {
    var descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    if (descriptor && descriptor.set) descriptor.set.call(input, value);
    else input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // 工具页在没有凭证时会自动打开七麦。页面已登录但尚未产生 API
  // 请求时，自动执行一次普通搜索，让扩展捕获 analysis token。
  function triggerCredentialSearch() {
    if (restrictionUntil > Date.now()) return;
    if (autoSearchTriggered || lastToken || /login|register/i.test(location.pathname)) return;
    var inputs = Array.from(document.querySelectorAll('input[type="text"],input[type="search"],input:not([type])'));
    var input = inputs.find(function(item) {
      var hint = (item.placeholder || '') + (item.getAttribute('aria-label') || '');
      var rect = item.getBoundingClientRect();
      return /搜索|应用|APP|关键词/i.test(hint) && rect.width > 100 && rect.height > 20;
    });
    if (!input) return;
    autoSearchTriggered = true;
    input.focus();
    setNativeValue(input, '公交');
    var buttons = Array.from(document.querySelectorAll('button,[role="button"],a'));
    var button = buttons.find(function(item) {
      var rect = item.getBoundingClientRect();
      return /搜索|查询/.test((item.textContent || '') + (item.title || '') + (item.getAttribute('aria-label') || '')) &&
        rect.width > 0 && rect.height > 0;
    });
    if (button) button.click();
    else {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
    }
  }

  try { if(typeof PerformanceObserver!=='undefined'){new PerformanceObserver(watchForToken).observe({type:'resource',buffered:true});} } catch(error) {}
  // 定期检查
  setInterval(watchForToken, 2000);

  // 监听来自 background 的消息
  chrome.runtime.onMessage.addListener(function(message, sender, sendResponse) {
    if (message.type === 'credentials-update') {
      restrictionUntil = message.restriction ? message.restriction.until : 0;
      return false;
    }
    if (message.type === 'extract-token') {
      var token = extractToken();
      if (token) {
        sendResponse({ token: token, url: location.href });
        return false;
      }
      autoSearchTriggered = false;
      triggerCredentialSearch();
      // 搜索会异步产生请求；手动获取等待结果，避免立即报提取失败。
      var attempts = 0;
      var timer = setInterval(function() {
        var found = extractToken();
        if (found || ++attempts >= 20) {
          clearInterval(timer);
          sendResponse({ token: found, url: location.href });
        }
      }, 200);
      return true;
    }
    return false;
  });

  // 初始检查
  watchForToken();
  setTimeout(triggerCredentialSearch, 3500);
  setTimeout(triggerCredentialSearch, 7000);
})();
