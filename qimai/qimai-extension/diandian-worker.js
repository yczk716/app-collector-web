(function () {
  'use strict';

  var APP_BASE = 'https://app.diandian.com';
  var TARGET_STORES = ['OPPO', 'vivo', '小米', '荣耀'];
  var MARKET_IDS = [5, 4, 3, 17];
  var MARKET_ID_STORES = { '5': 'OPPO', '4': 'vivo', '3': '小米', '17': '荣耀' };
  var STORE_MATCHERS = [
    { key: 'OPPO', re: /oppo/i },
    { key: 'vivo', re: /vivo/i },
    { key: '小米', re: /小米|xiaomi/i },
    { key: '荣耀', re: /荣耀|honor/i }
  ];
  var STORE_NAME_KEYS = ['channel_name', 'channelName', 'store_name', 'storeName', 'market_name', 'marketName', 'channel', 'store', 'market', 'name'];
  var YESTERDAY_KEYS = ['yesterday_dwonload', 'yesterday_download', 'yesterday_dwon_laod'];
  var TOTAL_KEYS = ['total_dwonload', 'total_download', 'total_dwon_laod'];
  var AVG30_KEYS = ['thirty_dwonload', 'thirty_download', 'thirtyday_download', 'thirty_day_download', 'near_thirty_download', 'thirty_avg_download', 'day_avg_download', 'avg_download_30'];

  var activeJob = null;
  var running = false;
  var control = 'running';
  var activeControllers = [];
  var pausedAnnounced = false;
  var cooldownUntil = 0;

  function sleep(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }
  function pick(row, keys) {
    for (var i = 0; i < keys.length; i++) {
      if (row && row[keys[i]] != null && row[keys[i]] !== '') return row[keys[i]];
    }
    return '';
  }
  function normalizeUrl(value) {
    var url = String(value || '');
    if (!url) return '';
    if (url.indexOf('//') === 0) return 'https:' + url;
    if (url.indexOf('/') === 0) return APP_BASE + url;
    return /^https?:\/\//i.test(url) ? url : '';
  }
  function parseNumber(value) {
    if (typeof value === 'number') return isFinite(value) ? value : null;
    var text = String(value == null ? '' : value).replace(/[,，\s]/g, '').trim();
    if (!text || text === '-' || text === '--') return null;
    var match = text.match(/^(-?[\d.]+)(万|亿|k|m)?$/i);
    if (!match) return null;
    var number = Number(match[1]);
    if (!isFinite(number)) return null;
    var unit = String(match[2] || '').toLowerCase();
    if (unit === '万') number *= 10000;
    else if (unit === '亿') number *= 100000000;
    else if (unit === 'k') number *= 1000;
    else if (unit === 'm') number *= 1000000;
    return number;
  }
  function makeError(message, code) {
    var error = new Error(message);
    error.code = code || 'DD_ERROR';
    return error;
  }
  function isLoginResponse(response, json) {
    var message = String(json && (json.msg || json.message) || '');
    return response.status === 401 || (json && json.code === 201000) || /尚未登录|请先登录|登录(?:已)?失效/.test(message);
  }
  function post(type, payload) {
    return chrome.runtime.sendMessage(Object.assign({ type: type, jobId: activeJob && activeJob.id }, payload || {})).catch(function () {});
  }
  function totalValid(cp) {
    return Object.keys(cp.results || {}).reduce(function (sum, keyword) {
      var channels = cp.results[keyword] || {};
      return sum + TARGET_STORES.reduce(function (channelSum, store) { return channelSum + ((channels[store] || []).length); }, 0);
    }, 0);
  }
  function progress(status, detail, extra) {
    var cp = activeJob && activeJob.checkpoint || {};
    var keywords = activeJob && activeJob.keywords || [];
    var appCount = (cp.tasks || []).length;
    var appIndex = Number(cp.taskIndex || 0);
    var keywordIndex = Number(cp.keywordIndex || 0);
    var fraction = appCount ? Math.min(1, appIndex / appCount) : 0;
    var overall = keywords.length ? Math.min(100, Math.round((keywordIndex + fraction) / keywords.length * 100)) : 0;
    return post('dd-engine-progress', Object.assign({
      status: status,
      detail: detail || '',
      keywordsTotal: keywords.length,
      keywordIndex: keywordIndex,
      keyword: keywords[keywordIndex] || '',
      appIndex: appIndex,
      appCount: appCount,
      appName: '',
      phase: cp.stage || 'search',
      validCount: cp.results && cp.results[keywords[keywordIndex]] ? TARGET_STORES.reduce(function (sum, store) { return sum + ((cp.results[keywords[keywordIndex]][store] || []).length); }, 0) : 0,
      totalValid: totalValid(cp),
      overallPercent: overall
    }, extra || {}));
  }
  async function saveCheckpoint() {
    if (!activeJob) return;
    await post('dd-engine-checkpoint', { checkpoint: activeJob.checkpoint });
  }
  async function controlPoint() {
    if (control === 'stop') throw makeError('任务已由用户停止', 'DD_STOPPED');
    while (control === 'pause') {
      if (!pausedAnnounced) {
        pausedAnnounced = true;
        await progress('paused', '任务已暂停，断点和已采集数据均已保存。');
      }
      await sleep(300);
      if (control === 'stop') throw makeError('任务已由用户停止', 'DD_STOPPED');
    }
    pausedAnnounced = false;
  }
  async function signedRequest(path, params, options) {
    var completed = false;
    return new Promise(function(resolve, reject) {
      chrome.runtime.sendMessage({ type: 'dd-engine-api-request', jobId: activeJob && activeJob.id, path: path, params: params || {}, noCancel: !!(options && options.noCancel) }).then(function(response) {
        if (completed) return;
        completed = true;
        resolve(response || { success: false, error: '点点签名环境没有响应' });
      }).catch(function(error) {
        if (completed) return;
        completed = true;
        reject(error);
      });
      (function watchControl() {
        if (completed) return;
        if (control === 'stop') {
          completed = true;
          reject(makeError('任务已由用户停止', 'DD_STOPPED'));
          return;
        }
        setTimeout(watchControl, 100);
      })();
    });
  }
  // 限流信号：含“休息一会”等点点风控文案；HTML 风控页也算（响应体会是字符串）。
  var RATE_LIMIT_RE = /频繁|稍后再试|访问受限|请求过快|休息一会|休息片刻|稍后再来|too many|rate limit/i;
  var rateLimitStreak = 0;
  // 自适应并发：6 路起步，每次限流信号减半（最低 2 路），任务开始时重置。
  var ddConcurrency = 6;
  // 令牌桶限速：2026-09-16/17 实测约束是**速率**而非总量——6 路 + 每 60 个停顿 8s（≈2.2 req/s）
  // 可连跑 400+ 次零限流；而持续 4 req/s 约 60 次即触发“休息一会儿”。
  // 故按目标速率放行请求，比“凑够 N 个再停 8 秒”更平滑；触发限流时自动降速，再逐步爬回。
  var RATE_CAP = 3.0;          // 速率上限（请求/秒）
  var ratePerSec = 2.2;        // 当前目标速率
  var bucketTokens = 4;        // 令牌桶余量（允许小突发）
  var bucketLast = Date.now();
  var okStreak = 0;            // 连续成功计数，用于逐步提速
  async function acquireToken() {
    for (var guard = 0; guard < 600; guard++) {
      var now = Date.now();
      bucketTokens = Math.min(8, bucketTokens + (now - bucketLast) / 1000 * ratePerSec);
      bucketLast = now;
      if (bucketTokens >= 1) { bucketTokens -= 1; return; }
      var need = (1 - bucketTokens) / ratePerSec * 1000;
      await sleep(Math.max(30, Math.min(400, need)));
    }
  }
  function noteRateLimit(text, attempt) {
    rateLimitStreak++;
    ddConcurrency = Math.max(2, Math.floor(ddConcurrency / 2));
    ratePerSec = Math.max(1.2, Math.round(ratePerSec * 0.6 * 10) / 10);
    okStreak = 0;
    bucketTokens = 0;
    // 连续触发时惩罚升级：8 次连击停 5 分钟给账号降温，而不是继续撞墙加重封禁。
    var wait = rateLimitStreak >= 8 ? 300000 : 20000 * (attempt + 1);
    cooldownUntil = Math.max(cooldownUntil, Date.now() + wait);
    return makeError(text || '触发限流', 'DD_RETRY');
  }
  async function fetchJson(path, params, label, options) {
    var lastError = null;
    for (var attempt = 0; attempt < 3; attempt++) {
      await controlPoint();
      if (Date.now() < cooldownUntil) {
        var cooling = cooldownUntil - Date.now();
        await progress('waiting', '触发点点限流，全局暂停 ' + Math.ceil(cooling / 1000) + ' 秒保护账号，之后自动继续（断点已保存，可随时暂停/恢复）…');
        await sleep(cooling);
      }
      try {
        await acquireToken();
        var response = await signedRequest(path, params || {}, options);
        var json = response && response.data;
        if (response && (response.status === 401 || response.status === 403) || isLoginResponse({ status: response && response.status || 0 }, json)) {
          throw makeError('点点数据登录状态已失效，请重新登录后再开始采集。', 'DD_LOGIN');
        }
        if (response && (response.status === 429 || response.status === 503)) throw noteRateLimit('点点限流（HTTP ' + response.status + '）', attempt);
        if (!response || !response.success) throw makeError(String(response && response.error || label + '失败'), 'DD_RETRY');
        if (typeof json === 'string') {
          // “休息一会”风控页以 HTML 字符串返回，必须识别为限流而非格式错误，否则会继续撞墙。
          if (RATE_LIMIT_RE.test(json) || /<\s*html/i.test(json)) throw noteRateLimit('点点返回风控页（休息一会）', attempt);
          throw makeError(label + '返回格式异常', 'DD_FORMAT');
        }
        if (!json || typeof json !== 'object') throw makeError(label + '返回格式异常', 'DD_FORMAT');
        var msg = String(json.msg || json.message || '');
        if (RATE_LIMIT_RE.test(msg)) throw noteRateLimit(msg, attempt);
        rateLimitStreak = 0;
        // 连续成功 40 次后小幅提速（上限 RATE_CAP），在不撞墙的前提下逐步逼近上限。
        okStreak++;
        if (okStreak >= 40) {
          okStreak = 0;
          if (ratePerSec < RATE_CAP) ratePerSec = Math.min(RATE_CAP, Math.round((ratePerSec + 0.1) * 10) / 10);
        }
        return json;
      } catch (error) {
        lastError = error;
        if (error && (error.code === 'DD_LOGIN' || error.code === 'DD_STOPPED')) throw error;
        if (control === 'stop') throw makeError('任务已由用户停止', 'DD_STOPPED');
        if (attempt < 2) await sleep(500 * Math.pow(2, attempt) + Math.floor(Math.random() * 250));
      } finally {}
    }
    throw lastError || makeError(label + '失败', 'DD_ERROR');
  }
  async function mapLimit(items, limit, worker) {
    var output = new Array(items.length), cursor = 0;
    async function next() {
      while (true) {
        var index = cursor++;
        if (index >= items.length) return;
        await controlPoint();
        try { output[index] = { ok: true, value: await worker(items[index], index) }; }
        catch (error) {
          if (error && (error.code === 'DD_LOGIN' || error.code === 'DD_STOPPED')) throw error;
          output[index] = { ok: false, error: error };
        }
      }
    }
    var workers = [];
    for (var i = 0; i < Math.min(limit, items.length); i++) workers.push(next());
    await Promise.all(workers);
    return output;
  }
  // 翻页硬上限兜底：官方 UI 每市场封顶 50 条，20 页 × 10 条足够覆盖。
  var SEARCH_MAX_PAGES = 20;
  function normalizeSearchRows(rows) {
    // search_all 响应有两种形态：扁平 APP 行，或市场分组 { market_id, list: [APP...] }。
    // 分组对象自身没有 id/name，直接当 APP 行解析会被静默跳过，必须先展开内层 list。
    var out = [];
    (rows || []).forEach(function (row) {
      if (!row || typeof row !== 'object') return;
      var isGroup = Array.isArray(row.list) && !(row.app && typeof row.app === 'object') && row.id == null && row.app_id == null;
      if (isGroup) {
        row.list.forEach(function (inner) { if (inner && typeof inner === 'object') out.push(inner); });
      } else {
        out.push(row);
      }
    });
    return out;
  }
  function searchRowAppId(row) {
    var app = row && row.app && typeof row.app === 'object' ? row.app : row;
    return String(app && (app.id || app.app_id) || '');
  }
  async function searchKeywordIndependent(keyword, topN, marketIds) {
    marketIds = marketIds || MARKET_IDS;
    var word = String(keyword == null ? '' : keyword).trim();
    // 官方“全部”标签本就是一个请求携带多个 market_ids（探针实证一次返回全部市场分组）：
    // 每页一次请求覆盖全部活跃渠道，四渠道串行 26 页合并为多市场 11 页，搜索耗时减半以上。
    var perMarket = {};
    marketIds.forEach(function (marketId) {
      perMarket[String(marketId)] = { store: MARKET_ID_STORES[String(marketId)], list: [], index: {}, prevSignature: '', done: false };
    });
    var page = 1, firstPageError = null, searchWarning = '', stopAfterBatch = false;
    while (page <= SEARCH_MAX_PAGES) {
      var active = marketIds.filter(function (marketId) { return !perMarket[String(marketId)].done; });
      if (!active.length) break;
      // 双页并行：官网拦截器去重 key 含 page，不同页互不取消；一次取 2 页，搜索耗时近似减半。
      var pages = [page];
      if (page + 1 <= SEARCH_MAX_PAGES) pages.push(page + 1);
      var results = await Promise.all(pages.map(function (p) {
        return fetchJson('/web/api/word/search_all', {
          market_ids: active.join(','), country_id: 75, word: word,
          device_id: 1, system_type: 4, time: '', page: p
        }, '渠道完整搜索', { noCancel: true }).then(
          function (json) { return { ok: true, json: json }; },
          function (error) { return { ok: false, error: error }; }
        );
      }));
      for (var ri = 0; ri < results.length; ri++) {
        var curPage = pages[ri], res = results[ri];
        if (!res.ok) {
          // 首页失败等同四渠道全部失败（与旧的逐渠道行为一致）；中途失败保留已采数据，不作废。
          if (curPage === 1) firstPageError = res.error;
          else searchWarning = '“' + word + '”第 ' + curPage + ' 页查询失败（' + String(res.error && res.error.message || res.error) + '），已保留前 ' + (curPage - 1) + ' 页数据';
          stopAfterBatch = true;
          break; // 本页失败则同批后续页不再处理（大概率同样失败）
        }
        var json = res.json;
        var rawRows = Array.isArray(json.list) ? json.list : null;
        if (!rawRows) {
          if (curPage === 1) firstPageError = makeError(String(json.msg || '搜索结果格式异常'), 'DD_FORMAT');
          stopAfterBatch = true;
          break;
        }
        if (curPage === 1 && rawRows.length) {
          // 首页样本落日志：解析异常时可在后台采集文档控制台核对真实响应结构。
          try { console.info('[dd-worker] 搜索首页样本：' + JSON.stringify(rawRows[0]).slice(0, 600)); } catch (logError) {}
        }
        var seen = {}, gotRows = 0;
        rawRows.forEach(function (row) {
          // 多市场请求返回 {market_id, list:[...]} 分组；单活跃渠道时兜底扁平行。
          var bucket = row && row.market_id != null && Array.isArray(row.list) ? String(row.market_id) : (active.length === 1 ? String(active[0]) : '');
          if (!bucket) return;
          seen[bucket] = true;
          var m = perMarket[bucket];
          if (!m || m.done) return;
          var rows = normalizeSearchRows([row]);
          // 与官方前端一致：不读 count（该接口响应里没有），组内为空即该渠道翻到底。
          if (!rows.length) { m.done = true; return; }
          var signature = rows.map(searchRowAppId).join('|');
          // 服务端翻页到头后可能重复返回最后一页：保留已采数据直接结束该渠道。
          if (signature && signature === m.prevSignature) { m.done = true; return; }
          m.prevSignature = signature;
          gotRows += rows.length;
          // 同渠道内按 appId 去重（小米等渠道跨页会重复返回同一 APP，不去重会导致结果重复行）。
          rows.forEach(function (r) {
            var id = searchRowAppId(r);
            if (!id) { m.list.push(r); return; }
            if (m.index[id]) { m.dupCount = (m.dupCount || 0) + 1; return; }
            m.index[id] = true;
            m.list.push(r);
          });
        });
        // 响应里已不出现的渠道 = 该渠道已翻到底。
        active.forEach(function (marketId) {
          var key = String(marketId);
          if (!seen[key]) perMarket[key].done = true;
        });
        if (!gotRows) { stopAfterBatch = true; break; } // 整页为空 = 全部渠道到底，无需再翻
      }
      var countText = marketIds.map(function (marketId) { var m = perMarket[String(marketId)]; return m.store + ' ' + m.list.length; }).join('、');
      await progress('searching', '正在完整查询“' + word + '”：' + countText + '（第 ' + pages.join('、') + ' 页）…');
      if (stopAfterBatch) break;
      page += pages.length;
      await sleep(120);
    }
    var tasks = [], success = 0, failed = 0, errors = [], counts = {}, warnings = [];
    if (searchWarning) warnings.push(searchWarning);
    marketIds.forEach(function (marketId) {
      var m = perMarket[String(marketId)];
      var store = m.store;
      if (firstPageError) {
        failed++;
        var text = String(firstPageError.message || firstPageError || '未知请求错误');
        if (errors.indexOf(text) < 0) errors.push(text);
        return;
      }
      success++;
      var dropped = 0;
      counts[store] = 0;
      m.list.forEach(function (row) {
        if (!row || typeof row !== 'object') { dropped++; return; }
        var source = row.app && typeof row.app === 'object' ? row.app : row;
        var appId = String(source.id || source.app_id || '').trim();
        var appName = String(source.name || source.app_name || '').trim();
        if (!appId || !appName) { dropped++; return; }
        var bundleId = String(source.bundle_id || source.package_name || '').trim();
        tasks.push({
          store: store,
          app: {
            appId: appId,
            appName: appName,
            logo: normalizeUrl(source.logo),
            publisher: String(source.developer && source.developer.name || source.developer_name || ''),
            bundleId: bundleId,
            // 同一产品在不同渠道的搜索行 id/app_id 可能不同，但 bundle_id 一致；
            // 按它归并后一次详情请求取全渠道数据，是抗频繁的核心减量手段。
            dedupKey: bundleId || appId,
            // 搜索行自带的累计总下载量：仅作参考，不参与任何筛选（已取消预筛）。
            downloadTimes: parseNumber(source.download_times)
          }
        });
        counts[store]++;
      });
      if (dropped > 0) {
        var warning = store + ' 有 ' + dropped + ' 条候选无法解析';
        warnings.push(warning);
        try { console.warn('[dd-worker] ' + warning); } catch (logError) {}
      }
      if (m.dupCount > 0) {
        var dupWarning = store + ' 有 ' + m.dupCount + ' 条跨页重复候选已去重';
        warnings.push(dupWarning);
        try { console.info('[dd-worker] ' + dupWarning); } catch (logError) {}
      }
    });
    // 全量采集：不做任何预筛，所有去重候选都会取真实近 30 天日均，最后各渠道独立倒排取 TOP topN。
    return {
      tasks: tasks, counts: counts, success: success, failed: failed,
      error: errors.slice(0, 3).join('；'),
      warning: warnings.join('；'),
      prefiltered: 0, keepLimit: tasks.length
    };
  }
  function extractStores(list) {
    // download/channel 每个市场行同时带 thirty_dwonload(近30天日均)/yesterday_dwonload(昨日)/total_dwonload(累计)，
    // 三者同响应返回，全部提取为零成本增益。
    var stores = {}, storesY = {}, storesT = {};
    (list || []).forEach(function (row) {
      if (!row || typeof row !== 'object') return;
      var value = parseNumber(pick(row, AVG30_KEYS));
      var yesterday = parseNumber(pick(row, YESTERDAY_KEYS));
      var total = parseNumber(pick(row, TOTAL_KEYS));
      if (value == null && yesterday == null && total == null) return;
      var marketId = row.market_id != null ? String(row.market_id) : String(row.marketId == null ? '' : row.marketId);
      var key = MARKET_ID_STORES[marketId] || '';
      if (!key) {
        var name = String(pick(row, STORE_NAME_KEYS) || '');
        for (var i = 0; i < STORE_MATCHERS.length; i++) {
          if (STORE_MATCHERS[i].re.test(name)) { key = STORE_MATCHERS[i].key; break; }
        }
      }
      if (!key) return;
      if (value != null) stores[key] = stores[key] == null ? value : Math.max(stores[key], value);
      if (yesterday != null) storesY[key] = storesY[key] == null ? yesterday : Math.max(storesY[key], yesterday);
      if (total != null) storesT[key] = storesT[key] == null ? total : Math.max(storesT[key], total);
    });
    var allAvg = TARGET_STORES.reduce(function (sum, key) { return sum + Number(stores[key] || 0); }, 0);
    return { stores: stores, storesY: storesY, storesT: storesT, allAvg: allAvg, hasAny: Object.keys(stores).length > 0 };
  }
  async function fetchAppChannels(utask) {
    // 详情接口一次返回全部市场数据（extractStores 提取四渠道），归并后每个唯一 APP 只调一次。
    // noCancel：官网 axios 拦截器按 method&url 去重（详情请求无 page 参数，全部 APP 共用一个 key），
    // 并发会互相取消；disabledCancel 是官网拦截器自带的逃生口，传后可安全并发。
    var json = await fetchJson('/app/v1/app/download/channel', { id: utask.callId }, (utask.app && utask.app.appName || '') + ' 全渠道下载量', { noCancel: true });
    return extractStores(Array.isArray(json.list) ? json.list : []);
  }
  function buildRow(store, app, value, source, extra) {
    var stores = {};
    TARGET_STORES.forEach(function (key) { stores[key] = key === store ? Number(value) : null; });
    extra = extra || {};
    return {
      rank: 0,
      sourceStore: store,
      source: source || 'diandian',
      appId: app.appId,
      appName: app.appName,
      publisher: app.publisher || '',
      bundleId: app.bundleId || '',
      logo: app.logo || '',
      stores: stores,
      // 本渠道的昨日下载量与累计下载量（同响应取得，零额外请求）
      yesterday: extra.yesterday == null ? null : Number(extra.yesterday),
      totalDownload: extra.total == null ? null : Number(extra.total),
      otherAvg: 0,
      allAvg: Number(value)
    };
  }
  function buildUniqueTasks(tasks) {
    var groups = {}, order = [];
    (tasks || []).forEach(function (task) {
      var key = task.app.dedupKey || task.app.appId;
      if (!groups[key]) {
        groups[key] = { key: key, callId: task.app.appId, app: task.app, stores: [], tasks: [], seenPairs: {} };
        order.push(key);
      }
      // 同一归并组内按 (store, appId) 去重：搜索翻页可能跨页重复返回同一 APP（bundle_id 相同），
      // 不去重会导致该渠道结果里出现重复行（小米搜索跨页重复较多时尤为明显）。
      var pairKey = task.store + '\u0001' + task.app.appId;
      if (groups[key].seenPairs[pairKey]) return;
      groups[key].seenPairs[pairKey] = true;
      if (groups[key].stores.indexOf(task.store) < 0) groups[key].stores.push(task.store);
      groups[key].tasks.push(task);
    });
    return order.map(function (key) { return groups[key]; });
  }
  function valueForSort(app, key) {
    if (key === '全渠道') return app.allAvg == null ? null : Number(app.allAvg);
    var value = app.stores && app.stores[key];
    return value == null ? null : Number(value);
  }
  function sortApps(apps, key) {
    return (apps || []).slice().sort(function (a, b) {
      var av = valueForSort(a, key), bv = valueForSort(b, key);
      if (av == null && bv == null) return String(a.appName || '').localeCompare(String(b.appName || ''), 'zh-CN');
      if (av == null) return 1;
      if (bv == null) return -1;
      return bv - av || String(a.appName || '').localeCompare(String(b.appName || ''), 'zh-CN');
    });
  }
  function addRanks(apps) {
    var output = (apps || []).slice();
    TARGET_STORES.forEach(function (key) {
      var ranked = sortApps(output, key), previous = null, previousRank = 0;
      ranked.forEach(function (app, index) {
        var value = valueForSort(app, key);
        app.channelRanks = app.channelRanks || {};
        if (value == null) app.channelRanks[key] = null;
        else {
          if (previous == null || value !== previous) previousRank = index + 1;
          app.channelRanks[key] = previousRank;
          previous = value;
        }
      });
    });
    return output;
  }
  function buildResult() {
    var cp = activeJob && activeJob.checkpoint || { results: {}, keywordErrors: {} };
    return (activeJob && activeJob.keywords || []).map(function (keyword) {
      var channels = cp.results[keyword] || {}, apps = [], limit = activeJob.topN || 50;
      TARGET_STORES.forEach(function (key) {
        // 终局去重：同一渠道内按 appId 去重（保留首个有效值），防止跨归并组的同 APP 漏网
        // 产生重复行（如部分搜索行缺 bundle_id 导致同 APP 落入不同 dedupKey 组）。
        var seen = {}, deduped = [];
        (channels[key] || []).forEach(function (row) {
          var id = row && row.appId;
          if (id == null || seen[id]) return;
          seen[id] = true;
          deduped.push(row);
        });
        apps = apps.concat(sortApps(deduped, key).slice(0, limit));
      });
      return { keyword: keyword, error: cp.keywordErrors[keyword] || '', apps: addRanks(apps) };
    });
  }
  function freshCheckpoint(job) {
    var results = {};
    (job.keywords || []).forEach(function (keyword) {
      results[keyword] = {};
      TARGET_STORES.forEach(function (store) { results[keyword][store] = []; });
    });
    return { keywordIndex: 0, stage: 'search', tasks: [], utasks: [], pvalues: {}, ftasks: [], taskIndex: 0, results: results, keywordErrors: {} };
  }
  async function run() {
    if (running || !activeJob) return;
    running = true;
    ddConcurrency = 6;
    try {
      var job = activeJob;
      var cp = job.checkpoint || freshCheckpoint(job);
      job.checkpoint = cp;
      for (; cp.keywordIndex < job.keywords.length; cp.keywordIndex++) {
        await controlPoint();
        var keyword = job.keywords[cp.keywordIndex];
        cp.results[keyword] = cp.results[keyword] || {};
        TARGET_STORES.forEach(function (store) { cp.results[keyword][store] = cp.results[keyword][store] || []; });
        if (cp.stage === 'search') {
          await progress('searching', '正在分别搜索“' + keyword + '”的 OPPO、vivo、小米、荣耀原始结果，不做跨渠道去重…');
          var found = await searchKeywordIndependent(keyword, job.topN);
          if (!found.tasks.length) {
            cp.keywordErrors[keyword] = found.success ? '四渠道查询成功，但没有匹配应用' : ('四渠道查询全部失败' + (found.error ? '：' + found.error : ''));
            await progress('waiting', '“' + keyword + '”' + cp.keywordErrors[keyword] + '，已跳过该品类。');
            cp.stage = 'search'; cp.tasks = []; cp.taskIndex = 0;
            await saveCheckpoint();
            continue;
          }
          cp.tasks = found.tasks;
          cp.utasks = buildUniqueTasks(found.tasks);
          cp.pvalues = {};
          cp.ftasks = [];
          cp.taskIndex = 0;
          cp.stage = 'channels';
          await saveCheckpoint();
          var rawTotal = TARGET_STORES.reduce(function (sum, key) { return sum + Number(found.counts[key] || 0); }, 0);
          await progress('collecting', '“' + keyword + '”四渠道原始候选共 ' + rawTotal + ' 个（OPPO ' + Number(found.counts.OPPO || 0) + '、vivo ' + Number(found.counts.vivo || 0) + '、小米 ' + Number(found.counts['小米'] || 0) + '、荣耀 ' + Number(found.counts['荣耀'] || 0) + '），归并为 ' + cp.utasks.length + ' 个唯一 APP，全量采集（不预筛）各渠道近 30 天日均下载量，以自适应并发（6 路起步，限流自动减半并冷却）采集…' + (found.warning ? '（警告：' + found.warning + '）' : ''));
        }
        var detailFailed = 0;
        // 阶段一：归并采集。每个唯一 APP 一次请求拿全渠道数据；失败/无数据的组不记错误，
        // 其候选会在阶段二用各自 id 逐个补采，保证结果不劣于逐候选直连。
        // 并发自适应：6 路起步，noteRateLimit 触发即减半（最低 2 路）。
        while (cp.stage === 'channels' && cp.taskIndex < (cp.utasks || []).length) {
          await controlPoint();
          var start = cp.taskIndex;
          var batch = cp.utasks.slice(start, start + ddConcurrency);
          var rows = await mapLimit(batch, ddConcurrency, async function (utask, index) {
            if (index) await sleep(index * 100);
            return { key: utask.key, data: await fetchAppChannels(utask) };
          });
          rows.forEach(function (entry) {
            if (entry && entry.ok && entry.value && entry.value.data && entry.value.data.hasAny) {
              cp.pvalues[entry.value.key] = { s: entry.value.data.stores, y: entry.value.data.storesY, t: entry.value.data.storesT };
            }
          });
          cp.taskIndex += batch.length;
          await saveCheckpoint();
          await progress('collecting', '正在采集“' + keyword + '”的全渠道日均下载量：唯一 APP ' + cp.taskIndex + '/' + cp.utasks.length + '（并发 ' + ddConcurrency + ' 路，限速 ' + ratePerSec + ' 请求/秒；全量采集，遇限流自动降速）。', { appName: batch[batch.length - 1] && batch[batch.length - 1].app && batch[batch.length - 1].app.appName || '' });
          await sleep(200);
        }
        // 失败补采扫轮：全量模式下请求量大，限流/超时会造成偶发失败。对未取到数据的唯一 APP
        // 再扫最多 2 轮（并发降到 2、批间加长），把本可拿到却因限流丢掉的 APP 捞回来。
        if (cp.stage === 'channels') {
          var missing = (cp.utasks || []).filter(function (u) { return !cp.pvalues[u.key]; });
          for (var round = 0; round < 2 && missing.length; round++) {
            await progress('collecting', '“' + keyword + '”第 ' + (round + 1) + ' 轮补采：还有 ' + missing.length + ' 个唯一 APP 未取到数据，降速重试中…');
            var stillMissing = [];
            for (var mi = 0; mi < missing.length; mi += 2) {
              await controlPoint();
              var mbatch = missing.slice(mi, mi + 2);
              var mrows = await mapLimit(mbatch, 2, async function (utask, index) {
                if (index) await sleep(index * 300);
                return { key: utask.key, data: await fetchAppChannels(utask) };
              });
              mrows.forEach(function (entry, ei) {
                if (entry && entry.ok && entry.value && entry.value.data && entry.value.data.hasAny) {
                  cp.pvalues[entry.value.key] = { s: entry.value.data.stores, y: entry.value.data.storesY, t: entry.value.data.storesT };
                } else {
                  stillMissing.push(mbatch[ei]);
                }
              });
              await saveCheckpoint();
              await sleep(400);
            }
            missing = stillMissing;
          }
          if (missing.length) {
            var missNames = missing.slice(0, 5).map(function (u) { return u.app && u.app.appName || u.key; }).join('、');
            await progress('collecting', '“' + keyword + '”仍有 ' + missing.length + ' 个唯一 APP 未取到数据（' + missNames + (missing.length > 5 ? '…' : '') + '），将用各渠道 id 逐个补采。');
          }
        }
        if (cp.stage === 'channels') {
          // 归并阶段结束：有数据的候选直接落结果，没覆盖到的进入回填清单（只执行一次）。
          cp.ftasks = [];
          (cp.utasks || []).forEach(function (utask) {
            var pv = cp.pvalues[utask.key] || null;
            utask.tasks.forEach(function (task) {
              var value = pv && pv.s ? pv.s[task.store] : null;
              var vy = pv && pv.y ? pv.y[task.store] : null;
              var vt = pv && pv.t ? pv.t[task.store] : null;
              if (value != null) cp.results[keyword][task.store].push(buildRow(task.store, task.app, value, undefined, { yesterday: vy, total: vt }));
              else cp.ftasks.push(task);
            });
          });
          cp.taskIndex = 0;
          cp.stage = 'fill';
          await saveCheckpoint();
          if (cp.ftasks.length) {
            await progress('collecting', '“' + keyword + '”归并采集已覆盖 ' + (cp.tasks.length - cp.ftasks.length) + '/' + cp.tasks.length + ' 个候选，剩余 ' + cp.ftasks.length + ' 个用各自 id 补齐…');
          }
        }
        // 阶段二：回填。归并调用未覆盖的候选用各自 id 补采（应对详情接口按 id 作用域返回的情况）。
        while (cp.stage === 'fill' && cp.taskIndex < (cp.ftasks || []).length) {
          await controlPoint();
          var fstart = cp.taskIndex;
          var fbatch = cp.ftasks.slice(fstart, fstart + ddConcurrency);
          var frows = await mapLimit(fbatch, ddConcurrency, async function (task, index) {
            if (index) await sleep(index * 100);
            var data = await fetchAppChannels({ callId: task.app.appId, app: task.app });
            return {
              store: task.store, app: task.app, value: data.stores[task.store],
              yesterday: data.storesY ? data.storesY[task.store] : null,
              total: data.storesT ? data.storesT[task.store] : null
            };
          });
          frows.forEach(function (entry) {
            if (entry && entry.ok && entry.value && entry.value.value != null) {
              cp.results[keyword][entry.value.store].push(buildRow(entry.value.store, entry.value.app, entry.value.value, undefined, { yesterday: entry.value.yesterday, total: entry.value.total }));
            } else if (!entry || !entry.ok) {
              detailFailed++;
            }
          });
          cp.taskIndex += fbatch.length;
          await saveCheckpoint();
          var channelValid = TARGET_STORES.map(function (store) { return store + ' ' + cp.results[keyword][store].length; }).join('、');
          var failText = detailFailed ? '；失败 ' + detailFailed + ' 个' : '';
          await progress('collecting', '正在补齐“' + keyword + '”：' + cp.taskIndex + '/' + cp.ftasks.length + '；有效 ' + channelValid + failText + '。完成后各渠道单独倒排取 TOP ' + (job.topN || 50) + '。', { appName: fbatch[fbatch.length - 1] && fbatch[fbatch.length - 1].app && fbatch[fbatch.length - 1].app.appName || '' });
          await sleep(200);
        }
        // 详情失败不再静默丢弃：记入品类提示（UI 以 warn 展示），重新采集该品类可补齐。
        if (detailFailed > 0 && !cp.keywordErrors[keyword]) {
          cp.keywordErrors[keyword] = '有 ' + detailFailed + '/' + cp.tasks.length + ' 个候选的下载量采集失败，重新采集该品类可补齐。';
        }
        cp.stage = 'search'; cp.tasks = []; cp.utasks = []; cp.pvalues = {}; cp.ftasks = []; cp.taskIndex = 0;
        await saveCheckpoint();
      }
      await progress('done', '全部品类采集完成，正在按 OPPO、vivo、小米、荣耀生成独立榜单…', { overallPercent: 100 });
      await post('dd-engine-result', { result: buildResult(), partial: false, error: '' });
    } catch (error) {
      var stopped = error && error.code === 'DD_STOPPED';
      await post('dd-engine-result', {
        result: buildResult(),
        partial: true,
        loginRequired: !!(error && error.code === 'DD_LOGIN'),
        error: stopped ? '任务已停止，已保留已完成的数据。' : String(error && error.message || '点点数据采集失败')
      });
    } finally {
      running = false;
      activeJob = null;
      activeControllers = [];
    }
  }

  chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
    if (message.type === 'dd-engine-run') {
      if (!activeJob || activeJob.id !== (message.job && message.job.id)) {
        activeJob = message.job || null;
        control = activeJob && activeJob.control || 'running';
      } else if (message.job && !running) {
        // 仅在后台文档刚恢复、尚未执行时接收 storage 中的断点。
        // 任务运行期间页面会轮询状态；此时若覆盖 activeJob，会把正在增长的
        // results 回退到较早的序列化副本，造成“进度有效 28、最终只剩 4 条”。
        activeJob = message.job;
        control = activeJob.control || control;
      }
      sendResponse({ success: !!activeJob, running: running });
      if (activeJob && control !== 'pause') run();
      return true;
    }
    if (message.type === 'dd-engine-control') {
      control = message.action === 'resume' ? 'running' : message.action;
      if (control === 'stop') activeControllers.forEach(function (controller) { try { controller.abort(); } catch (error) {} });
      if (control === 'running' && activeJob && !running) run();
      sendResponse({ success: true, control: control });
      return true;
    }
    if (message.type === 'dd-engine-ping') {
      sendResponse({ success: true, running: running, jobId: activeJob && activeJob.id || null });
      return true;
    }
    return false;
  });
})();
