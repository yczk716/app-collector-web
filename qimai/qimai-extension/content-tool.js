// 七麦数据采集助手 - Content Script (注入到工具页面)
// 作为桥梁：连接页面 JS 与扩展 background，同时代理 API 请求
// 支持任意部署网址：仅在带有 <html data-qimai-tool="1"> 标记的页面激活，不影响其他网站

(function() {
  'use strict';

  // 非工具页面直接退出，不注入任何逻辑
  if (!document.documentElement ||
      (!document.documentElement.hasAttribute('data-qimai-tool') &&
       !document.documentElement.hasAttribute('data-company-tool') &&
       !document.documentElement.hasAttribute('data-diandian-tool') &&
       !document.documentElement.hasAttribute('data-diandian-tool-v120'))) return;

  var pageNonce = null; // 页面 nonce，用于 postMessage 回传校验
  var pageSource = document.documentElement.hasAttribute('data-company-tool') ? 'company-tool' :
    (document.documentElement.hasAttribute('data-diandian-tool-v120') ? 'diandian-tool-v120' :
      (document.documentElement.hasAttribute('data-diandian-tool') ? 'diandian-tool' : 'qimai-tool'));
  var extensionVersion = chrome.runtime.getManifest().version;
  var extensionId = chrome.runtime.id;
  var bridgeKey = extensionId + '@' + extensionVersion;
  // 安装/重新加载时后台会向已打开页面补注入；静态注入和补注入只保留一套监听器。
  // 扩展重载后 DOM 属性仍在，但旧监听器的 runtime 已失效。
  // 使用隔离环境中的标记：同一环境防重复，重载后的新环境允许重新建立通信。
  if (window.__qimaiToolBridgeKey === bridgeKey) {
    window.postMessage({ source: 'qimai-extension', type: 'extension-ready', version: extensionVersion, extensionId: extensionId }, '*');
    return;
  }
  window.__qimaiToolBridgeKey = bridgeKey;
  document.documentElement.setAttribute('data-ext-bridge', bridgeKey);
  // 版本必须与部署端完全一致，以免旧扩展继续执行已经变更的页面协议。
  function extVersionCompatible(pageVersion, myVersion) {
    var a = String(pageVersion == null ? '' : pageVersion).trim();
    var b = String(myVersion == null ? '' : myVersion).trim();
    if (!a || !b) return false;
    return a === b;
  }

  // 共享 DOM 标记：内容脚本与页面共用同一个 document，页面可【同步】读取到扩展状态。
  // postMessage 存在时序问题（内容脚本在 document_idle 广播时，页面监听器可能尚未注册），
  // DOM 属性则不受时序影响，是更可靠的检测通道。
  function markPageReady() {
    try {
      document.documentElement.setAttribute('data-ext-ready', extensionVersion);
      document.documentElement.setAttribute('data-ext-source', pageSource);
      document.documentElement.setAttribute('data-ext-id', extensionId);
    } catch (e) {}
  }
  markPageReady();

  // 初始广播：extension-ready（不含敏感数据，无需 nonce）
  window.postMessage({ source: 'qimai-extension', type: 'extension-ready', version: extensionVersion, extensionId: extensionId }, '*');
  if (pageSource === 'qimai-tool') fetchAndBroadcast();

  // 向页面发送消息（携带 nonce）
  function postToPage(type, data) {
    var msg = { source: 'qimai-extension', type: type, extensionId: extensionId };
    if (pageNonce) msg.nonce = pageNonce;
    for (var k in data) { if (data.hasOwnProperty(k)) msg[k] = data[k]; }
    window.postMessage(msg, '*');
  }

  function fetchAndBroadcast() {
    try {
      chrome.runtime.sendMessage({ type: 'get-credentials' }, function(response) {
        if (response && response.credentials) {
          postToPage('credentials', { credentials: response.credentials, restriction: response.restriction || null, verifiedAt: response.verifiedAt || 0 });
        }
      });
    } catch(e) {}
  }

  function fetchBeianState() {
    if (pageSource !== 'company-tool') return;
    try {
      chrome.runtime.sendMessage({ type: 'get-beian-state' }, function(response) {
        postToPage('beian-state', response || { success: false, active: false });
      });
    } catch(e) {}
  }

  function fetchDdState() {
    if (pageSource !== 'diandian-tool' && pageSource !== 'diandian-tool-v120') return;
    try {
      chrome.runtime.sendMessage({ type: 'get-dd-state' }, function(response) {
        postToPage('dd-state', response || { success: false, active: false });
      });
    } catch(e) {}
  }

  // 监听 background 推送的凭证更新
  chrome.runtime.onMessage.addListener(function(message) {
    if(message.type==='qimai-session-expired'&&pageSource==='qimai-tool')postToPage('qimai-session-expired',{});
    if (message.type === 'credentials-update') {
      postToPage('credentials', { credentials: message.credentials, restriction: message.restriction || null, verifiedAt: message.verifiedAt || 0 });
    }
    if (message.type === 'beian-progress') {
      postToPage('beian-progress', { status: message.status, detail: message.detail || '' });
    }
    if (message.type === 'beian-result') {
      postToPage('beian-result', {
        result: message.result || [],
        range: message.range || '1',
        partial: !!message.partial,
        error: message.error || ''
      });
    }
    if (message.type === 'dd-progress') {
      postToPage('dd-progress', {
        status: message.status,
        detail: message.detail || '',
        keywordsTotal: message.keywordsTotal || 0,
        keywordIndex: message.keywordIndex || 0,
        appIndex: message.appIndex || 0,
        appCount: message.appCount || 0,
        validCount: message.validCount || 0,
        keyword: message.keyword || '',
        appName: message.appName || '',
        phase: message.phase || '',
        totalValid: message.totalValid || 0,
        overallPercent: message.overallPercent || 0
      });
    }
    if (message.type === 'dd-result') {
      postToPage('dd-result', {
        result: message.result || [],
        partial: !!message.partial,
        error: message.error || ''
      });
    }
  });

  // 监听页面消息
  window.addEventListener('message', function(event) {
    if (event.source !== window) return;
    var d = event.data;
    if (!d || d.source !== pageSource) return;
    // 同一浏览器若残留多个旧扩展副本，只允许网页指定的版本处理任务，
    // 防止多个 background 同时创建点点任务、抢占标签页或互相覆盖断点。
    if (d.extensionVersion && !extVersionCompatible(d.extensionVersion, extensionVersion)) return;
    if (d.extensionId && d.extensionId !== extensionId) return;

    // 记录页面 nonce（首次握手）
    if (d.nonce) pageNonce = d.nonce;

    if (d.type === 'request-credentials') {
      fetchAndBroadcast();
    }
    if(d.type==='qimai-session-touch'&&pageSource==='qimai-tool'){
      chrome.runtime.sendMessage({type:'qimai-session-touch'},function(response){
        if(chrome.runtime.lastError)return;
        if(response&&response.authRequired)postToPage('qimai-session-expired',{});
      });
    }
    if (d.type === 'check-extension') {
      markPageReady();
      postToPage('extension-ready', { version: extensionVersion });
      if (pageSource === 'qimai-tool') fetchAndBroadcast();
      if (pageSource === 'company-tool') fetchBeianState();
      if (pageSource === 'diandian-tool' || pageSource === 'diandian-tool-v120') fetchDdState();
    }
    if (d.type === 'proxy-api' || d.type === 'proxy-binary') {
      chrome.runtime.sendMessage({
        type: d.type,
        request: d.request
      }, function(resp) {
        postToPage('proxy-response', { requestId: d.requestId, response: resp });
      });
    }
    // 工具页请求读取扩展自身包内文件（file:// 页面保存扩展时用）
    if (d.type === 'get-extension-files') {
      chrome.runtime.sendMessage({
        type: 'get-extension-files',
        files: Array.isArray(d.files) ? d.files : []
      }, function(resp) {
        postToPage('extension-files', { response: resp || { success: false, error: '扩展无响应' } });
      });
    }
    if (d.type === 'qimai-auth-confirmed') { chrome.runtime.sendMessage({type:'qimai-auth-confirmed'}, function(){ void chrome.runtime.lastError; }); }
    // 一键打开扩展管理页：只有扩展自己能打开 chrome:// 内部地址（网页不允许）
    if (d.type === 'open-extension-manager') {
      chrome.runtime.sendMessage({
        type: 'open-extension-manager',
        targetUrl: d.targetUrl || ''
      }, function(resp) {
        postToPage('extension-manager-opened', { response: resp || { success: false, error: '扩展无响应' } });
      });
    }
    if (d.type === 'start-onboarding') {
      chrome.runtime.sendMessage({
        type: 'start-onboarding',
        toolUrl: d.toolUrl || location.href
      });
    }
    if (d.type === 'ensure-qimai-login') {
      chrome.runtime.sendMessage({
        type: 'ensure-qimai-login',
        toolUrl: d.toolUrl || location.href
      }, function(resp) {
        var runtimeError = chrome.runtime.lastError;
        postToPage('qimai-login-opened', {
          response: runtimeError
            ? { success: false, error: runtimeError.message || '扩展后台无响应' }
            : (resp || { success: false, error: '扩展后台无响应' })
        });
      });
    }
    if (d.type === 'start-beian-capture') {
      chrome.runtime.sendMessage({
        type: 'start-beian-capture',
        toolUrl: d.toolUrl || location.href,
        subjects: Array.isArray(d.subjects) ? d.subjects : [],
        range: d.range || '1',
        subjectDelay: d.subjectDelay || 'smart'
      }, function(resp) {
        postToPage('beian-started', { response: resp || { success: false, error: '扩展无响应' } });
      });
    }
    if (d.type === 'beian-control') {
      chrome.runtime.sendMessage({
        type: 'beian-control',
        action: d.action
      }, function(resp) {
        postToPage('beian-control-result', { response: resp || { success: false, error: '扩展无响应' } });
      });
    }
    if (d.type === 'start-dd-capture') {
      chrome.runtime.sendMessage({
        type: 'start-dd-capture',
        toolUrl: d.toolUrl || location.href,
        keywords: Array.isArray(d.keywords) ? d.keywords : [],
        topN: d.topN || 50
      }, function(resp) {
        postToPage('dd-started', { response: resp || { success: false, error: '扩展无响应' } });
      });
    }
    if (d.type === 'dd-control') {
      chrome.runtime.sendMessage({
        type: 'dd-control',
        action: d.action
      }, function(resp) {
        postToPage('dd-control-result', { response: resp || { success: false, error: '扩展无响应' } });
      });
    }
  });

  // 纯事件驱动，不再使用 setInterval 轮询
})();
