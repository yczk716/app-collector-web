/* 统一扩展版本来源 —— 三个工具页（七麦 / 点点 / 备案）共同引用。
 *
 * 为什么需要它：
 *   三个页面各自内嵌 EXPECTED 版本常量时，任何一次只改其中一页的版本号，
 *   都会造成"页面要 A、扩展是 B"的错配 → 扩展侧直接忽略页面消息 → 表现为"扩展不生效"。
 *   把版本号收敛到本文件，三页永远一致。
 *
 * 版本规则：扩展版本必须与部署端指定版本完全一致，否则阻断使用并提示更新。
 */
(function () {
  'use strict';
  var VERSION = '2.11.2';
  function compatible(extVersion, expectedVersion) {
    var a = String(extVersion == null ? '' : extVersion).trim();
    var b = String(expectedVersion == null ? '' : expectedVersion).trim() || VERSION;
    return !!a && a === b;
  }
  function isExact(v) {
    return String(v == null ? '' : v).trim() === VERSION;
  }

  window.TOOL_EXT_VERSION = VERSION;
  // 固定扩展 ID（manifest 内写入了固定 key，ID 永不变化）：
  // 页面可用 chrome-extension://<ID>/icon16.png 探测「扩展是否已安装并启用」，不依赖内容脚本注入。
  window.TOOL_EXT_ID = 'ifidapmhopfegoadgfoijakpbkobebhd';
  window.TOOL_EXT_VERSION_COMPATIBLE = compatible;
  window.TOOL_EXT_VERSION_EXACT = isExact;
})();
