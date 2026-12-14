(function () {
  'use strict';
  if (window.__ddApiMainV2) return;
  window.__ddApiMainV2 = true;

  function sleep(ms) { return new Promise(function(resolve) { setTimeout(resolve, ms); }); }
  async function axiosClient() {
    for (var i = 0; i < 80; i++) {
      if (window.$nuxt && window.$nuxt.$axios && typeof window.$nuxt.$axios.$get === 'function') return window.$nuxt.$axios;
      await sleep(250);
    }
    throw new Error('点点签名环境初始化超时');
  }

  window.addEventListener('message', async function(event) {
    var message = event.data;
    if (!message || message.source !== 'dd-api-bridge-v2' || message.type !== 'request') return;
    var payload = { source: 'dd-api-main-v2', type: 'response', token: message.token, success: false };
    try {
      var client = await axiosClient();
      var config = { params: message.params || {} };
      // noCancel → disabledCancel：官网 axios 请求拦截器按 method&url(&page) 去重，
      // 同 key 的在途请求会被后发请求取消；disabledCancel 是拦截器自带的逃生口。
      if (message.noCancel) config.disabledCancel = true;
      payload.data = await client.$get(message.path, config);
      payload.success = true;
    } catch (error) {
      payload.error = String(error && error.message || error || '点点签名请求失败');
      if (error && error.response) {
        payload.status = error.response.status || 0;
        payload.data = error.response.data || null;
      }
    }
    window.postMessage(payload, '*');
  });
})();
