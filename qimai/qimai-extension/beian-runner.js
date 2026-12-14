(function () {
  'use strict';

  if (window.__appBeianRunnerInstalled) return;
  window.__appBeianRunnerInstalled = true;

  var sleep = function (ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); };
  var capturedList = null;
  var capturedDetail = null;
  var capturedBlockReason = '';
  var verificationNotified = false;
  var activeVerificationSubject = '';
  var activeCheckpoint = null;
  var originalPageTitle = document.title;
  var controlState = 'running';
  var adaptivePaceMs = 850;
  var throttleEvents = 0;
  var consecutiveSuccesses = 0;
  var activeFetchController = null;

  function stoppedError() {
    var error = new Error('任务已由用户停止');
    error.code = 'BEIAN_STOPPED';
    return error;
  }
  async function controlPoint() {
    if (controlState === 'stop') throw stoppedError();
    var pauseAnnounced = false;
    while (controlState === 'pause') {
      if (!pauseAnnounced) {
        progress('paused', '任务已暂停，断点和已采集数据均已保存。点击“继续”后从当前位置恢复。');
        pauseAnnounced = true;
      }
      await sleep(500);
      if (controlState === 'stop') throw stoppedError();
    }
  }
  async function controlledDelay(min, max, status, label) {
    var duration = min + Math.floor(Math.random() * (Math.max(min, max) - min + 1));
    var remaining = duration;
    while (remaining > 0) {
      await controlPoint();
      progress(status || 'waiting', (label || '等待下一步') + '，剩余 ' + Math.max(1, Math.ceil(remaining / 1000)) + ' 秒');
      var step = Math.min(1000, remaining);
      await sleep(step);
      remaining -= step;
    }
    await controlPoint();
  }
  function requestDelay(label) {
    var spread = Math.max(120, Math.round(adaptivePaceMs * 0.28));
    return controlledDelay(adaptivePaceMs, adaptivePaceMs + spread, 'pacing',
      label + '；当前自适应间隔约 ' + (adaptivePaceMs / 1000).toFixed(2) + ' 秒');
  }
  function markRequestSuccess() {
    adaptivePaceMs = Math.max(650, adaptivePaceMs - 50);
    consecutiveSuccesses++;
    if (throttleEvents && consecutiveSuccesses >= 5) {
      throttleEvents--;
      consecutiveSuccesses = 0;
    }
  }
  function markThrottleSignal() {
    throttleEvents++;
    consecutiveSuccesses = 0;
    adaptivePaceMs = Math.min(5000, Math.max(1800, adaptivePaceMs * 2));
  }
  function subjectDelaySeconds(mode, completedSubjects) {
    if (mode !== 'smart') return Number(mode) || 30;
    if (completedSubjects <= 5) return 10;
    if (completedSubjects <= 10) return 15;
    if (completedSubjects <= 15) return 20;
    if (completedSubjects <= 20) return 30;
    return 45;
  }
  function subjectDelay(label, completedSubjects, mode) {
    var seconds = subjectDelaySeconds(mode || 'smart', completedSubjects);
    var batchSeconds = completedSubjects % 20 === 0 ? 120 : completedSubjects % 10 === 0 ? 60 : 0;
    if (throttleEvents) seconds = Math.max(seconds, 30);
    var detail = label + '；主体切换等待 ' + seconds + ' 秒';
    if (batchSeconds) detail += '，并执行第 ' + completedSubjects + ' 个主体后的批次冷却 ' + batchSeconds + ' 秒';
    if (throttleEvents) detail += '（检测到过网络抖动，已提高保护等级）';
    return controlledDelay((seconds + batchSeconds) * 1000, (seconds + batchSeconds) * 1000, 'cooldown', detail);
  }

  function emit(type, payload) {
    window.postMessage(Object.assign({ source: 'beian-runner', type: type }, payload || {}), '*');
  }
  function progress(status, detail) {
    emit('progress', { status: status, detail: detail || '' });
    showPanel(status, detail || '');
  }
  function emitCheckpoint(checkpoint) {
    activeCheckpoint = checkpoint;
    emit('checkpoint', { checkpoint: checkpoint });
  }
  function beepForVerification() {
    try {
      var AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) return;
      var context = new AudioContextClass();
      var oscillator = context.createOscillator();
      var gain = context.createGain();
      oscillator.frequency.value = 880;
      gain.gain.value = 0.12;
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start();
      oscillator.stop(context.currentTime + 0.22);
      oscillator.onended = function () { context.close(); };
    } catch (error) {}
  }
  function pick(object, keys) {
    for (var i = 0; i < keys.length; i++) {
      if (object && object[keys[i]] != null && object[keys[i]] !== '') return object[keys[i]];
    }
    return '';
  }
  function rowsOf(json) {
    if (!json) return [];
    if (Array.isArray(json)) return json;
    if (json.params && Array.isArray(json.params.list)) return json.params.list;
    if (json.data && Array.isArray(json.data.list)) return json.data.list;
    if (Array.isArray(json.params)) return json.params;
    if (Array.isArray(json.data)) return json.data;
    if (Array.isArray(json.rows)) return json.rows;
    return [];
  }
  function detailObject(json) {
    if (json && json.data && !Array.isArray(json.data) && typeof json.data === 'object') return json.data;
    if (json && json.params && !Array.isArray(json.params) && typeof json.params === 'object') return json.params;
    return json || {};
  }
  function totalOf(json) {
    return Number(pick(json, ['total', 'totalCount', 'count']) ||
      pick(json && json.params, ['total', 'totalCount', 'count']) ||
      pick(json && json.data, ['total', 'totalCount', 'count']) || 0);
  }
  function hasListShape(json) {
    if (!json || typeof json !== 'object') return false;
    return !!(
      (json.params && Array.isArray(json.params.list)) ||
      (json.data && Array.isArray(json.data.list)) ||
      Array.isArray(json.rows) ||
      (Array.isArray(json.params) && ('total' in json || 'totalCount' in json)) ||
      (Array.isArray(json.data) && ('total' in json || 'totalCount' in json))
    );
  }
  function parseBody(body) {
    if (!body) return null;
    if (typeof body !== 'string') return null;
    try { return JSON.parse(body); } catch (error) { return null; }
  }
  function isMiit(url) { return /miit\.gov\.cn/i.test(url || ''); }
  function denialMessage(json) {
    var text = '';
    try { text = JSON.stringify(json).slice(0, 4000); } catch (error) {}
    var match = text.match(/访问.{0,8}(?:频繁|受限|拒绝)|操作频繁|请求过于频繁|请稍后再试|禁止访问|无权访问|风险请求/);
    return match ? match[0] : '';
  }
  function remember(url, method, headers, body, json) {
    var denied = denialMessage(json);
    if (denied) {
      capturedBlockReason = denied;
      return;
    }
    var rows = rowsOf(json);
    if ((rows.length || hasListShape(json)) && !capturedList) {
      capturedList = { url: url, method: method || 'GET', headers: headers || {}, body: body || null, json: json, rows: rows, total: totalOf(json) };
      return;
    }
    var object = detailObject(json);
    var detailKeys = ['serviceName', 'appName', 'unitName', 'mainUnitName', 'auditPassTime', 'auditTime', 'updateRecordTime'];
    if (!rows.length && detailKeys.some(function (key) { return object && object[key] != null; }) && !capturedDetail) {
      capturedDetail = { url: url, method: method || 'GET', headers: headers || {}, body: body || null };
    }
  }
  function installHooks() {
    pageDocuments().forEach(function(doc) {
      installHooksForWindow(doc.defaultView || window);
    });
  }
  function installHooksForWindow(targetWindow) {
    if (!targetWindow || targetWindow.__appBeianNetworkHooksInstalled) return;
    targetWindow.__appBeianNetworkHooksInstalled = true;
    var nativeFetch = targetWindow.fetch;
    if (typeof nativeFetch === 'function') targetWindow.fetch = async function (input, init) {
      var response = await nativeFetch.apply(this, arguments);
      try {
        var url = typeof input === 'string' ? input : input && input.url;
        if (isMiit(url)) {
          var json = await response.clone().json();
          remember(url, (init && init.method) || 'GET', init && init.headers, init && init.body, json);
        }
      } catch (error) {}
      return response;
    };
    var XHR = targetWindow.XMLHttpRequest;
    if (!XHR) return;
    var nativeOpen = XHR.prototype.open;
    var nativeSend = XHR.prototype.send;
    var nativeHeader = XHR.prototype.setRequestHeader;
    XHR.prototype.open = function (method, url) {
      this.__beianUrl = url; this.__beianMethod = method; this.__beianHeaders = {};
      return nativeOpen.apply(this, arguments);
    };
    XHR.prototype.setRequestHeader = function (key, value) {
      if (this.__beianHeaders) this.__beianHeaders[key] = value;
      return nativeHeader.apply(this, arguments);
    };
    XHR.prototype.send = function (body) {
      this.addEventListener('load', function () {
        try {
          if (isMiit(this.__beianUrl)) remember(this.__beianUrl, this.__beianMethod, this.__beianHeaders, body, JSON.parse(this.responseText));
        } catch (error) {}
      });
      return nativeSend.apply(this, arguments);
    };
  }
  function showPanel(status, detail) {
    var panel = document.getElementById('__appBeianStatus');
    if (!panel) {
      panel = document.createElement('div');
      panel.id = '__appBeianStatus';
      panel.style.cssText = 'position:fixed;top:18px;right:18px;z-index:2147483647;width:340px;max-width:calc(100vw - 36px);padding:15px 17px;border-radius:14px;background:rgba(17,24,39,.96);color:#fff;box-shadow:0 18px 50px rgba(0,0,0,.28);font:13px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif';
      var titleNode = document.createElement('strong');
      titleNode.style.cssText = 'display:block;font-size:14px;margin-bottom:5px';
      titleNode.setAttribute('data-role', 'title');
      var detailNode = document.createElement('span');
      detailNode.style.cssText = 'display:block;color:#cbd5e1';
      detailNode.setAttribute('data-role', 'detail');
      var actions = document.createElement('div');
      actions.style.cssText = 'display:flex;gap:8px;margin-top:12px';
      var pauseButton = document.createElement('button');
      pauseButton.type = 'button';
      pauseButton.setAttribute('data-role', 'pause');
      pauseButton.style.cssText = 'cursor:pointer;border:1px solid rgba(255,255,255,.24);border-radius:8px;padding:6px 12px;background:#fff;color:#111827;font-family:inherit;font-size:12px;font-weight:600';
      pauseButton.onclick = function () { requestControl(controlState === 'pause' ? 'resume' : 'pause'); };
      var stopButton = document.createElement('button');
      stopButton.type = 'button';
      stopButton.textContent = '停止';
      stopButton.style.cssText = 'cursor:pointer;border:1px solid rgba(255,255,255,.24);border-radius:8px;padding:6px 12px;background:transparent;color:#fff;font-family:inherit;font-size:12px;font-weight:600';
      stopButton.onclick = function () {
        if (window.confirm('确认停止当前备案采集？已完成和已保存到断点的数据会保留。')) requestControl('stop');
      };
      actions.appendChild(pauseButton);
      actions.appendChild(stopButton);
      panel.appendChild(titleNode);
      panel.appendChild(detailNode);
      panel.appendChild(actions);
      document.body.appendChild(panel);
    }
    var title = status === 'verification' ? '请在当前页面完成安全验证' :
      status === 'paused' ? 'APP 备案采集已暂停' :
      status === 'stopping' || status === 'stopped' ? 'APP 备案采集正在停止' :
      status === 'done' ? '备案采集完成' : 'APP 备案采集中';
    panel.querySelector('[data-role="title"]').textContent = title;
    panel.querySelector('[data-role="detail"]').textContent = String(detail || '');
    var pauseButton = panel.querySelector('[data-role="pause"]');
    pauseButton.textContent = controlState === 'pause' ? '继续' : '暂停';
    pauseButton.disabled = controlState === 'stop';
    panel.querySelector('div button:last-child').disabled = controlState === 'stop';
  }
  function applyControl(action) {
    if (action === 'pause' && controlState !== 'stop') {
      controlState = 'pause';
      progress('paused', '任务已暂停，断点和已采集数据均已保存。点击“继续”后从当前位置恢复。');
    } else if (action === 'resume' && controlState !== 'stop') {
      controlState = 'running';
      progress('resuming', '正在从当前断点继续采集…');
    } else if (action === 'stop') {
      controlState = 'stop';
      if (activeFetchController) activeFetchController.abort();
      progress('stopping', '正在安全停止并整理已采集数据…');
    }
  }
  function requestControl(action) {
    applyControl(action);
    emit('control-request', { action: action });
  }
  function setValue(input, value) {
    var ownerWindow = input.ownerDocument && input.ownerDocument.defaultView || window;
    var prototype = input.tagName === 'TEXTAREA' ? ownerWindow.HTMLTextAreaElement.prototype : ownerWindow.HTMLInputElement.prototype;
    var descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');
    descriptor.set.call(input, value);
    input.dispatchEvent(new ownerWindow.Event('input', { bubbles: true }));
    input.dispatchEvent(new ownerWindow.Event('change', { bubbles: true }));
  }
  function pageDocuments() {
    var found = [document];
    Array.from(document.querySelectorAll('iframe')).forEach(function(frame) {
      try {
        if (frame.contentDocument && frame.contentDocument.documentElement) found.push(frame.contentDocument);
      } catch (error) {}
    });
    return found;
  }
  function visible(node) {
    if (!node || !node.getBoundingClientRect) return false;
    var rect = node.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }
  function queryAll(selector) {
    var nodes = [];
    pageDocuments().forEach(function(doc) {
      nodes = nodes.concat(Array.from(doc.querySelectorAll(selector)));
    });
    return nodes;
  }
  function selectAppType() {
    var candidates = queryAll('label,.el-radio,[role="radio"],button,span');
    var option = candidates.find(function (node) { return /^\s*APP\s*$/i.test(node.textContent || '') && visible(node); });
    if (option) option.click();
  }
  function findInput() {
    var inputs = queryAll('input[type="text"],input:not([type]),textarea');
    return inputs.find(function (input) { return /主体|单位|名称|主办|备案|查询/.test(input.placeholder || '') && visible(input); }) ||
      inputs.find(function (input) { var rect = input.getBoundingClientRect(); return rect.width > 120 && rect.height > 20; });
  }
  function findSearchButton(input) {
    var doc = input && input.ownerDocument || document;
    return Array.from(doc.querySelectorAll('button,[role="button"],.el-button,a')).find(function (button) {
      return /查询|搜索/.test((button.textContent || '') + (button.title || '') + (button.getAttribute('aria-label') || '')) && visible(button);
    });
  }
  function findQueryEntry() {
    var candidates = queryAll('a,button,[role="button"],.menu-item,.nav-item,li,span');
    var patterns = [/^备案信息查询$/, /^公共查询$/, /^APP备案查询$/, /^备案查询$/, /备案信息查询/, /APP备案查询/];
    for (var i = 0; i < patterns.length; i++) {
      var node = candidates.find(function(item) {
        var text = String(item.textContent || '').replace(/\s+/g, '');
        return visible(item) && text.length <= 24 && patterns[i].test(text);
      });
      if (node) return node;
    }
    return null;
  }
  async function waitForSearchControls(timeout) {
    var start = Date.now();
    var lastNavigationAttempt = 0;
    while (Date.now() - start < timeout) {
      await controlPoint();
      installHooks();
      if (blockedVisible()) throw new Error('备案网站当前限制查询，任务已终止，请稍后再试');
      selectAppType();
      var input = findInput();
      var button = findSearchButton(input);
      if (input && button) return { input: input, button: button };
      if (Date.now() - lastNavigationAttempt > 5000) {
        var entry = findQueryEntry();
        if (entry) {
          progress('loading', '已找到备案查询入口，正在进入查询页面…');
          entry.click();
          lastNavigationAttempt = Date.now();
        }
      }
      progress('loading', '备案扩展已启动，正在等待查询页面和输入框加载…');
      await sleep(500);
    }
    throw new Error('等待备案查询页面超过 90 秒。扩展已启动，但未找到主体输入框或查询按钮');
  }
  function clickFirstDetail() {
    var node = queryAll('button,a,[role="button"],span').find(function (item) {
      return /^\s*详情\s*$/.test(item.textContent || '') && visible(item);
    });
    if (node) { node.click(); return true; }
    return false;
  }
  async function waitFor(test, timeout) {
    var start = Date.now();
    while (Date.now() - start < timeout) {
      await controlPoint();
      if (test()) return true;
      await sleep(300);
    }
    return false;
  }
  function pageText() {
    return pageDocuments().map(function(doc) {
      return doc.body && doc.body.innerText || '';
    }).join(' ').replace(/\s+/g, '');
  }
  function invalidSubjectVisible() {
    return /未查询到(?:相关)?(?:备案)?信息|未找到(?:相关)?结果|暂无(?:相关)?数据|查询结果为空|主体信息有误|请输入正确的?主体/.test(pageText());
  }
  function verificationVisible() {
    return /拖动.{0,8}滑块|安全验证|请完成.{0,6}验证|图形验证码|短信验证码/.test(pageText());
  }
  function blockedVisible() {
    return /访问.{0,8}(?:频繁|受限|拒绝)|操作频繁|请求过于频繁|请稍后再试|禁止访问|无权访问|风险请求/.test(pageText());
  }
  async function waitForListOutcome(timeout) {
    var start = Date.now();
    while (Date.now() - start < timeout) {
      await controlPoint();
      var verifying = verificationVisible();
      if (verifying && !verificationNotified) {
        verificationNotified = true;
        originalPageTitle = document.title;
        document.title = '⚠️ 需要人工验证 · APP备案';
        progress('verification', '检测到安全验证，已暂停请求并通知你。请人工完成，关闭验证后会自动继续。');
        beepForVerification();
        emit('verification-needed', {
          subject: activeVerificationSubject,
          checkpoint: activeCheckpoint
        });
      } else if (!verifying && verificationNotified) {
        verificationNotified = false;
        document.title = originalPageTitle;
        emit('verification-cleared');
        progress('waiting', '安全验证已关闭，正在等待查询结果并自动继续。');
      }
      if (capturedList) {
        if (verificationNotified) {
          verificationNotified = false;
          document.title = originalPageTitle;
          emit('verification-cleared');
        }
        return capturedList.rows.length ? 'list' : 'invalid';
      }
      if (capturedBlockReason || blockedVisible()) return 'blocked';
      if (Date.now() - start > 2500 && invalidSubjectVisible() && !verificationVisible()) return 'invalid';
      if (Date.now() - start > 5000 && pageText().length < 80) return 'blocked';
      await sleep(400);
    }
    return 'timeout';
  }
  function rowDate(row) {
    return pick(row, ['auditPassTime', 'auditTime', 'auditDate', 'checkTime', 'passTime', 'approvedTime', 'updateRecordTime', 'recordTime', 'timeDay', 'createTime', '审核通过日期']);
  }
  function rangeCutoff(range) {
    if (range === 'all') return null;
    var months = Number(range) || 1;
    var cutoff = new Date();
    cutoff.setMonth(cutoff.getMonth() - months);
    cutoff.setHours(0, 0, 0, 0);
    return cutoff;
  }
  function shouldFetchDetail(row, cutoff) {
    if (!cutoff) return true;
    var value = rowDate(row);
    if (!value) return true;
    var date = new Date(String(value).replace(/-/g, '/'));
    return isNaN(date.getTime()) || date >= cutoff;
  }
  function idKey(rows) {
    var keys = ['dataId', 'id', 'serviceId', 'recordId', 'appId', 'appSn', 'mainLicence', 'serviceLicence', 'sn', 'uuid'];
    return keys.find(function (key) { return rows.some(function (row) { return row[key] != null && row[key] !== ''; }); }) || null;
  }
  function isNetworkInterruption(error) {
    return /failed to fetch|networkerror|network request failed|load failed|err_(?:connection|network)/i.test(error && error.message || '');
  }
  async function fetchJsonWithBackoff(url, options, label) {
    for (var attempt = 0; attempt < 2; attempt++) {
      try {
        await controlPoint();
        activeFetchController = new AbortController();
        var fetchOptions = Object.assign({}, options, { signal: activeFetchController.signal });
        var response = await fetch(url, fetchOptions);
        activeFetchController = null;
        await controlPoint();
        if (response.status === 403 || response.status === 429) {
          throw new Error('备案网站拒绝了当前请求（HTTP ' + response.status + '），任务已停止，请稍后再试');
        }
        if (!response.ok) throw new Error(label + '失败：HTTP ' + response.status);
        var json = await response.json();
        var denied = denialMessage(json);
        if (denied) throw new Error('备案网站拒绝继续查询（' + denied + '），任务已停止');
        markRequestSuccess();
        return json;
      } catch (error) {
        activeFetchController = null;
        if (controlState === 'stop') throw stoppedError();
        if (!isNetworkInterruption(error) || attempt > 0) {
          if (isNetworkInterruption(error)) {
            throw new Error(label + '失败：备案站连续中断网络连接，可能触发临时限流。任务已停止并保留已有数据，请至少等待 15 分钟后再试');
          }
          throw error;
        }
        markThrottleSignal();
        await controlledDelay(20000, 30000, 'cooldown', label + '时网络被中断，可能触发临时限流；之后仅重试一次');
      }
    }
  }
  async function repeatList(request, page, subject) {
    var url = request.url;
    var bodyObject = parseBody(request.body);
    var options = { method: request.method || 'GET', credentials: 'include', headers: request.headers || {} };
    if (bodyObject) {
      var pageKey = Object.keys(bodyObject).find(function (key) { return /page(num|no|index)?|currentpage|^p$/i.test(key); }) || 'pageNum';
      var sizeKey = Object.keys(bodyObject).find(function (key) { return /pagesize|^size$|^limit$/i.test(key); }) || 'pageSize';
      var nameKey = Object.keys(bodyObject).find(function (key) { return /unitname|name|keyword|^q$/i.test(key); }) || 'unitName';
      bodyObject[pageKey] = String(page);
      bodyObject[sizeKey] = bodyObject[sizeKey] || '40';
      bodyObject[nameKey] = subject;
      options.body = JSON.stringify(bodyObject);
    } else if (!/post/i.test(options.method)) {
      var parsed = new URL(url, location.origin);
      parsed.searchParams.set('pageNum', String(page));
      parsed.searchParams.set('pageSize', '40');
      url = parsed.toString();
    }
    return fetchJsonWithBackoff(url, options, '备案列表请求');
  }
  async function fetchDetail(request, row, key) {
    var url = request.url;
    var bodyObject = parseBody(request.body);
    var options = { method: request.method || 'GET', credentials: 'include', headers: request.headers || {} };
    if (bodyObject) {
      Object.keys(bodyObject).forEach(function (name) { if (row[name] != null) bodyObject[name] = row[name]; });
      if (key) {
        var target = Object.keys(bodyObject).find(function (name) { return /dataId|^id$|serviceId|recordId|appId|sn|licence/i.test(name); });
        if (target) bodyObject[target] = row[key];
      }
      options.body = JSON.stringify(bodyObject);
    } else if (key) {
      url = url.replace(/(dataId|id|serviceId|recordId|appId)=([^&]+)/i, function (_, name) { return name + '=' + encodeURIComponent(row[key]); });
    }
    return fetchJsonWithBackoff(url, options, '备案详情请求');
  }
  function appFrom(row, detail, subject) {
    var object = detailObject(detail);
    return {
      name: pick(object, ['serviceName', 'appServiceName', 'appName', 'name', '服务名称']) || pick(row, ['serviceName', 'appName', 'name']) || '(未命名)',
      time: pick(object, ['auditPassTime', 'auditTime', 'auditDate', 'checkTime', 'passTime', 'approvedTime', 'updateRecordTime', 'recordTime', 'timeDay', '审核通过日期']) || pick(row, ['auditPassTime', 'updateRecordTime', 'recordTime', 'timeDay']),
      operator: pick(object, ['unitName', 'mainUnitName', 'hostUnitName', 'sponsorName', '主办单位名称']) || pick(row, ['unitName', 'mainUnitName']) || subject
    };
  }
  async function run(job) {
    controlState = job.control === 'pause' ? 'pause' : 'running';
    installHooks();
    progress('loading', '备案采集脚本已启动，正在定位备案查询入口…');
    var saved = job.checkpoint || {};
    var output = Array.isArray(saved.output) ? saved.output.slice() : [];
    var startIndex = Math.max(0, Number(saved.subjectIndex) || 0);
    for (var index = startIndex; index < job.subjects.length; index++) {
      var subject = job.subjects[index];
      capturedList = null; capturedDetail = null; capturedBlockReason = '';
      verificationNotified = false;
      activeVerificationSubject = subject;
      var resumePartial = saved.subjectIndex === index && saved.partialSubject &&
        saved.partialSubject.subject === subject ? saved.partialSubject : null;
      var partialApps = resumePartial && Array.isArray(resumePartial.apps) ? resumePartial.apps.slice() : [];
      emitCheckpoint({
        output: output,
        subjectIndex: index,
        partialSubject: { subject: subject, crawledAt: new Date().toISOString(), source: location.href, apps: partialApps }
      });
      progress('searching', '正在查询 ' + (index + 1) + '/' + job.subjects.length + '：' + subject);
      var controls = await waitForSearchControls(90000);
      var input = controls.input;
      var button = controls.button;
      capturedList = null;
      setValue(input, subject);
      await controlledDelay(300, 600, 'searching', '已填写主体“' + subject + '”，准备提交查询');
      button.click();
      progress('waiting', '主体 ' + (index + 1) + '/' + job.subjects.length + '“' + subject + '”：查询已提交，正在等待列表响应。');
      var outcome = await waitForListOutcome(600000);
      if (outcome === 'invalid') {
        progress('excluding', '主体“' + subject + '”没有有效结果，已排除；准备处理下一个主体。');
        saved = { output: output, subjectIndex: index + 1, partialSubject: null };
        emitCheckpoint(saved);
        if (index < job.subjects.length - 1) await subjectDelay('已排除主体“' + subject + '”', index + 1, job.subjectDelay);
        continue;
      }
      if (outcome === 'blocked') throw new Error('备案页面返回空白内容，可能触发访问限制，整批任务已终止');
      if (outcome === 'timeout') throw new Error('等待人工验证或查询结果超过 10 分钟，任务已安全终止并保留已有数据');
      var allRows = capturedList.rows.slice();
      var total = capturedList.total || allRows.length;
      var firstPageSize = Math.max(1, capturedList.rows.length);
      progress('traversing', '主体“' + subject + '”：已读取第 1 页，当前 ' + allRows.length + (total ? '/' + total : '') + ' 条，正在判断是否继续遍历。');
      if (total > allRows.length) {
        var lastPage = Math.min(50, Math.ceil(total / firstPageSize));
        for (var page = 2; page <= lastPage; page++) {
          await requestDelay('准备遍历第 ' + page + '/' + lastPage + ' 页');
          var knownPageRows = rowsOf(await repeatList(capturedList, page, subject));
          if (!knownPageRows.length) break;
          allRows = allRows.concat(knownPageRows);
          progress('traversing', '主体“' + subject + '”：已遍历第 ' + page + '/' + lastPage + ' 页，累计 ' + allRows.length + '/' + total + ' 条。');
        }
      } else if (!capturedList.total) {
        for (var unknownPage = 2; unknownPage <= 50; unknownPage++) {
          await requestDelay('准备探测并遍历第 ' + unknownPage + ' 页');
          var pageJson = await repeatList(capturedList, unknownPage, subject);
          var nextRows = rowsOf(pageJson);
          if (!nextRows.length) break;
          allRows = allRows.concat(nextRows);
          progress('traversing', '主体“' + subject + '”：已遍历第 ' + unknownPage + ' 页，累计 ' + allRows.length + ' 条。');
          if (nextRows.length < firstPageSize) break;
        }
      }
      var cutoff = rangeCutoff(job.range || '1');
      progress('filtering', '主体“' + subject + '”：遍历完成，共 ' + allRows.length + ' 条，正在按日期范围排除无效记录。');
      var eligibleRows = allRows.filter(function (row) { return shouldFetchDetail(row, cutoff); });
      var skipped = allRows.length - eligibleRows.length;
      progress('filtering', '主体“' + subject + '”：排除 ' + skipped + ' 条，保留 ' + eligibleRows.length + ' 条，准备采集详情。');
      if (eligibleRows.length) {
        clickFirstDetail();
        progress('details', '主体“' + subject + '”：正在识别详情接口，待采集 ' + eligibleRows.length + ' 条。');
        await waitFor(function () { return capturedDetail; }, 12000);
      }
      var key = idKey(eligibleRows);
      var apps = partialApps;
      var completed = Math.min(apps.length, eligibleRows.length);
      if (completed) progress('details', subject + '：已从断点恢复 ' + completed + '/' + eligibleRows.length + ' 条。');
      for (var rowIndex = completed; rowIndex < eligibleRows.length; rowIndex++) {
        var row = eligibleRows[rowIndex];
        var detail = null;
        if (capturedDetail && key) {
          await requestDelay('主体“' + subject + '”：准备采集详情 ' + (completed + 1) + '/' + eligibleRows.length);
          try { detail = await fetchDetail(capturedDetail, row, key); }
          catch (error) {
            if (/拒绝|HTTP 403|HTTP 429|连续中断网络连接|临时限流/.test(error.message || '')) throw error;
            progress('details', '主体“' + subject + '”：第 ' + (completed + 1) + ' 条详情不可用，保留列表字段并继续。');
          }
        }
        apps.push(appFrom(row, detail, subject));
        completed++;
        progress('details', '主体“' + subject + '”：详情已采集 ' + completed + '/' + eligibleRows.length + '；日期排除 ' + skipped + ' 条。');
        emitCheckpoint({
          output: output,
          subjectIndex: index,
          partialSubject: { subject: subject, crawledAt: new Date().toISOString(), source: location.href, apps: apps }
        });
      }
      output.push({ subject: subject, crawledAt: new Date().toISOString(), source: location.href, apps: apps });
      saved = { output: output, subjectIndex: index + 1, partialSubject: null };
      emitCheckpoint(saved);
      if (index < job.subjects.length - 1) {
        await subjectDelay('主体“' + subject + '”完成', index + 1, job.subjectDelay);
      }
    }
    progress('done', '共完成 ' + output.length + ' 个主体，正在返回工具页');
    emitCheckpoint({ output: output, subjectIndex: job.subjects.length, partialSubject: null });
    emit('result', { result: output, range: job.range || '1' });
  }

  window.addEventListener('message', function (event) {
    var data = event.data;
    if (!data || data.source !== 'app-data-extension') return;
    if (data.type === 'beian-control') {
      applyControl(data.action || '');
      return;
    }
    if (data.type !== 'run-beian-job') return;
    run(data.job).catch(function (error) {
      var message = error && error.message || '备案采集失败';
      document.title = originalPageTitle;
      if (verificationNotified) {
        verificationNotified = false;
        emit('verification-cleared');
      }
      if (error && error.code === 'BEIAN_STOPPED') {
        emit('stopped', { detail: '任务已由用户停止，已完成和已保存到断点的数据将返回工具页。' });
        showPanel('stopped', '任务已停止，正在返回工具页并展示已保存数据。');
        return;
      }
      emit('error', { detail: message });
      showPanel('error', message);
      window.alert('备案采集已终止：\n' + message);
    });
  });
})();
