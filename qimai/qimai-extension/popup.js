// Popup script
var captureInFlight = false;
document.addEventListener('DOMContentLoaded', function() {
  checkStatus();

  document.getElementById('cap').addEventListener('click', function() {
    if (captureInFlight) return;
    captureInFlight = true;
    document.getElementById('cap').disabled = true;
    updateStatus('w', '⏳ 正在连接七麦并等待 API 请求…');
    chrome.runtime.sendMessage({ type: 'manual-capture' }, function(response) {
      captureInFlight = false;
      document.getElementById('cap').disabled = false;
      var runtimeError = chrome.runtime.lastError;
      if (response && response.success) {
        checkStatus();
      } else {
        updateStatus('e', runtimeError ? '扩展连接已中断，请重新打开扩展窗口再试' : (response ? response.error : '获取失败'));
      }
    });
  });

  document.getElementById('clr').addEventListener('click', function() {
    chrome.runtime.sendMessage({ type: 'clear-credentials' }, function() {
      checkStatus();
    });
  });
});

function checkStatus() {
  if (captureInFlight) return;
  chrome.runtime.sendMessage({ type: 'check-status' }, function(response) {
    if (response && response.hasCredentials) {
      var c = response.credentials;
      var restriction = response.restriction;
      if (restriction) {
        updateStatus('w', restriction.until > Date.now() ?
          '⏳ 凭证已保留，七麦暂时限制访问。请于 ' + new Date(restriction.until).toLocaleTimeString() + ' 后重试' :
          '凭证已保留，请返回采集页点击「重新验证」');
      } else updateStatus('ok', '✅ 凭证已就绪，采集工具可自动获取');
      document.getElementById('info').style.display = 'block';
      document.getElementById('cs').textContent = c.cookie ? '✓ 已获取 (' + c.cookie.length + '字符)' : '✗ 未获取';
      document.getElementById('ts').textContent = c.token ? '✓ 已获取' : '✗ 未获取';
      document.getElementById('tm').textContent = c.timestamp ? new Date(c.timestamp).toLocaleTimeString() : '-';
    } else {
      updateStatus('w', '⏳ 等待凭证... 请在 qimai.cn 登录并搜索一个词');
      document.getElementById('info').style.display = 'none';
    }
  });
}

function updateStatus(type, text) {
  var box = document.getElementById('sb');
  box.className = 'b ' + type;
  box.textContent = text;
}

// 每3秒刷新状态
setInterval(checkStatus, 3000);
