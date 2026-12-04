(() => {
  // 仅在验证流程相关页面伪装 navigator（与 background.js 中 DNR 规则覆盖的路径保持一致），
  // 其他 accounts.google.com 页面（登录、账号管理等）不做任何干预。
  // 不篡改 window.innerWidth / innerHeight，避免触发 Google Closure 布局重绘导致页面重置
  const IPAD_MINI_UA = "Mozilla/5.0 (iPad; CPU OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1";
  const IPAD_MINI_APP_VERSION = "5.0 (iPad; CPU OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1";
  const IPHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
  const IPHONE_APP_VERSION = "5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";

  const path = location.pathname;
  let profile = null;
  if (path.startsWith("/v3/signin/challenge/iap") || path.startsWith("/uplevelingstep")) {
    // 二维码页 / iap 验证页 / 验证方式选择、手机号、验证码输入页：对应 DNR 规则的 iPad Mini UA
    profile = { ua: IPAD_MINI_UA, appVersion: IPAD_MINI_APP_VERSION, platform: "iPad" };
  } else if (path.startsWith("/devicephoneverification")) {
    // 设备验证流程页：对应 DNR 规则的 iPhone UA，保持 JS 侧与网络侧一致
    profile = { ua: IPHONE_UA, appVersion: IPHONE_APP_VERSION, platform: "iPhone" };
  }
  if (!profile) return;

  Object.defineProperty(navigator, 'userAgent', { get: () => profile.ua, configurable: true });
  Object.defineProperty(navigator, 'appVersion', { get: () => profile.appVersion, configurable: true });
  Object.defineProperty(navigator, 'platform', { get: () => profile.platform, configurable: true });
  Object.defineProperty(navigator, 'vendor', { get: () => 'Apple Computer, Inc.', configurable: true });
  Object.defineProperty(navigator, 'maxTouchPoints', { get: () => 5, configurable: true });
  Object.defineProperty(navigator, 'userAgentData', { get: () => undefined, configurable: true });
})();
