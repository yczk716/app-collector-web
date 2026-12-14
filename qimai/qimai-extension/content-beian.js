(function () {
  'use strict';

  var started = false;
  var pendingJob = null;

  function send(type, payload) {
    chrome.runtime.sendMessage(Object.assign({ type: type }, payload || {}), function () {
      void chrome.runtime.lastError;
    });
  }

  function start(job) {
    if (started || !job || !Array.isArray(job.subjects) || !job.subjects.length) return;
    started = true;
    window.postMessage({ source: 'app-data-extension', type: 'run-beian-job', job: job }, '*');
  }

  function waitForUsablePage(job) {
    pendingJob = job;
    send('beian-progress', {
      status: 'loading',
      detail: '备案扩展已连接，正在等待页面加载并进入备案查询入口…'
    });
    var checks = 0;
    var timer = setInterval(function () {
      checks++;
      if (document.body && (document.readyState === 'complete' || checks >= 5)) {
        clearInterval(timer);
        start(pendingJob);
        return;
      }
      if (checks >= 60) {
        clearInterval(timer);
        window.alert('备案采集已终止：备案网站当前显示空白或无法加载查询功能。请停止刷新，稍后再试。');
        send('beian-page-blank');
      }
    }, 1000);
  }

  window.addEventListener('message', function (event) {
    var data = event.data;
    if (!data || data.source !== 'beian-runner') return;
    if (data.type === 'progress') {
      send('beian-progress', { status: data.status || '', detail: data.detail || '' });
    }
    if (data.type === 'checkpoint') {
      send('beian-checkpoint', { checkpoint: data.checkpoint || null });
    }
    if (data.type === 'verification-needed') {
      send('beian-verification-needed', {
        subject: data.subject || '',
        checkpoint: data.checkpoint || null
      });
    }
    if (data.type === 'verification-cleared') {
      send('beian-verification-cleared');
    }
    if (data.type === 'result') {
      send('beian-result', { result: data.result || [], range: data.range || '1' });
    }
    if (data.type === 'error') {
      send('beian-fatal', { detail: data.detail || '备案采集失败' });
    }
    if (data.type === 'stopped') {
      send('beian-stopped', { detail: data.detail || '任务已由用户停止' });
    }
    if (data.type === 'control-request') {
      send('beian-control-from-page', { action: data.action || '' });
    }
  });

  chrome.runtime.onMessage.addListener(function (message) {
    if (!message || message.type !== 'beian-control') return;
    window.postMessage({
      source: 'app-data-extension',
      type: 'beian-control',
      action: message.action || ''
    }, '*');
  });

  chrome.runtime.sendMessage({ type: 'get-beian-job' }, function (response) {
    if (response && response.success) waitForUsablePage(response.job);
  });
})();
