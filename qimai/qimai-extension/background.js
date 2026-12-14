// 七麦数据采集助手 - Background Service Worker
// 功能：1) 监听七麦API请求提取凭证 2) 代理file://页面的API请求

var credentials = {
  cookie: null,
  token: null,
  domain: null,
  timestamp: null,
  url: null
};
var onboarding = { toolTabId: null, toolUrl: null };
var beianJob = null;
var ddJob = null;
var BEIAN_NOTIFICATION_ID = 'beian-verification-needed';
var qimaiCaptureSequence = 0;
var qimaiApiTabsInFlight = new Map();
var qimaiApiTabPromise = null;
var qimaiApiTabId = null;
var qimaiOwnedTabs = new Set();
var qimaiTabCloseTimer = null;
var qimaiTabClosePromise = null;
var qimaiCookieRefreshTimer = null;
var qimaiCookieSyncPromise = null;
var qimaiLoginPromise = null;
var qimaiRecoveryPromise = null;
var qimaiRecoveryGeneration = 0;
var qimaiVerifiedAt = 0;
var qimaiVerifiedCookie = null;
var qimaiRestriction = null;
var qimaiSessionLease = {until:0,toolTabId:null,authRequired:false};
var qimaiMaintenancePromise = null;
var credentialsReady = chrome.storage.local.get(['credentials', 'qimaiRestriction', 'qimaiOwnedTabs', 'qimaiVerification', 'onboarding', 'qimaiSessionLease']).then(function(result) {
  if (result.credentials && !credentials.timestamp) credentials = result.credentials;
  if (result.qimaiRestriction) qimaiRestriction = result.qimaiRestriction;
  qimaiOwnedTabs = new Set(result.qimaiOwnedTabs || []);
  if(result.onboarding)onboarding=result.onboarding;
  if(result.qimaiSessionLease)qimaiSessionLease=result.qimaiSessionLease;
  if(result.qimaiVerification){qimaiVerifiedAt=result.qimaiVerification.at||0;qimaiVerifiedCookie=result.qimaiVerification.cookie||null}
  restoreActionBadge();
}).catch(function() {});

// 仅在采集页最近有使用时低频维护；登录失效、限流、页面关闭后停止请求。
async function touchQimaiSession(tabId){
  await credentialsReady;
  qimaiSessionLease={...qimaiSessionLease,until:Date.now()+10*60*1000,toolTabId:tabId};
  await chrome.storage.local.set({qimaiSessionLease:qimaiSessionLease});
  return {success:true,authRequired:qimaiSessionLease.authRequired};
}
async function setQimaiSessionAuth(required){
  qimaiSessionLease={...qimaiSessionLease,authRequired:required};
  await chrome.storage.local.set({qimaiSessionLease:qimaiSessionLease});
}
async function maintainQimaiSession(){
  await credentialsReady;
  if(qimaiMaintenancePromise)return qimaiMaintenancePromise;
  qimaiMaintenancePromise=(async function(){
    if(qimaiSessionLease.until<=Date.now()){scheduleQimaiTabClose(0);return;}
    if(qimaiSessionLease.authRequired||qimaiLoginPromise||qimaiApiTabsInFlight.size||
       (qimaiRestriction&&qimaiRestriction.until>Date.now()))return;
    try{await chrome.tabs.get(qimaiSessionLease.toolTabId);}catch(error){qimaiSessionLease.until=0;await chrome.storage.local.set({qimaiSessionLease:qimaiSessionLease});scheduleQimaiTabClose(0);return;}
    await syncQimaiCookies();
    if(!credentials.cookie)return;
    var result=await proxyApiRequest({url:'https://api.qimai.cn/account/userinfo'});
    if(result.success&&result.data&&Number(result.data.code)===10000)await broadcastToToolPages();
    else if(result.authRequired){
      await setQimaiSessionAuth(true);
      await chrome.tabs.sendMessage(qimaiSessionLease.toolTabId,{type:'qimai-session-expired'}).catch(function(){});
    }
  })();
  try{return await qimaiMaintenancePromise;}finally{qimaiMaintenancePromise=null;}
}
chrome.alarms.onAlarm.addListener(function(alarm){
  if(alarm.name==='qimai-session-maintenance')return maintainQimaiSession().catch(function(){});
});
chrome.alarms.get('qimai-session-maintenance').then(function(alarm){
  if(!alarm)return chrome.alarms.create('qimai-session-maintenance',{periodInMinutes:5});
}).catch(function(){});

// Cookie 才是登录状态；analysis 由官网逐次签名，不能作为持久连接的前提。
async function syncQimaiCookies() {
  await credentialsReady;
  if(qimaiCookieSyncPromise)return qimaiCookieSyncPromise;
  qimaiCookieSyncPromise=(async function(){
    var items=await chrome.cookies.getAll({url:'https://api.qimai.cn/'});
    var cookie=items.map(function(item){return item.name+'='+item.value}).sort().join('; ');
    if(cookie!==credentials.cookie){
      ++qimaiCaptureSequence;
      credentials={...credentials,cookie:cookie||null,timestamp:Date.now()};
      qimaiVerifiedCookie=null;qimaiVerifiedAt=0;
      await chrome.storage.local.set({credentials:credentials});
      await chrome.storage.local.remove('qimaiVerification');
      restoreActionBadge();
    }
    return credentials;
  })();
  try{return await qimaiCookieSyncPromise}finally{qimaiCookieSyncPromise=null}
}

chrome.cookies.onChanged.addListener(function(change){
  if(!/(^|\.)qimai\.cn$/.test(String(change.cookie.domain||'').replace(/^\./,'')))return;
  clearTimeout(qimaiCookieRefreshTimer);
  qimaiCookieRefreshTimer=setTimeout(function(){
    syncQimaiCookies().then(broadcastToToolPages).catch(function(){});
  },500);
});

async function saveQimaiCredentials(token, cookie, sourceUrl) {
  var sequence = ++qimaiCaptureSequence;
  await credentialsReady;
  if (!cookie) {
    var cookies = await chrome.cookies.getAll({ url: 'https://api.qimai.cn/' });
    cookie = cookies.map(function(item) { return item.name + '=' + item.value; }).sort().join('; ');
  }
  if (!token || !cookie || sequence !== qimaiCaptureSequence) return false;
  cookie=cookie.split(';').map(function(item){return item.trim()}).filter(Boolean).sort().join('; ');
  if(cookie!==credentials.cookie){qimaiVerifiedCookie=null;qimaiVerifiedAt=0;}
  credentials = { token: token, cookie: cookie, domain: '.qimai.cn', timestamp: Date.now(), url: sourceUrl };
  await chrome.storage.local.set({ credentials: credentials });
  restoreActionBadge();
  broadcastToToolPages();
  return true;
}

function restoreActionBadge() {
  if (credentials.cookie) {
    chrome.action.setBadgeText({ text: '✓' });
    chrome.action.setBadgeBackgroundColor({ color: '#10b981' });
  } else {
    chrome.action.setBadgeText({ text: '' });
  }
}

function clearBeianNotification() {
  chrome.notifications.clear(BEIAN_NOTIFICATION_ID, function() {
    void chrome.runtime.lastError;
  });
  restoreActionBadge();
}

// 静态 content script 不会自动进入扩展安装/重新加载前已经打开的标签页。
// 主动补注入一次；脚本自身会识别工具页并防止重复注册监听器。
async function injectToolBridgeIntoOpenTabs() {
  try {
    var tabs = await chrome.tabs.query({});
    await Promise.all(tabs.map(async function(tab) {
      if (!tab.id || !/^(https?|file):/i.test(tab.url || '')) return;
      try {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ['content-tool.js']
        });
      } catch (error) {}
    }));
  } catch (error) {}
}

async function focusBrowserTab(tabId) {
  if (!tabId) return;
  try {
    var tab = await chrome.tabs.get(tabId);
    await chrome.tabs.update(tabId, { active: true });
    if (tab.windowId) await chrome.windows.update(tab.windowId, { focused: true });
  } catch (error) {}
}

function checkpointResults(job) {
  var checkpoint = job && job.checkpoint;
  if (!checkpoint) return [];
  var results = Array.isArray(checkpoint.output) ? checkpoint.output.slice() : [];
  var partial = checkpoint.partialSubject;
  if (partial && Array.isArray(partial.apps) && partial.apps.length &&
      !results.some(function(item) { return item.subject === partial.subject; })) {
    results.push(partial);
  }
  return results;
}

async function saveBeianControl(action, senderTabId) {
  var stored = await chrome.storage.local.get('beianJob');
  var job = beianJob || stored.beianJob;
  if (!job) return { success: false, error: '当前没有正在运行的备案任务' };
  if (!/^(pause|resume|stop)$/.test(action || '')) return { success: false, error: '无效的控制指令' };
  job.control = action === 'resume' ? 'running' : action;
  if (senderTabId) job.beianTabId = senderTabId;
  job.status = action === 'pause' ? 'paused' : action === 'resume' ? 'resuming' : 'stopping';
  job.detail = action === 'pause' ? '任务已暂停，断点和已采集数据均已保存。' :
    action === 'resume' ? '任务正在从当前断点继续。' : '正在安全停止并整理已采集数据…';
  beianJob = job;
  await chrome.storage.local.set({ beianJob: job });
  await forwardBeianMessage({ type: 'beian-progress', status: job.status, detail: job.detail });
  return { success: true, active: true, control: job.control, status: job.status, detail: job.detail, tabId: job.beianTabId || null };
}

chrome.notifications.onClicked.addListener(function(notificationId) {
  if (notificationId !== BEIAN_NOTIFICATION_ID) return;
  chrome.storage.local.get('beianJob').then(function(result) {
    var job = beianJob || result.beianJob;
    focusBrowserTab(job && job.verificationTabId);
  });
});

// 首次加载扩展后，自动找到仍然打开的七麦采集页并切回。
chrome.runtime.onInstalled.addListener(function(details) {
  injectToolBridgeIntoOpenTabs();
  if (details.reason !== 'install') return;
  setTimeout(function() {
    chrome.tabs.query({}).then(function(tabs) {
      var toolTab = tabs.find(function(tab) {
        return tab.title === '七麦数据采集工具' ||
          (tab.url && /\/(?:qimai|companytool)\/(?:index\.html)?(?:[?#].*)?$/.test(tab.url));
      });
      if (!toolTab || !toolTab.id) return;
      onboarding = { toolTabId: toolTab.id, toolUrl: toolTab.url || null };
      chrome.storage.local.set({ onboarding: onboarding });
      chrome.tabs.reload(toolTab.id).then(function() {
        chrome.tabs.update(toolTab.id, { active: true });
        if (toolTab.windowId) chrome.windows.update(toolTab.windowId, { focused: true });
      });
    });
  }, 500);
});

chrome.runtime.onStartup.addListener(injectToolBridgeIntoOpenTabs);
injectToolBridgeIntoOpenTabs();

// ===== 1. 监听七麦请求，自动提取凭证 =====
chrome.webRequest.onBeforeSendHeaders.addListener(
  function(details) {
    var requestUrl = new URL(details.url);
    if (requestUrl.hostname !== 'api.qimai.cn') return;
    // 官网客户端代发的请求会生成新签名，不能再触发凭证更新和重复验证。
    if (qimaiApiTabsInFlight.has(details.tabId)) return;
    var tokenMatch = requestUrl.search.match(/[?&]analysis=([^&]+)/);
    var token = null;
    try { token = tokenMatch ? decodeURIComponent(tokenMatch[1]) : null; } catch (e) { return; }
    var cookie = null;
    if (details.requestHeaders) {
      for (var i = 0; i < details.requestHeaders.length; i++) {
        if (details.requestHeaders[i].name.toLowerCase() === 'cookie') {
          cookie = details.requestHeaders[i].value;
          break;
        }
      }
    }
    if (details.initiator && details.initiator.startsWith('chrome-extension://')) return;
    if (token) saveQimaiCredentials(token, cookie, details.url).catch(function() {});
  },
  { urls: ["*://*.qimai.cn/*"] },
  ["requestHeaders", "extraHeaders"]
);

// ===== 2. 代理 file:// 页面发来的 API 请求 =====
chrome.runtime.onMessage.addListener(function(message, sender, sendResponse) {
  if(message.type==='qimai-session-touch'&&sender.tab){
    touchQimaiSession(sender.tab.id).then(sendResponse).catch(function(error){sendResponse({success:false,error:error.message});});
    return true;
  }
  // 获取凭证请求
  if (message.type === 'get-credentials') {
    syncQimaiCookies().then(function() { sendResponse({ success: true, credentials: credentials, restriction: qimaiRestriction, verifiedAt: qimaiVerifiedCookie===credentials.cookie?qimaiVerifiedAt:0 }); }).catch(function(error){sendResponse({success:false,error:error.message})});
    return true;
  }

  // 检查状态
  if (message.type === 'check-status') {
    credentialsReady.then(function() { sendResponse({ success: true, hasCredentials: !!credentials.cookie, credentials: credentials, restriction: qimaiRestriction }); });
    return true;
  }

  // 清除凭证
  if (message.type === 'clear-credentials') {
    ++qimaiCaptureSequence;
    credentialsReady.then(async function() {
      credentials = { cookie: null, token: null, domain: null, timestamp: null, url: null };
      qimaiVerifiedCookie=null;qimaiVerifiedAt=0;
      await chrome.storage.local.remove(['credentials','qimaiVerification']);
      restoreActionBadge();
      sendResponse({ success: true });
    }).catch(function(error) { sendResponse({ success: false, error: error.message }); });
    return true;
  }

  // 手动触发：从七麦标签页获取
  if (message.type === 'manual-capture') {
    captureFromQimaiTab().then(sendResponse).catch(function(error) { sendResponse({ success: false, error: error.message }); });
    return true;
  }

  // content-qimai.js 报告 token
  if (message.type === 'token-found' && message.token &&
      sender.tab && /^https:\/\/([^.]+\.)*qimai\.cn\//.test(sender.tab.url || '')) {
    if (qimaiApiTabsInFlight.has(sender.tab.id)) { sendResponse({ success: true }); return false; }
    saveQimaiCredentials(message.token, null, sender.tab.url).then(function(saved) {
      sendResponse({ success: saved });
    }).catch(function(error) { sendResponse({ success: false, error: error.message }); });
    return true;
  }

  // 代理 API 请求（来自 file:// 页面）
  if (message.type === 'proxy-api') {
    proxyApiRequest(message.request).then(sendResponse);
    return true; // 异步响应
  }
  if (message.type === 'proxy-binary') {
    proxyBinaryRequest(message.request).then(sendResponse);
    return true;
  }

  // 安装向导确认“已固定”后，从工具页打开七麦并记录返回位置。
  // 工具页检测到"未登录七麦"后调用：打开登录页并在登录成功后自动返回、关闭登录页
  if (message.type === 'ensure-qimai-login') {
    beginQimaiLogin(message,sender).then(sendResponse).catch(function(error){sendResponse({success:false,error:error.message})});
    return true;
  }
  // 工具页请求读取扩展自身包内文件（file:// 页面无法 fetch 本地资源，由扩展代读；
  // 这样"保存完整扩展"得到的文件夹永远与当前已装扩展同版本）。
  if (message.type === 'get-extension-files') {
    var wanted = (Array.isArray(message.files) ? message.files : [])
      .filter(function (n) { return typeof n === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(n); });
    Promise.all(wanted.map(function (n) {
      return fetch(chrome.runtime.getURL(n)).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.arrayBuffer().then(function (buf) {
          var bytes = new Uint8Array(buf), bin = '';
          for (var i = 0; i < bytes.length; i += 32768) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
          return { name: n, ok: true, base64: btoa(bin), contentType: r.headers.get('content-type') || 'application/octet-stream' };
        });
      }).catch(function (e) { return { name: n, ok: false, error: String(e && e.message || e) }; });
    })).then(function (files) {
      sendResponse({ success: true, files: files, extensionVersion: chrome.runtime.getManifest().version });
    }).catch(function (e) {
      sendResponse({ success: false, error: String(e && e.message || e) });
    });
    return true;
  }
  // 由工具页请求打开扩展管理页（网页不能跳 chrome://，只有扩展能代开）
  if (message.type === 'open-extension-manager') {
    var mgrTarget = String(message.targetUrl || '');
    if (!/^(chrome|edge|brave|opera|vivaldi):\/\/extensions/.test(mgrTarget)) {
      sendResponse({ success: false, error: '不支持的地址：' + mgrTarget });
      return true;
    }
    chrome.tabs.create({ url: mgrTarget, active: true }).then(function (tab) {
      sendResponse({ success: true, tabId: tab && tab.id });
    }).catch(function (error) {
      sendResponse({ success: false, error: String(error && error.message || error) });
    });
    return true;
  }
  if (message.type === 'start-onboarding') {
    beginQimaiLogin(message,sender).then(sendResponse).catch(function(error){sendResponse({success:false,error:error.message})});
    return true;
  }
  if(message.type==='qimai-auth-confirmed'){
    Promise.resolve(qimaiLoginPromise).then(function(){return returnToToolPage()}).then(function(){scheduleQimaiTabClose();sendResponse({success:true})}).catch(function(error){sendResponse({success:false,error:error.message})});
    return true;
  }

  // 从 APP 备案工具页启动统一采集任务。
  if (message.type === 'start-beian-capture') {
    var cleanSubjects = Array.isArray(message.subjects) ? message.subjects.map(function(item) {
      return String(item || '').trim();
    }).filter(Boolean).slice(0, 50) : [];
    if (!cleanSubjects.length) {
      sendResponse({ success: false, error: '请至少输入一个主体名称' });
      return true;
    }
    clearBeianNotification();
    beianJob = {
      id: Date.now().toString(36),
      subjects: cleanSubjects,
      range: message.range || '1',
      subjectDelay: ['smart', '10', '15', '20', '30', '45'].indexOf(String(message.subjectDelay)) > -1 ? String(message.subjectDelay) : 'smart',
      toolTabId: sender.tab && sender.tab.id ? sender.tab.id : null,
      toolUrl: message.toolUrl || (sender.tab && sender.tab.url) || null,
      blankReloaded: false,
      control: 'running',
      status: 'starting',
      detail: '正在打开工信部备案页…',
      startedAt: Date.now()
    };
    chrome.storage.local.set({ beianJob: beianJob }).then(function() {
      openBeianPage().then(function() {
        sendResponse({ success: true });
      }).catch(function(error) {
        sendResponse({ success: false, error: error.message });
      });
    });
    return true;
  }

  if (message.type === 'get-beian-job') {
    chrome.storage.local.get('beianJob').then(function(result) {
      var job = beianJob || result.beianJob;
      sendResponse({ success: !!job, job: job || null });
    });
    return true;
  }

  if (message.type === 'get-beian-state') {
    chrome.storage.local.get('beianJob').then(function(result) {
      var job = beianJob || result.beianJob;
      sendResponse({
        success: true,
        active: !!job,
        control: job && job.control || 'idle',
        status: job && job.status || 'idle',
        detail: job && job.detail || '',
        startedAt: job && job.startedAt || null
      });
    });
    return true;
  }

  if (message.type === 'beian-control') {
    saveBeianControl(message.action).then(async function(result) {
      if (!result.success) {
        sendResponse(result);
        return;
      }
      var tabId = result.tabId;
      if (!tabId) {
        var tabs = await chrome.tabs.query({ url: '*://*.miit.gov.cn/*' });
        var tab = tabs.find(function(item) { return item.url && item.url.indexOf('beian.miit.gov.cn') > -1; });
        tabId = tab && tab.id;
      }
      if (!tabId) {
        sendResponse({ success: false, error: '未找到正在运行的备案页面' });
        return;
      }
      chrome.tabs.sendMessage(tabId, { type: 'beian-control', action: message.action }, function() {
        var error = chrome.runtime.lastError;
        sendResponse(error ? { success: false, error: '备案页面暂时无法响应控制指令' } : result);
      });
    });
    return true;
  }

  if (message.type === 'beian-control-from-page') {
    saveBeianControl(message.action, sender.tab && sender.tab.id).then(sendResponse);
    return true;
  }

  if (message.type === 'beian-page-blank') {
    chrome.storage.local.get('beianJob').then(function(result) {
      var job = beianJob || result.beianJob;
      if (!job) return;
      var partialResults = checkpointResults(job);
      forwardBeianMessage({
          type: 'beian-progress',
          status: 'error',
          detail: '备案网站当前返回空白页，可能触发访问限制。任务已停止自动请求，请稍后再试；不要连续刷新。'
      }).then(function() {
        if (partialResults.length) {
          return forwardBeianMessage({
            type: 'beian-result',
            result: partialResults,
            range: job.range || '1',
            partial: true,
            error: '备案网站当前返回空白页，任务已终止'
          });
        }
      }).then(function() {
        clearBeianNotification();
        returnToBeianTool(job);
        beianJob = null;
        chrome.storage.local.remove('beianJob');
      });
    });
    sendResponse({ success: true });
    return true;
  }

  if (message.type === 'beian-progress') {
    chrome.storage.local.get('beianJob').then(function(result) {
      var job = beianJob || result.beianJob;
      if (!job) return;
      job.beianTabId = sender.tab && sender.tab.id ? sender.tab.id : job.beianTabId;
      job.status = message.status || job.status || 'running';
      job.detail = message.detail || '';
      if (job.status === 'paused') job.control = 'pause';
      if (!/^(paused|stopping)$/.test(job.status)) job.control = 'running';
      beianJob = job;
      chrome.storage.local.set({ beianJob: job });
    });
    forwardBeianMessage({ type: 'beian-progress', status: message.status, detail: message.detail || '' });
    sendResponse({ success: true });
    return true;
  }

  if (message.type === 'beian-checkpoint') {
    chrome.storage.local.get('beianJob').then(function(result) {
      var job = beianJob || result.beianJob;
      if (!job) return;
      job.beianTabId = sender.tab && sender.tab.id ? sender.tab.id : job.beianTabId;
      job.checkpoint = message.checkpoint || null;
      beianJob = job;
      chrome.storage.local.set({ beianJob: job });
    });
    sendResponse({ success: true });
    return true;
  }

  if (message.type === 'beian-verification-needed') {
    chrome.storage.local.get('beianJob').then(function(result) {
      var job = beianJob || result.beianJob;
      if (!job) return;
      job.verificationPending = true;
      job.verificationTabId = sender.tab && sender.tab.id ? sender.tab.id : null;
      job.checkpoint = message.checkpoint || job.checkpoint || null;
      beianJob = job;
      chrome.storage.local.set({ beianJob: job });
      chrome.action.setBadgeText({ text: '!' });
      chrome.action.setBadgeBackgroundColor({ color: '#f59e0b' });
      chrome.notifications.create(BEIAN_NOTIFICATION_ID, {
        type: 'basic',
        iconUrl: 'icon128.png',
        title: 'APP 备案需要人工验证',
        message: '主体“' + (message.subject || '当前主体') + '”出现安全验证。已暂停请求并切换到备案页面，完成后会自动继续。',
        priority: 2,
        requireInteraction: true
      }, function() {
        void chrome.runtime.lastError;
      });
      focusBrowserTab(job.verificationTabId);
    });
    sendResponse({ success: true });
    return true;
  }

  if (message.type === 'beian-verification-cleared') {
    chrome.storage.local.get('beianJob').then(function(result) {
      var job = beianJob || result.beianJob;
      if (job) {
        job.verificationPending = false;
        beianJob = job;
        chrome.storage.local.set({ beianJob: job });
      }
      clearBeianNotification();
    });
    sendResponse({ success: true });
    return true;
  }

  if (message.type === 'beian-fatal') {
    chrome.storage.local.get('beianJob').then(function(result) {
      var job = beianJob || result.beianJob;
      if (!job) return;
      var partialResults = checkpointResults(job);
      forwardBeianMessage({
        type: 'beian-progress',
        status: 'error',
        detail: message.detail || '备案采集已终止'
      }).then(function() {
        if (partialResults.length) {
          return forwardBeianMessage({
            type: 'beian-result',
            result: partialResults,
            range: job.range || '1',
            partial: true,
            error: message.detail || '备案采集已终止'
          });
        }
      }).then(function() {
        clearBeianNotification();
        returnToBeianTool(job);
        beianJob = null;
        chrome.storage.local.remove('beianJob');
      });
    });
    sendResponse({ success: true });
    return true;
  }

  if (message.type === 'beian-stopped') {
    chrome.storage.local.get('beianJob').then(function(result) {
      var job = beianJob || result.beianJob;
      if (!job) return;
      var partialResults = checkpointResults(job);
      forwardBeianMessage({
        type: 'beian-result',
        result: partialResults,
        range: job.range || '1',
        partial: true,
        error: message.detail || '任务已由用户停止，已保留完成的数据'
      }).then(function() {
        clearBeianNotification();
        returnToBeianTool(job);
        beianJob = null;
        chrome.storage.local.remove('beianJob');
      });
    });
    sendResponse({ success: true });
    return true;
  }

  if (message.type === 'beian-result') {
    chrome.storage.local.get('beianJob').then(function(result) {
      var job = beianJob || result.beianJob;
      forwardBeianMessage({
        type: 'beian-result',
        result: Array.isArray(message.result) ? message.result : [],
        range: message.range || (job && job.range) || '1',
        partial: false
      }).then(function() {
        clearBeianNotification();
        returnToBeianTool(job);
        beianJob = null;
        chrome.storage.local.remove('beianJob');
      });
    });
    sendResponse({ success: true });
    return true;
  }

  // ===== 点点数据采集 2.0：扩展后台直连，不再依赖点点网页注入 =====
  if (isDdV2Message(message && message.type)) {
    handleDdV2Message(message, sender).then(sendResponse).catch(function(error) {
      sendResponse({ success: false, error: String(error && error.message || error || '点点后台任务失败') });
    });
    return true;
  }

  // ===== 旧版点点数据采集（2.0 路由已在上方截获，仅保留兼容旧消息） =====
  if (message.type === 'start-dd-capture') {
    var ddKeywords = Array.isArray(message.keywords) ? message.keywords.map(function(item) {
      return String(item || '').trim();
    }).filter(Boolean).slice(0, 30) : [];
    if (!ddKeywords.length) {
      sendResponse({ success: false, error: '请至少输入一个品类关键词' });
      return true;
    }
    var ddTopN = parseInt(message.topN, 10);
    if (!(ddTopN > 0)) ddTopN = 50;
    ddTopN = Math.min(ddTopN, 100);
    chrome.storage.local.get('ddJob').then(function(stored) {
      var existing = ddJob || stored.ddJob;
      if (existing) {
        recoverDdJob(existing);
        sendResponse({
          success: false,
          existing: true,
          error: '已有点点数据任务正在运行，正在自动恢复该任务，请勿重复启动。',
          control: existing.control || 'running',
          status: existing.status || 'starting',
          detail: existing.detail || '正在恢复已有任务…'
        });
        return;
      }
      ddJob = {
        id: Date.now().toString(36),
        keywords: ddKeywords,
        topN: ddTopN,
        toolTabId: sender.tab && sender.tab.id ? sender.tab.id : null,
        toolUrl: message.toolUrl || (sender.tab && sender.tab.url) || null,
        ddTabId: null,
        control: 'running',
        status: 'starting',
        detail: '正在连接已登录的点点数据页面…',
        startedAt: Date.now(),
        extensionVersion: chrome.runtime.getManifest().version
      };
      var newJob = ddJob;
      chrome.storage.local.set({ ddJob: newJob }).then(function() {
        var firstUrl = 'https://app.diandian.com/';
        openDdPage(firstUrl).then(function(tabId) {
          if (tabId && ddJob && ddJob.id === newJob.id) {
            ddJob.ddTabId = tabId;
            chrome.storage.local.set({ ddJob: ddJob });
            // 页面加载后由 background 主动推送任务，双保险覆盖轮询索取失败
            scheduleDdJobPush(ddJob.id, tabId);
          }
          if (!tabId && ddJob && ddJob.id === newJob.id) {
            ddJob = null;
            chrome.storage.local.remove('ddJob');
          }
          sendResponse(tabId ? { success: true } : { success: false, error: '无法打开点点数据页面' });
        }).catch(function(error) {
          if (ddJob && ddJob.id === newJob.id) {
            ddJob = null;
            chrome.storage.local.remove('ddJob');
          }
          sendResponse({ success: false, error: error.message });
        });
      });
    });
    return true;
  }

  if (message.type === 'dd-content-ready') {
    chrome.storage.local.get('ddJob').then(async function(result) {
      var job = ddJob || result.ddJob;
      var senderTabId = sender.tab && sender.tab.id ? sender.tab.id : null;
      if (job && senderTabId && (!job.ddTabId || job.ddTabId === senderTabId)) {
        job.ddTabId = senderTabId;
        job.contentReadyAt = Date.now();
        job.injectionError = '';
        job.status = job.control === 'pause' ? 'paused' : 'loading';
        job.detail = job.control === 'pause' ? '点点执行桥接已就绪，任务仍处于暂停状态。' : '点点执行桥接已就绪，正在下发采集任务…';
        ddJob = job;
        await chrome.storage.local.set({ ddJob: job });
        await forwardDdMessage(Object.assign({ type: 'dd-progress', status: job.status, detail: job.detail }, job.progress || {}), job);
      }
      sendResponse({ success: true, active: !!job });
    });
    return true;
  }

  if (message.type === 'get-dd-job') {
    chrome.storage.local.get('ddJob').then(async function(result) {
      var job = ddJob || result.ddJob;
      if (job) {
        var senderTabId = sender.tab && sender.tab.id ? sender.tab.id : null;
        var boundAlive = false;
        if (job.ddTabId) {
          try { await chrome.tabs.get(job.ddTabId); boundAlive = true; } catch (error) {}
        }
        if (boundAlive && senderTabId && job.ddTabId !== senderTabId) {
          // 任务已绑定在其他标签页运行，拒绝重复下发，避免两个页面同时执行导致断点错乱
          sendResponse({ success: false, job: null });
          return;
        }
        if (senderTabId && job.ddTabId !== senderTabId) {
          job.ddTabId = senderTabId;
          ddJob = job;
          chrome.storage.local.set({ ddJob: job });
        }
      }
      sendResponse({ success: !!job, job: job || null });
    });
    return true;
  }

  if (message.type === 'get-dd-state') {
    chrome.storage.local.get('ddJob').then(function(result) {
      var job = ddJob || result.ddJob;
      if (job) recoverDdJob(job);
      sendResponse(Object.assign({
        success: true,
        active: !!job,
        control: job && job.control || 'idle',
        status: job && job.status || 'idle',
        detail: job && job.detail || ''
      }, job && job.progress || {}));
    });
    return true;
  }

  if (message.type === 'dd-control') {
    saveDdControl(message.action).then(async function(result) {
      if (!result.success) {
        sendResponse(result);
        return;
      }
      var tabId = result.tabId;
      if (!tabId) {
        var tabs = await chrome.tabs.query({ url: '*://*.diandian.com/*' });
        var tab = chooseDdTab(tabs);
        tabId = tab && tab.id;
      }
      if (!tabId) {
        if (message.action === 'stop') {
          var stoppedStored = await chrome.storage.local.get('ddJob');
          var stoppedJob = ddJob || stoppedStored.ddJob;
          if (stoppedJob) {
            await finishDdJob(stoppedJob, {
              result: ddCheckpointResults(stoppedJob),
              partial: true,
              error: '任务已停止；原点点数据标签页已经关闭，已保留现有数据。'
            });
          }
          sendResponse({ success: true, active: false, control: 'idle', status: 'idle', detail: '任务已停止并保留现有数据。' });
          return;
        }
        sendResponse({ success: false, error: '未找到正在运行的点点数据页面' });
        return;
      }
      chrome.tabs.sendMessage(tabId, { type: 'diandian-control', action: message.action }, async function() {
        var error = chrome.runtime.lastError;
        if (error && message.action === 'stop') {
          var failedStored = await chrome.storage.local.get('ddJob');
          var failedJob = ddJob || failedStored.ddJob;
          if (failedJob) {
            await finishDdJob(failedJob, {
              result: ddCheckpointResults(failedJob),
              partial: true,
              error: '任务已停止；点点数据页面未响应，已保留现有数据。'
            });
          }
          sendResponse({ success: true, active: false, control: 'idle', status: 'idle', detail: '任务已停止并保留现有数据。' });
          return;
        }
        sendResponse(error ? { success: false, error: '点点数据页面暂时无法响应控制指令' } : result);
      });
    });
    return true;
  }

  if (message.type === 'dd-control-from-page') {
    chrome.storage.local.get('ddJob').then(function(result) {
      var job = ddJob || result.ddJob;
      if (!isCurrentDdMessage(job, message, sender)) {
        sendResponse({ success: false, error: '该控制指令不属于当前点点数据任务' });
        return;
      }
      saveDdControl(message.action, sender.tab && sender.tab.id).then(sendResponse);
    });
    return true;
  }

  if (message.type === 'dd-progress') {
    chrome.storage.local.get('ddJob').then(async function(result) {
      var job = ddJob || result.ddJob;
      if (!job || !isCurrentDdMessage(job, message, sender)) return;
      if (job) {
        job.ddTabId = sender.tab && sender.tab.id ? sender.tab.id : job.ddTabId;
        job.status = message.status || job.status || 'running';
        job.detail = message.detail || '';
        job.lastProgressAt = Date.now();
        job.progress = {
          keywordsTotal: message.keywordsTotal || 0,
          keywordIndex: message.keywordIndex || 0,
          keyword: message.keyword || '',
          appIndex: message.appIndex || 0,
          appCount: message.appCount || 0,
          appName: message.appName || '',
          phase: message.phase || '',
          validCount: message.validCount || 0,
          totalValid: message.totalValid || 0,
          overallPercent: message.overallPercent || 0
        };
        if (job.status === 'paused') job.control = 'pause';
        else if (!/^(paused|stopping)$/.test(job.status)) job.control = 'running';
        ddJob = job;
        await chrome.storage.local.set({ ddJob: job });
      }
      await forwardDdMessage({
        type: 'dd-progress',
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
      }, job);
    });
    sendResponse({ success: true });
    return true;
  }

  if (message.type === 'dd-checkpoint') {
    chrome.storage.local.get('ddJob').then(function(result) {
      var job = ddJob || result.ddJob;
      if (!job || !isCurrentDdMessage(job, message, sender)) {
        sendResponse({ success: true });
        return;
      }
      job.ddTabId = sender.tab && sender.tab.id ? sender.tab.id : job.ddTabId;
      job.checkpoint = message.checkpoint || null;
      ddJob = job;
      chrome.storage.local.set({ ddJob: job }).then(function() {
        sendResponse({ success: true });
      });
    });
    return true;
  }

  if (message.type === 'dd-result') {
    chrome.storage.local.get('ddJob').then(function(result) {
      var job = ddJob || result.ddJob;
      if (!isCurrentDdMessage(job, message, sender)) return;
      finishDdJob(job, { result: message.result, partial: false, error: '' });
    });
    sendResponse({ success: true });
    return true;
  }

  if (message.type === 'dd-fatal') {
    chrome.storage.local.get('ddJob').then(function(result) {
      var job = ddJob || result.ddJob;
      if (!isCurrentDdMessage(job, message, sender)) return;
      var partial = Array.isArray(message.result) ? message.result : ddCheckpointResults(job);
      var loginRequired = /登录|尚未登录|请先登录/.test(message.detail || '');
      finishDdJob(job, {
        result: partial,
        partial: true,
        error: message.detail || '点点数据采集已终止',
        keepDdTabActive: loginRequired
      });
    });
    sendResponse({ success: true });
    return true;
  }

  if (message.type === 'dd-stopped') {
    chrome.storage.local.get('ddJob').then(function(result) {
      var job = ddJob || result.ddJob;
      if (!isCurrentDdMessage(job, message, sender)) return;
      var partial = Array.isArray(message.result) ? message.result : ddCheckpointResults(job);
      finishDdJob(job, {
        result: partial,
        partial: true,
        error: message.detail || '任务已由用户停止，已保留完成的数据'
      });
    });
    sendResponse({ success: true });
    return true;
  }

  return false;
});

// ===== 七麦官网客户端请求 =====
// 此函数由 scripting 在七麦页 MAIN world 执行，不能引用后台的变量。
async function requestQimaiInPage(request) {
  try {
    if (location.hostname !== 'www.qimai.cn' && location.hostname !== 'qimai.cn') {
      return { success: false, error: '当前标签页不是七麦官网', unavailable: true };
    }
    var url = new URL(request.url);
    if (url.protocol !== 'https:' || url.hostname !== 'api.qimai.cn' ||
        !['/search/android', '/andapp/download', '/account/userinfo'].includes(url.pathname)) {
      return { success: false, error: '不支持的七麦数据接口' };
    }
    var client = null;
    for (var attempt = 0; attempt < 32; attempt++) {
      var nodes = Array.from(document.querySelectorAll('#app, #app > *'));
      if (!nodes.length) nodes = Array.from(document.querySelectorAll('body *')).slice(0, 100);
      for (var node of nodes) {
        var instance = node.__vue__;
        if (instance && instance.$http && typeof instance.$http.get === 'function') {
          client = instance.$http;
          break;
        }
      }
      if (client) break;
      await new Promise(function(resolve) { setTimeout(resolve, 250); });
    }
    if (!client) return { success: false, error: '七麦页面尚未加载完成，请刷新七麦页后重试', unavailable: true };
    // 官方 $http.get(path, {params}) 会为接口、参数和当前时间生成 analysis。
    // 丢弃网页旧签名，浏览器在七麦页面中自动携带当前 Cookie 和请求来源。
    var params = Object.create(null);
    url.searchParams.forEach(function(value, key) { if (key !== 'analysis') params[key] = value; });
    var timer;
    try {
      var response = await Promise.race([
        client.get(url.pathname, { params: params }),
        new Promise(function(resolve, reject) {
          timer = setTimeout(function() { reject(new Error('七麦接口请求超时，请稍后重试')); }, 15000);
        })
      ]);
      if (!response || !response.data || typeof response.data !== 'object') {
        return { success: false, error: '七麦接口返回了非 JSON 数据' };
      }
      return { success: true, status: response.status || 200, data: response.data };
    } finally { clearTimeout(timer); }
  } catch (error) {
    var detail=error.message||'七麦接口请求失败';
    return { success: false, error: detail, recoverable: /超时|timeout|network|failed to fetch|ERR_/i.test(detail) };
  }
}

async function getQimaiApiTab() {
  clearTimeout(qimaiTabCloseTimer);
  if(qimaiTabClosePromise)await qimaiTabClosePromise;
  if (qimaiApiTabPromise) return qimaiApiTabPromise;
  qimaiApiTabPromise = (async function() {
    if (qimaiApiTabId) {
      try {
        var current = await chrome.tabs.get(qimaiApiTabId);
        if (/^https?:\/\/(?:www\.)?qimai\.cn(?:\/|$)/.test(current.pendingUrl || current.url || '')) return current;
      } catch (error) {}
      qimaiApiTabId = null;
    }
    var tabs = (await chrome.tabs.query({})).filter(function(tab){
      return /^https?:\/\/(?:www\.)?qimai\.cn(?:\/|$)/.test(tab.pendingUrl||tab.url||'');
    });
    tabs.sort(function(a, b) { return Number(b.active) - Number(a.active) || (b.lastAccessed || 0) - (a.lastAccessed || 0); });
    var tab = tabs[0];
    if (!tab) {
      tab = await chrome.tabs.create({ url: 'https://www.qimai.cn/', active: false });
      qimaiOwnedTabs.add(tab.id);
      await chrome.storage.local.set({qimaiOwnedTabs:Array.from(qimaiOwnedTabs)});
      // tabs.create 可能先返回 about:blank，等待导航进入七麦再注入。
      for (var attempt = 0; attempt < 30; attempt++) {
        if (/^https:\/\/(?:www\.)?qimai\.cn\//.test(tab.url || '')) break;
        await new Promise(function(resolve) { setTimeout(resolve, 100); });
        tab = await chrome.tabs.get(tab.id);
      }
    }
    qimaiApiTabId = tab.id;
    return tab;
  })();
  try { return await qimaiApiTabPromise; }
  finally { qimaiApiTabPromise = null; }
}

function scheduleQimaiTabClose(delay) {
  clearTimeout(qimaiTabCloseTimer);
  qimaiTabCloseTimer=setTimeout(async function(){
    if(qimaiLoginPromise||qimaiApiTabPromise||qimaiTabClosePromise)return;
    qimaiTabClosePromise=(async function(){
    for(var id of Array.from(qimaiOwnedTabs)){
      if(qimaiApiTabsInFlight.has(id)||(onboarding.loginTabId===id))continue;
      try{
        var tab=await chrome.tabs.get(id);
        if(qimaiApiTabsInFlight.has(id)||onboarding.loginTabId===id)continue;
        if(qimaiApiTabId===id)qimaiApiTabId=null;
        if(/^https:\/\/(?:www\.)?qimai\.cn\//.test(tab.url||''))await chrome.tabs.remove(id);
      }catch(error){}
      qimaiOwnedTabs.delete(id);
      if(qimaiApiTabId===id)qimaiApiTabId=null;
    }
    try{await chrome.storage.local.set({qimaiOwnedTabs:Array.from(qimaiOwnedTabs)});}catch(error){}
    })();
    try{await qimaiTabClosePromise}finally{qimaiTabClosePromise=null}
  },delay==null?15*60*1000:delay);
}

async function recoverQimaiApiTab(tabId,generation){
  if(qimaiRecoveryPromise)return qimaiRecoveryPromise;
  if(generation!==qimaiRecoveryGeneration)return getQimaiApiTab();
  ++qimaiRecoveryGeneration;
  qimaiRecoveryPromise=(async function(){
    try{
      await chrome.tabs.reload(tabId);
      for(var attempt=0;attempt<30;attempt++){
        await new Promise(function(resolve){setTimeout(resolve,100)});
        var tab=await chrome.tabs.get(tabId);
        if(tab.status==='complete')break;
      }
      return await chrome.tabs.get(tabId);
    }catch(error){qimaiApiTabId=null;return getQimaiApiTab()}
  })();
  try{return await qimaiRecoveryPromise}finally{qimaiRecoveryPromise=null}
}

// ===== 代理 API 请求 =====
async function proxyApiRequest(request) {
  await credentialsReady;
  return executeQimaiApiRequest(request);
}

async function executeQimaiApiRequest(request) {
  var tabId;
  var recoveryGeneration=qimaiRecoveryGeneration;
  try {
    var url = new URL(request.url);
    if (url.protocol !== 'https:' || url.hostname !== 'api.qimai.cn' ||
        !['/search/android', '/andapp/download', '/account/userinfo'].includes(url.pathname)) {
      return { success: false, error: '不支持的七麦数据接口' };
    }
    if (String(request.method || 'GET').toUpperCase() !== 'GET' || request.body) {
      return { success: false, error: '七麦数据接口仅支持 GET 请求' };
    }
    if (qimaiRestriction && qimaiRestriction.until > Date.now()) {
      return { success: false, error: qimaiRestriction.message, code: qimaiRestriction.code, retryAt: qimaiRestriction.until };
    }
    if (qimaiRestriction) {
      qimaiRestriction = null;
      await chrome.storage.local.remove('qimaiRestriction');
    }
    url.searchParams.delete('analysis');
    var tab = await getQimaiApiTab();
    tabId = tab.id;
    qimaiApiTabsInFlight.set(tabId, (qimaiApiTabsInFlight.get(tabId) || 0) + 1);
    var results;
    for(var attempt=0;attempt<2;attempt++){
      try{
        results=await chrome.scripting.executeScript({target:{tabId:tabId},world:'MAIN',func:requestQimaiInPage,args:[{url:url.href}]});
        var response=results[0]&&results[0].result;
        var data=response&&response.data;
        var staleSession=response&&response.success&&data&&(
          (url.pathname==='/account/userinfo'&&Number(data.code)===10000&&(!data.userinfo||!data.userinfo.username))||
          Number(data.code)===10602||/未登录|登录失效|登录已过期|请.*登录|not logged|login expired/i.test(String(data.msg||data.message||'')));
        if(!response||(!response.unavailable&&!response.recoverable&&!staleSession)||attempt===1)break;
      }catch(error){if(attempt===1)throw error}
      var recovered=await recoverQimaiApiTab(tabId,recoveryGeneration);
      if(recovered.id!==tabId){
        var oldCount=(qimaiApiTabsInFlight.get(tabId)||1)-1;
        if(oldCount)qimaiApiTabsInFlight.set(tabId,oldCount);else qimaiApiTabsInFlight.delete(tabId);
        tabId=recovered.id;qimaiApiTabsInFlight.set(tabId,(qimaiApiTabsInFlight.get(tabId)||0)+1);
      }
    }
    var result = results && results[0] && results[0].result || { success: false, error: '七麦页面未返回结果，请刷新七麦页后重试' };
    if (result.success && result.data && Number(result.data.code) === 10605) {
      qimaiRestriction = {
        code: 10605, until: Date.now() + 30 * 60 * 1000,
        message: String(result.data.msg || result.data.message || '当前网络或账号异常，请半小时后重试')
      };
      await chrome.storage.local.set({ qimaiRestriction: qimaiRestriction });
      broadcastToToolPages();
      return { success: false, error: qimaiRestriction.message, code: 10605, retryAt: qimaiRestriction.until };
    }
    if(result.success&&result.data){
      var data=result.data;
      var guest=url.pathname==='/account/userinfo'&&Number(data.code)===10000&&(!data.userinfo||!data.userinfo.username);
      if(guest||/未登录|登录失效|登录已过期|请.*登录|not logged|login expired/i.test(String(data.msg||data.message||''))){
        await setQimaiSessionAuth(true);
        qimaiVerifiedCookie=null;qimaiVerifiedAt=0;
        await chrome.storage.local.remove('qimaiVerification');
        return {success:false,error:'七麦登录已过期，请在自动打开的七麦页完成登录',authRequired:true};
      }
      if(url.pathname==='/account/userinfo'&&Number(data.code)===10000){
        await setQimaiSessionAuth(false);
        await syncQimaiCookies();
        qimaiVerifiedCookie=credentials.cookie;qimaiVerifiedAt=Date.now();
        await chrome.storage.local.set({credentials:credentials,qimaiVerification:{cookie:qimaiVerifiedCookie,at:qimaiVerifiedAt}});
      }
    }
    return result;
  } catch (error) {
    return { success: false, error: error.message };
  } finally {
    if (tabId) {
      var remaining = (qimaiApiTabsInFlight.get(tabId) || 1) - 1;
      if (remaining) qimaiApiTabsInFlight.set(tabId, remaining);
      else qimaiApiTabsInFlight.delete(tabId);
      scheduleQimaiTabClose();
    }
  }
}

// ===== 代理 Logo 图片，并以 base64 返回给工具页 =====
function isPublicImageUrl(url) {
  if (!url || url.protocol !== 'https:') return false;
  var host = String(url.hostname || '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') || host === '::1') return false;
  var match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (match) {
    var a = Number(match[1]), b = Number(match[2]);
    if (a === 10 || a === 127 || a === 0 || a >= 224 ||
        (a === 169 && b === 254) || (a === 192 && b === 168) ||
        (a === 172 && b >= 16 && b <= 31)) return false;
  }
  return !/^(fc|fd|fe80)/i.test(host.replace(/^\[|\]$/g, ''));
}
async function proxyBinaryRequest(request) {
  try {
    var url = new URL(request.url);
    if (!isPublicImageUrl(url)) return { success: false, error: '不允许访问非公开图片地址' };
    var response = await fetch(url.href, {
      method: 'GET',
      credentials: url.hostname === 'qimai.cn' || url.hostname.endsWith('.qimai.cn') ? 'include' : 'omit',
      redirect: 'follow',
      headers: { 'Accept': 'image/png,image/jpeg,image/*;q=0.8,*/*;q=0.5' }
    });
    if (!isPublicImageUrl(new URL(response.url))) throw new Error('图片重定向到了非公开地址');
    if (!response.ok) throw new Error('图片请求失败: HTTP ' + response.status);
    var declaredLength = Number(response.headers.get('content-length') || 0);
    if (declaredLength > 5 * 1024 * 1024) throw new Error('图片超过 5MB');
    var bytes = new Uint8Array(await response.arrayBuffer());
    if (!bytes.length) throw new Error('图片内容为空');
    if (bytes.length > 5 * 1024 * 1024) throw new Error('图片超过 5MB');
    var binary = '';
    for (var i = 0; i < bytes.length; i += 32768) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
    }
    return {
      success: true,
      data: {
        base64: btoa(binary),
        contentType: response.headers.get('content-type') || 'application/octet-stream'
      }
    };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

// 为"登录七麦"单独开一个标签并记录 id，登录成功后由 returnToToolPage 关闭它。
async function openQimaiLoginTab() {
  var tab=await getQimaiApiTab();
  await chrome.tabs.update(tab.id,{active:true});
  if(tab.windowId)await chrome.windows.update(tab.windowId,{focused:true});
  return {id:tab.id,created:qimaiOwnedTabs.has(tab.id)};
}

async function openQimaiPage() {
  return openQimaiLoginTab();
}

async function beginQimaiLogin(message,sender){
  await credentialsReady;
  if(qimaiLoginPromise)return qimaiLoginPromise;
  qimaiLoginPromise=(async function(){
    onboarding={toolTabId:sender.tab&&sender.tab.id||null,toolUrl:message.toolUrl||sender.tab&&sender.tab.url||null};
    var tab=await openQimaiLoginTab();
    onboarding.loginTabId=tab.id;onboarding.closeLoginTab=tab.created;
    await chrome.storage.local.set({onboarding:onboarding});
    return {success:true,loginTabId:tab.id};
  })();
  try{return await qimaiLoginPromise}finally{qimaiLoginPromise=null}
}

async function openBeianPage() {
  var targetUrl = 'https://beian.miit.gov.cn/';
  var tabs = await chrome.tabs.query({ url: '*://*.miit.gov.cn/*' });
  var tab = tabs.find(function(item) { return item.url && item.url.indexOf('beian.miit.gov.cn') > -1; });
  if (tab && tab.id) {
    await chrome.tabs.update(tab.id, { active: true, url: targetUrl });
    if (tab.windowId) await chrome.windows.update(tab.windowId, { focused: true });
    return;
  }
  await chrome.tabs.create({ url: targetUrl, active: true });
}

async function forwardBeianMessage(message) {
  var stored = await chrome.storage.local.get('beianJob');
  var job = stored.beianJob || beianJob;
  if (!job) return;
  var tab = null;
  if (job.toolTabId) {
    try { tab = await chrome.tabs.get(job.toolTabId); } catch (error) {}
  }
  if (tab && tab.id) {
    await chrome.tabs.sendMessage(tab.id, message).catch(function() {});
  }
}

// ===== 点点数据采集任务 =====
var DD_ENGINE_KIND = 'direct-signed-tab-v3';
var DD_OFFSCREEN_URL = 'diandian-worker.html';

function isDdV2Message(type) {
  return type === 'start-dd-capture' || type === 'get-dd-state' || type === 'dd-control' ||
    type === 'dd-engine-progress' || type === 'dd-engine-checkpoint' || type === 'dd-engine-result' ||
    type === 'dd-engine-api-request';
}

async function ensureDdOffscreen() {
  if (!chrome.offscreen || typeof chrome.offscreen.createDocument !== 'function') {
    throw new Error('当前 Edge 版本不支持后台采集文档，请升级 Edge 后重试。');
  }
  if (chrome.runtime.getContexts) {
    var contexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [chrome.runtime.getURL(DD_OFFSCREEN_URL)]
    });
    if (contexts && contexts.length) return;
  }
  try {
    await chrome.offscreen.createDocument({
      url: DD_OFFSCREEN_URL,
      reasons: ['DOM_SCRAPING'],
      justification: '在扩展后台使用已登录账号采集点点数据，不依赖网页标签页或页面注入。'
    });
  } catch (error) {
    if (!/single offscreen|already exists|已有/i.test(String(error && error.message || error))) throw error;
  }
}

async function sendDdEngine(message) {
  await ensureDdOffscreen();
  return chrome.runtime.sendMessage(message);
}

async function sendDdApiTab(tabId, message) {
  return new Promise(function(resolve, reject) {
    chrome.tabs.sendMessage(tabId, message, { frameId: 0 }, function(response) {
      var error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve(response);
    });
  });
}

async function ensureDdApiTab(job) {
  var tab = null;
  if (job && job.ddApiTabId) {
    try {
      tab = await chrome.tabs.get(job.ddApiTabId);
      if (!tab.url || tab.url.indexOf('app.diandian.com') < 0) tab = null;
    } catch (error) { tab = null; }
  }
  if (!tab) {
    var createOptions = { url: 'https://app.diandian.com/', active: false };
    if (job && job.toolTabId) {
      try {
        var toolTab = await chrome.tabs.get(job.toolTabId);
        if (toolTab && toolTab.windowId) createOptions.windowId = toolTab.windowId;
      } catch (error) {}
    }
    tab = await chrome.tabs.create(createOptions);
    if (!tab || !tab.id) throw new Error('无法创建点点后台签名标签');
    job.ddApiTabId = tab.id;
    ddJob = job;
    await chrome.storage.local.set({ ddJob: job });
  }
  try { await chrome.tabs.update(tab.id, { autoDiscardable: false }); } catch (error) {}
  for (var readyAttempt = 0; readyAttempt < 50; readyAttempt++) {
    try {
      var currentTab = await chrome.tabs.get(tab.id);
      if (currentTab.status === 'complete') break;
    } catch (error) {}
    await new Promise(function(resolve) { setTimeout(resolve, 200); });
  }
  // 绝大多数请求都会复用同一个专用标签。先探活已有桥接，只有桥接确实
  // 不存在时才重新注入，避免 Edge 偶发把签名标签反复切到前台。
  try {
    var existingPong = await sendDdApiTab(tab.id, { type: 'dd-api-ping' });
    if (existingPong && existingPong.success) return tab.id;
  } catch (error) {}
  // Edge 个别配置不会自动注册新声明的 content script；专用标签是刚创建且禁止休眠的，
  // 此处主动注入只作用于该临时标签，不会触碰用户已有的点点页面。
  async function injectBridge() {
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['diandian-api-bridge.js'], world: 'ISOLATED' });
    } catch (error) {
      throw new Error('ISOLATED: ' + String(error && error.message || error));
    }
  }
  try {
    await injectBridge();
  } catch (error) {
    var injectionError = String(error && error.message || error);
    if (!/Blocked/i.test(injectionError)) throw new Error('点点签名桥接注入失败：' + injectionError);
    // 实际 Edge 的企业策略禁止向后台标签注入。只在初始化时自动短暂激活专用标签，
    // 完成桥接后立即恢复工具页；后续采集不再切换页面。
    try {
      if (tab.windowId) await chrome.windows.update(tab.windowId, { focused: true });
      await chrome.tabs.update(tab.id, { active: true, autoDiscardable: false });
      // 实际 Edge 在后台完成的页面仍可能保留受限渲染上下文；活动状态下刷新一次，
      // 等新文档完整加载后再注入，避免持续得到 Blocked。
      await chrome.tabs.reload(tab.id);
      for (var wakeAttempt = 0; wakeAttempt < 80; wakeAttempt++) {
        var awakened = await chrome.tabs.get(tab.id);
        if (awakened.status === 'complete') break;
        await new Promise(function(resolve) { setTimeout(resolve, 250); });
      }
      await new Promise(function(resolve) { setTimeout(resolve, 800); });
      await injectBridge();
    } catch (retryError) {
      throw new Error('点点签名桥接激活后仍失败：' + String(retryError && retryError.message || retryError));
    } finally {
      if (job && job.toolTabId) {
        try { await chrome.tabs.update(job.toolTabId, { active: true }); } catch (restoreError) {}
      }
    }
  }
  var lastError = null;
  for (var i = 0; i < 60; i++) {
    try {
      var pong = await sendDdApiTab(tab.id, { type: 'dd-api-ping' });
      if (pong && pong.success) {
        return tab.id;
      }
    } catch (error) { lastError = error; }
    await new Promise(function(resolve) { setTimeout(resolve, 300); });
  }
  throw new Error('点点后台签名环境没有就绪' + (lastError ? '：' + lastError.message : ''));
}

async function proxyDdV2Api(message) {
  var stored = await chrome.storage.local.get('ddJob');
  var job = ddJob || stored.ddJob;
  if (!job || job.engine !== DD_ENGINE_KIND || message.jobId !== job.id) return { success: false, error: '点点任务已经结束' };
  try {
    var tabId = await ensureDdApiTab(job);
    return await sendDdApiTab(tabId, { type: 'dd-api-request', path: message.path, params: message.params || {}, noCancel: !!message.noCancel });
  } catch (error) {
    return { success: false, error: String(error && error.message || error || '点点签名请求失败') };
  }
}

function newDdV2Checkpoint(keywords) {
  var results = {};
  (keywords || []).forEach(function(keyword) {
    results[keyword] = { 'OPPO': [], 'vivo': [], '小米': [], '荣耀': [] };
  });
  return { keywordIndex: 0, stage: 'search', tasks: [], utasks: [], pvalues: {}, ftasks: [], qtasks: [], qIndex: 0, hybrid: false, taskIndex: 0, results: results, keywordErrors: {} };
}

async function startDdV2(message, sender) {
  var keywords = Array.isArray(message.keywords) ? message.keywords.map(function(item) {
    return String(item || '').trim();
  }).filter(Boolean).slice(0, 30) : [];
  if (!keywords.length) return { success: false, error: '请至少输入一个品类关键词' };
  var topN = parseInt(message.topN, 10);
  if (!(topN > 0)) topN = 50;
  topN = Math.min(topN, 100);

  var stored = await chrome.storage.local.get('ddJob');
  var existing = ddJob || stored.ddJob;
  if (existing && (existing.engine !== DD_ENGINE_KIND || existing.extensionVersion !== chrome.runtime.getManifest().version)) {
    // 不继承旧架构或旧版本断点，避免不同结果结构互相覆盖。
    if (existing.ddApiTabId) {
      try { await chrome.tabs.remove(existing.ddApiTabId); } catch (error) {}
    }
    existing = null;
    ddJob = null;
    await chrome.storage.local.remove('ddJob');
  }
  if (existing) {
    if (existing.control !== 'pause') sendDdEngine({ type: 'dd-engine-run', job: existing }).catch(function() {});
    return {
      success: false,
      existing: true,
      error: '已有点点数据任务正在运行，已自动恢复后台直连任务。',
      control: existing.control || 'running',
      status: existing.status || 'running',
      detail: existing.detail || '正在恢复任务…'
    };
  }

  var job = {
    id: 'dd2-' + Date.now().toString(36),
    engine: DD_ENGINE_KIND,
    extensionVersion: chrome.runtime.getManifest().version,
    keywords: keywords,
    topN: topN,
    toolTabId: sender.tab && sender.tab.id || null,
    toolUrl: message.toolUrl || sender.tab && sender.tab.url || null,
    control: 'running',
    status: 'starting',
    detail: '正在启动扩展后台直连采集引擎…',
    startedAt: Date.now(),
    checkpoint: newDdV2Checkpoint(keywords),
    progress: { keywordsTotal: keywords.length, keywordIndex: 0, keyword: keywords[0], appIndex: 0, appCount: 0, appName: '', phase: 'search', validCount: 0, totalValid: 0, overallPercent: 0 }
  };
  ddJob = job;
  await chrome.storage.local.set({ ddJob: job });
  try {
    job.detail = '正在建立独立的点点签名环境…';
    await chrome.storage.local.set({ ddJob: job });
    await ensureDdApiTab(job);
    await sendDdEngine({ type: 'dd-engine-run', job: job });
    return { success: true, engine: DD_ENGINE_KIND };
  } catch (error) {
    if (job && job.ddApiTabId) {
      try { await chrome.tabs.remove(job.ddApiTabId); } catch (closeError) {}
    }
    ddJob = null;
    await chrome.storage.local.remove('ddJob');
    try { await chrome.offscreen.closeDocument(); } catch (closeError) {}
    return { success: false, error: '后台采集引擎启动失败：' + String(error && error.message || error) };
  }
}

async function getDdV2State() {
  var stored = await chrome.storage.local.get('ddJob');
  var job = ddJob || stored.ddJob;
  if (job && (job.engine !== DD_ENGINE_KIND || job.extensionVersion !== chrome.runtime.getManifest().version)) {
    job = null;
    ddJob = null;
    await chrome.storage.local.remove('ddJob');
  }
  if (job && job.control !== 'pause' && job.control !== 'stop') {
    sendDdEngine({ type: 'dd-engine-run', job: job }).catch(function() {});
  }
  return Object.assign({
    success: true,
    active: !!job,
    control: job && job.control || 'idle',
    status: job && job.status || 'idle',
    detail: job && job.detail || ''
  }, job && job.progress || {});
}

async function controlDdV2(action) {
  if (!/^(pause|resume|stop)$/.test(action || '')) return { success: false, error: '无效的控制指令' };
  var stored = await chrome.storage.local.get('ddJob');
  var job = ddJob || stored.ddJob;
  if (!job || job.engine !== DD_ENGINE_KIND) {
    if (action === 'stop') return { success: true, active: false, control: 'idle', status: 'idle', detail: '任务已经结束，无需再次停止。' };
    return { success: false, error: '当前没有正在运行的点点数据任务' };
  }
  job.control = action === 'resume' ? 'running' : action;
  job.status = action === 'pause' ? 'paused' : action === 'resume' ? 'resuming' : 'stopping';
  job.detail = action === 'pause' ? '任务已暂停，断点和现有数据均已保存。' :
    action === 'resume' ? '正在从已保存断点继续后台采集…' : '正在终止当前请求并整理已完成数据…';
  ddJob = job;
  await chrome.storage.local.set({ ddJob: job });
  await forwardDdMessage(Object.assign({ type: 'dd-progress', status: job.status, detail: job.detail }, job.progress || {}), job);
  try {
    await sendDdEngine({ type: 'dd-engine-control', action: action, jobId: job.id });
    if (action === 'resume') await sendDdEngine({ type: 'dd-engine-run', job: job });
  } catch (error) {
    if (action === 'stop') {
      await finishDdV2(job, { result: ddCheckpointResults(job), partial: true, error: '任务已停止，后台执行器已释放；已保留完成数据。' });
      return { success: true, active: false, control: 'idle', status: 'idle', detail: '任务已停止并保留现有数据。' };
    }
    return { success: false, error: '后台执行器暂时无法响应：' + String(error && error.message || error) };
  }
  return { success: true, active: true, control: job.control, status: job.status, detail: job.detail };
}

async function receiveDdV2Progress(message) {
  var stored = await chrome.storage.local.get('ddJob');
  var job = ddJob || stored.ddJob;
  if (!job || job.engine !== DD_ENGINE_KIND || message.jobId !== job.id) return { success: false };
  job.status = message.status || job.status;
  job.detail = message.detail || job.detail;
  job.lastProgressAt = Date.now();
  job.progress = {
    keywordsTotal: Number(message.keywordsTotal || 0), keywordIndex: Number(message.keywordIndex || 0),
    keyword: message.keyword || '', appIndex: Number(message.appIndex || 0), appCount: Number(message.appCount || 0),
    appName: message.appName || '', phase: message.phase || '', validCount: Number(message.validCount || 0),
    totalValid: Number(message.totalValid || 0), overallPercent: Number(message.overallPercent || 0)
  };
  if (job.status === 'paused') job.control = 'pause';
  else if (!/^(stopping|paused)$/.test(job.status)) job.control = 'running';
  ddJob = job;
  await chrome.storage.local.set({ ddJob: job });
  await forwardDdMessage(Object.assign({ type: 'dd-progress', status: job.status, detail: job.detail }, job.progress), job);
  return { success: true };
}

async function receiveDdV2Checkpoint(message) {
  var stored = await chrome.storage.local.get('ddJob');
  var job = ddJob || stored.ddJob;
  if (!job || job.engine !== DD_ENGINE_KIND || message.jobId !== job.id) return { success: false };
  job.checkpoint = message.checkpoint || job.checkpoint;
  ddJob = job;
  await chrome.storage.local.set({ ddJob: job });
  return { success: true };
}

async function finishDdV2(job, payload) {
  await forwardDdMessage({
    type: 'dd-result',
    result: Array.isArray(payload.result) ? payload.result : [],
    partial: !!payload.partial,
    error: payload.error || ''
  }, job);
  ddJob = null;
  await chrome.storage.local.remove('ddJob');
  if (job && job.ddApiTabId) {
    try { await chrome.tabs.remove(job.ddApiTabId); } catch (error) {}
  }
  if (payload.loginRequired) {
    var tabs = await chrome.tabs.query({ url: '*://*.diandian.com/*' });
    var tab = chooseDdTab(tabs);
    if (tab && tab.id) {
      await chrome.tabs.update(tab.id, { url: 'https://app.diandian.com/login', active: true });
      if (tab.windowId) await chrome.windows.update(tab.windowId, { focused: true });
    } else {
      await chrome.tabs.create({ url: 'https://app.diandian.com/login', active: true });
    }
  } else {
    await returnToDdTool(job);
    // 关闭活动的临时标签时 Edge 偶尔会异步选回先前页面；延迟再恢复一次，
    // 保证任务结束后仍停留在采集工具。
    await new Promise(function(resolve) { setTimeout(resolve, 300); });
    await returnToDdTool(job);
  }
  try { await chrome.offscreen.closeDocument(); } catch (error) {}
}

async function handleDdV2Message(message, sender) {
  if (message.type === 'start-dd-capture') return startDdV2(message, sender);
  if (message.type === 'get-dd-state') return getDdV2State();
  if (message.type === 'dd-control') return controlDdV2(message.action);
  if (message.type === 'dd-engine-progress') return receiveDdV2Progress(message);
  if (message.type === 'dd-engine-checkpoint') return receiveDdV2Checkpoint(message);
  if (message.type === 'dd-engine-api-request') return proxyDdV2Api(message);
  if (message.type === 'dd-engine-result') {
    var stored = await chrome.storage.local.get('ddJob');
    var job = ddJob || stored.ddJob;
    if (!job || job.engine !== DD_ENGINE_KIND || message.jobId !== job.id) return { success: false };
    await finishDdV2(job, message);
    return { success: true };
  }
  return { success: false, error: '未知点点后台消息' };
}

function ddCheckpointResults(job) {
  var checkpoint = job && job.checkpoint;
  if (!checkpoint || !checkpoint.results) return [];
  var out = [];
  (job.keywords || []).forEach(function(keyword) {
    var channels = checkpoint.results[keyword] || {};
    var apps = ['OPPO', 'vivo', '小米', '荣耀'].reduce(function(list, store) {
      return list.concat(channels[store] || []);
    }, []);
    var error = (checkpoint.keywordErrors && checkpoint.keywordErrors[keyword]) || '';
    if (apps.length || error) out.push({ keyword: keyword, error: error, apps: apps });
  });
  return out;
}

function isCurrentDdMessage(job, message, sender) {
  if (!job || !message || !message.jobId || message.jobId !== job.id) return false;
  var senderTabId = sender && sender.tab && sender.tab.id ? sender.tab.id : null;
  if (job.ddTabId && senderTabId && job.ddTabId !== senderTabId) return false;
  return true;
}

async function forwardDdMessage(message, job) {
  // 优先使用调用方传入的任务对象；否则回读 storage。
  // service worker 休眠重启后内存变量会丢失，只依赖内存会导致进度/结果消息被静默丢弃。
  if (!job) {
    try {
      var stored = await chrome.storage.local.get('ddJob');
      job = ddJob || stored.ddJob;
    } catch (error) {
      job = ddJob;
    }
  }
  if (!job) return;
  var tab = null;
  if (job.toolTabId) {
    try { tab = await chrome.tabs.get(job.toolTabId); } catch (error) {}
  }
  if (tab && tab.id) {
    await chrome.tabs.sendMessage(tab.id, message).catch(function() {});
  }
}

async function returnToDdTool(job) {
  if (!job) return;
  var tab = null;
  if (job.toolTabId) {
    try { tab = await chrome.tabs.get(job.toolTabId); } catch (error) {}
  }
  if (tab && tab.id) {
    await chrome.tabs.update(tab.id, { active: true });
    if (tab.windowId) await chrome.windows.update(tab.windowId, { focused: true });
  } else if (job.toolUrl) {
    await chrome.tabs.create({ url: job.toolUrl, active: true });
  }
}

async function openDdPage(url) {
  var tabs = await chrome.tabs.query({ url: '*://*.diandian.com/*' });
  var tab = chooseDdTab(tabs);
  if (tab && tab.id) {
    // 复用任意已登录的点点页面；主动推送若发现旧页面没有内容脚本，
    // 会在 8 秒后仅刷新一次该页面完成注入。
    return tab.id;
  }
  var created = await chrome.tabs.create({ url: url, active: false });
  return created.id || null;
}

function chooseDdTab(tabs) {
  return (tabs || []).filter(function(item) {
    return item.url && item.url.indexOf('app.diandian.com') > -1;
  }).sort(function(a, b) {
    function score(tab) {
      var url = String(tab.url || '');
      var value = /\/login|\/signin|passport/i.test(url) ? 0 : 1000000;
      if (!tab.discarded) value += 100000;
      if (tab.active) value += 10000;
      return value;
    }
    return score(b) - score(a) || Number(b.lastAccessed || 0) - Number(a.lastAccessed || 0);
  })[0] || null;
}

// ===== 点点任务主动推送 =====
// 页面打开后由 background 分多次直接把任务下发到点点数据页的 content script，
// 不再单纯依赖 content script 轮询索取（覆盖轮询丢失、时序错位等极端情况）。
// 若推送时发现接收方不存在（content script 未注入，常见于扩展重载后旧标签页），
// 强制刷新标签页一次再重试，保证注入。
var ddPushState = null;
var ddRecoveryJobId = null;
var ddLastInjectionError = '';
function scheduleDdJobPush(jobId, tabId) {
  ddPushState = { jobId: jobId, tabId: tabId, injectionDone: false, reloadDone: false };
  [300, 1500, 4000, 8000].forEach(function(delay) {
    setTimeout(function() { ddPushJobOnce(delay); }, delay);
  });
}
async function recoverDdJob(job) {
  if (!job || !job.id || ddPushState || ddRecoveryJobId === job.id) return;
  var lastActivity = Number(job.lastProgressAt || job.contentReadyAt || job.startedAt || 0);
  var needsRecovery = /^(starting|loading|resuming)$/i.test(job.status || '') ||
    !lastActivity || Date.now() - lastActivity > 12000;
  if (!needsRecovery) return;
  ddRecoveryJobId = job.id;
  try {
  var tabId = job.ddTabId || null;
  if (tabId) {
    try {
      var boundTab = await chrome.tabs.get(tabId);
      if (!boundTab || !boundTab.url || boundTab.url.indexOf('app.diandian.com') < 0) tabId = null;
    } catch (error) { tabId = null; }
  }
  if (!tabId) tabId = await openDdPage('https://app.diandian.com/');
  if (!tabId) return;
  var currentVersion = chrome.runtime.getManifest().version;
  var versionChanged = job.extensionVersion !== currentVersion;
  job.ddTabId = tabId;
  job.extensionVersion = currentVersion;
  job.status = job.control === 'pause' ? 'paused' : 'resuming';
  job.detail = job.control === 'pause' ? '已恢复暂停任务，断点仍保留。' : '扩展已恢复，正在从保存的断点继续任务…';
  ddJob = job;
  await chrome.storage.local.set({ ddJob: job });
  await forwardDdMessage(Object.assign({ type: 'dd-progress', status: job.status, detail: job.detail }, job.progress || {}), job);
  if (versionChanged) {
    // 扩展升级后网页中的旧 MAIN/ISOLATED 上下文可能仍在；刷新唯一执行页后从已保存断点恢复。
    try { await chrome.tabs.reload(tabId); } catch (error) {}
    await new Promise(function(resolve) { setTimeout(resolve, 1200); });
  }
  scheduleDdJobPush(job.id, tabId);
  } finally {
    ddRecoveryJobId = null;
  }
}
async function ensureDdScripts(tabId) {
  if (!tabId || !chrome.scripting || typeof chrome.scripting.executeScript !== 'function') return false;
  try {
    try { await chrome.tabs.update(tabId, { autoDiscardable: false }); } catch (error) {}
    // MAIN runner 先注入并监听，ISOLATED 桥接脚本随后索取任务；两边均有重复注入保护。
    try {
      await chrome.scripting.executeScript({ target: { tabId: tabId }, files: ['diandian-runner.js'], world: 'MAIN' });
    } catch (error) {
      throw new Error('MAIN: ' + String(error && error.message || error || 'Blocked'));
    }
    try {
      await chrome.scripting.executeScript({ target: { tabId: tabId }, files: ['content-diandian.js'], world: 'ISOLATED' });
    } catch (error) {
      throw new Error('ISOLATED: ' + String(error && error.message || error || 'Blocked'));
    }
    ddLastInjectionError = '';
    return true;
  } catch (error) {
    ddLastInjectionError = String(error && error.message || error || '未知注入错误');
    return false;
  }
}
async function ensureDdScriptsWithTabActivation(tabId) {
  var restoreTabId = null;
  try {
    var pointTab = await chrome.tabs.get(tabId);
    var activeTabs = await chrome.tabs.query({ active: true, windowId: pointTab.windowId });
    if (activeTabs && activeTabs[0] && activeTabs[0].id !== tabId) restoreTabId = activeTabs[0].id;
    await chrome.tabs.update(tabId, { active: true, autoDiscardable: false });
    // Edge 的“睡眠标签页”只有成为活动标签后才会真正恢复渲染进程；留出一次页面唤醒周期。
    await new Promise(function(resolve) { setTimeout(resolve, 900); });
    return await ensureDdScripts(tabId);
  } catch (error) {
    ddLastInjectionError = '激活点点执行页失败: ' + String(error && error.message || error || '未知错误');
    return false;
  } finally {
    if (restoreTabId) {
      try { await chrome.tabs.update(restoreTabId, { active: true }); } catch (error) {}
    }
  }
}
async function sendDdJobToTab(tabId, job) {
  return new Promise(function(resolve) {
    try {
      chrome.tabs.sendMessage(tabId, { type: 'dd-job-push', job: job }, function() {
        resolve(!chrome.runtime.lastError);
      });
    } catch (error) { resolve(false); }
  });
}
async function ddPushJobOnce(delay) {
  var state = ddPushState;
  if (!state) return;
  var stored = {};
  try { stored = await chrome.storage.local.get('ddJob'); } catch (error) {}
  var job = ddJob || stored.ddJob;
  if (!job || job.id !== state.jobId) return;
  var delivered = await sendDdJobToTab(state.tabId, job);
  if (delivered) {
    ddPushState = null; // 已送达（接收方存在），后续重试不再需要
    return;
  }
  // 实际 Edge 可能在扩展刚启用、旧标签页已打开或自动注入时序异常时缺少内容脚本。
  // 首次发送失败即主动注入，无需用户刷新点点页面，也不必等待 8 秒后重载。
  if (!state.injectionDone) {
    state.injectionDone = true;
    ddPushState = state;
    var injected = await ensureDdScripts(state.tabId);
    if (!injected && /Blocked/i.test(ddLastInjectionError)) {
      // Edge 睡眠标签会直接返回 Blocked。取消自动休眠并后台刷新后再注入，无需切到点点页。
      job.status = 'loading';
      job.detail = '实际 Edge 阻止向休眠标签页注入，正在后台唤醒点点执行页并自动重试…';
      ddJob = job;
      await chrome.storage.local.set({ ddJob: job });
      await forwardDdMessage(Object.assign({ type: 'dd-progress', status: job.status, detail: job.detail }, job.progress || {}), job);
      try { await chrome.tabs.update(state.tabId, { autoDiscardable: false }); } catch (error) {}
      try { await chrome.tabs.reload(state.tabId); } catch (error) {}
      await new Promise(function(resolve) { setTimeout(resolve, 1800); });
      injected = await ensureDdScripts(state.tabId);
      if (!injected && /Blocked/i.test(ddLastInjectionError)) {
        // 某些实际 Edge 配置即使后台刷新也不会唤醒休眠标签。仅此时短暂激活点点页，
        // 注入完成后立即恢复原采集工具标签，不要求用户手动切页或搜索。
        job.detail = '后台唤醒仍被 Edge 阻止，正在短暂激活点点执行页完成连接，随后自动返回采集页…';
        ddJob = job;
        await chrome.storage.local.set({ ddJob: job });
        await forwardDdMessage(Object.assign({ type: 'dd-progress', status: job.status, detail: job.detail }, job.progress || {}), job);
        injected = await ensureDdScriptsWithTabActivation(state.tabId);
      }
    }
    if (injected) {
      await new Promise(function(resolve) { setTimeout(resolve, 250); });
      var current = ddPushState;
      if (!current || current.jobId !== state.jobId) return;
      var injectedDelivered = await sendDdJobToTab(state.tabId, job);
      if (injectedDelivered) {
        ddPushState = null;
        return;
      }
      job.injectionError = '脚本已注入，但点点桥接脚本没有响应任务消息';
    } else {
      job.injectionError = ddLastInjectionError || '实际 Edge 拒绝主动注入点点脚本';
    }
    job.status = 'waiting';
    job.detail = '点点脚本注入诊断：' + job.injectionError + '；正在尝试刷新执行页后恢复…';
    ddJob = job;
    await chrome.storage.local.set({ ddJob: job });
    await forwardDdMessage(Object.assign({ type: 'dd-progress', status: job.status, detail: job.detail }, job.progress || {}), job);
  }
  // 接收方不存在：内容脚本未注入。中后期仍失败则强制刷新标签页并追加一次推送。
  if (delay >= 8000 && state && !state.reloadDone) {
    ddPushState = { jobId: state.jobId, tabId: state.tabId, reloadDone: true };
    try {
      await chrome.tabs.reload(state.tabId);
    } catch (error) {}
    setTimeout(function() {
      var retry = ddPushState;
      if (!retry) return;
      chrome.storage.local.get('ddJob').then(function(result) {
        var currentJob = ddJob || result.ddJob;
        if (!currentJob || currentJob.id !== retry.jobId) return;
        chrome.tabs.sendMessage(retry.tabId, { type: 'dd-job-push', job: currentJob }, function() {
          void chrome.runtime.lastError;
          ddPushState = null;
        });
      });
    }, 3500);
  }
}

async function saveDdControl(action, senderTabId) {
  var stored = await chrome.storage.local.get('ddJob');
  var job = ddJob || stored.ddJob;
  if (!job && action === 'stop') return { success: true, active: false, control: 'idle', status: 'idle', detail: '任务已经结束，无需再次停止。', tabId: null };
  if (!job) return { success: false, error: '当前没有正在运行的点点数据任务' };
  if (!/^(pause|resume|stop)$/.test(action || '')) return { success: false, error: '无效的控制指令' };
  job.control = action === 'resume' ? 'running' : action;
  if (senderTabId) job.ddTabId = senderTabId;
  job.status = action === 'pause' ? 'paused' : action === 'resume' ? 'resuming' : 'stopping';
  job.detail = action === 'pause' ? '任务已暂停，断点和已采集数据均已保存。' :
    action === 'resume' ? '任务正在从当前断点继续。' : '正在安全停止并整理已采集数据…';
  ddJob = job;
  await chrome.storage.local.set({ ddJob: job });
  await forwardDdMessage(Object.assign({ type: 'dd-progress', status: job.status, detail: job.detail }, job.progress || {}), job);
  return { success: true, active: true, control: job.control, status: job.status, detail: job.detail, tabId: job.ddTabId || null };
}

async function finishDdJob(job, payload) {
  ddPushState = null; // 任务已结束，停止后续主动推送
  await forwardDdMessage({
    type: 'dd-result',
    result: Array.isArray(payload.result) ? payload.result : [],
    partial: !!payload.partial,
    error: payload.error || ''
  }, job);
  if (payload.keepDdTabActive && job && job.ddTabId) await focusBrowserTab(job.ddTabId);
  else await returnToDdTool(job);
  ddJob = null;
  chrome.storage.local.remove('ddJob');
}

async function returnToBeianTool(job) {
  if (!job) return;
  var tab = null;
  if (job.toolTabId) {
    try { tab = await chrome.tabs.get(job.toolTabId); } catch (error) {}
  }
  if (tab && tab.id) {
    await chrome.tabs.update(tab.id, { active: true });
    if (tab.windowId) await chrome.windows.update(tab.windowId, { focused: true });
  } else if (job.toolUrl) {
    await chrome.tabs.create({ url: job.toolUrl, active: true });
  }
}

async function returnToToolPage() {
  try {
    var stored = await chrome.storage.local.get('onboarding');
    var state = stored.onboarding || onboarding;
    if (!state || (!state.toolTabId && !state.toolUrl)) return;
    var tab = null;
    if (state.toolTabId) {
      try { tab = await chrome.tabs.get(state.toolTabId); } catch (e) {}
    }
    if (tab && tab.id) {
      await chrome.tabs.update(tab.id, { active: true });
      if (tab.windowId) await chrome.windows.update(tab.windowId, { focused: true });
    } else if (state.toolUrl) {
      tab = await chrome.tabs.create({ url: state.toolUrl, active: true });
    }
    // 解除登录保护，工具创建的七麦页随后按需回收。
    onboarding = { toolTabId: null, toolUrl: null };
    await chrome.storage.local.remove('onboarding');
  } catch (e) {}
}

// 从七麦标签页获取凭证
async function captureFromQimaiTab() {
  await credentialsReady;
  if (qimaiRestriction && qimaiRestriction.until > Date.now()) {
    if (credentials.cookie && credentials.token) {
      broadcastToToolPages();
      return { success: true, credentials: credentials, restriction: qimaiRestriction };
    }
    return { success: false, error: qimaiRestriction.message, code: 10605, retryAt: qimaiRestriction.until };
  }
  await syncQimaiCookies();
  if(credentials.cookie){
    broadcastToToolPages();
    return {success:true,credentials:credentials};
  }
  var tabs = await chrome.tabs.query({ url: "*://*.qimai.cn/*" });
  tabs = tabs.filter(function(tab) { return new URL(tab.url || 'https://www.qimai.cn/').hostname !== 'api.qimai.cn'; });
  tabs.sort(function(a, b) { return Number(b.active) - Number(a.active) || (b.lastAccessed || 0) - (a.lastAccessed || 0); });
  if (tabs.length === 0) {
    return { success: false, error: '未找到七麦标签页，请先打开 qimai.cn 并登录' };
  }
  for (var i = 0; i < tabs.length; i++) {
    if (tabs[i].id) {
      try {
        var response;
        try {
          response = await chrome.tabs.sendMessage(tabs[i].id, { type: 'extract-token' });
        } catch (error) {
          // 扩展重新加载后，已打开的七麦页需要补注入。
          await chrome.scripting.executeScript({ target: { tabId: tabs[i].id }, files: ['content-qimai.js'] });
          response = await chrome.tabs.sendMessage(tabs[i].id, { type: 'extract-token' });
        }
        if (response && response.token) {
          var saved = await saveQimaiCredentials(response.token, null, response.url);
          if (saved || (credentials.cookie && credentials.token)) return { success: true, credentials: credentials };
        }
      } catch (e) {}
    }
  }
  // webRequest 可能已捕获凭证，但页面 performance 缓冲区没有保留该请求。
  if (credentials.cookie && credentials.token) {
    broadcastToToolPages();
    return { success: true, credentials: credentials };
  }
  return { success: false, error: '尚未检测到七麦 API 请求，请确认七麦页已登录后执行一次应用搜索，再点击获取' };
}

// 广播凭证更新给所有工具页面（支持任意部署网址 + file:// 本地打开）
async function broadcastToToolPages() {
  try {
    var tabs = await chrome.tabs.query({});
    for (var i = 0; i < tabs.length; i++) {
      if (tabs[i].id) {
        chrome.tabs.sendMessage(tabs[i].id, {
          type: 'credentials-update',
          credentials: credentials,
          restriction: qimaiRestriction,
          verifiedAt: qimaiVerifiedCookie===credentials.cookie?qimaiVerifiedAt:0
        }).catch(function() {});
      }
    }
  } catch (e) {}
}

// 启动时恢复凭证
chrome.storage.local.get('beianJob', function(result) {
  if (result.beianJob) beianJob = result.beianJob;
});
chrome.storage.local.get('ddJob', function(result) {
  if (result.ddJob) ddJob = result.ddJob;
});
