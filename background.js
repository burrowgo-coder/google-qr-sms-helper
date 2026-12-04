// 背景脚本：注册 DNR 请求头伪装规则，并执行「二维码 → 短信」降级 RPC
const IPAD_MINI_UA = "Mozilla/5.0 (iPad; CPU OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1";
const IPHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";

// 客户端提示头会暴露真实桌面环境，统一移除
const SEC_CH_UA_HEADERS = [
  "Sec-CH-UA",
  "Sec-CH-UA-Mobile",
  "Sec-CH-UA-Platform",
  "Sec-CH-UA-Platform-Version",
  "Sec-CH-UA-Model",
  "Sec-CH-UA-Full-Version-List",
  "Sec-CH-UA-Arch",
  "Sec-CH-UA-Bitness"
];
const RESOURCE_TYPES = ["main_frame", "sub_frame", "xmlhttprequest", "other"];

// 仅对验证流程相关路径伪装 iPad Mini，不再覆盖 accounts.google.com 全站，
// 避免影响用户日常登录、账号管理等页面的设备识别。
// 如 Google 新增了验证流程使用的 RPC 服务，把对应路径加到这里即可。
const IPAD_MINI_PATHS = [
  "||accounts.google.com/v3/signin/challenge/iap", // 二维码页与 iap 验证页
  "||accounts.google.com/uplevelingstep",          // 验证方式选择 / 手机号 / 验证码输入页
  "||accounts.google.com/_/IdvUplevelingUi/"       // 提交 6 位验证码等 batchexecute RPC
];

const IPHONE_RULE_ID = 10;
const LEGACY_RULE_IDS = [1, 2]; // 旧版（全站 iPad 规则 1 + iPhone 规则 2），升级时需一并清理

function headerRules(ua) {
  return [
    { header: "User-Agent", operation: "set", value: ua },
    ...SEC_CH_UA_HEADERS.map(header => ({ header, operation: "remove" }))
  ];
}

function buildRules() {
  const ipadRules = IPAD_MINI_PATHS.map((urlFilter, index) => ({
    id: index + 1,
    priority: 1,
    action: { type: "modifyHeaders", requestHeaders: headerRules(IPAD_MINI_UA) },
    condition: { urlFilter, resourceTypes: RESOURCE_TYPES }
  }));
  return [
    ...ipadRules,
    {
      // 更高优先级：仅对后台模拟手机扫二维码的 /devicephoneverification/* 使用 iPhone UA
      id: IPHONE_RULE_ID,
      priority: 10,
      action: { type: "modifyHeaders", requestHeaders: headerRules(IPHONE_UA) },
      condition: {
        urlFilter: "||accounts.google.com/devicephoneverification/",
        resourceTypes: RESOURCE_TYPES
      }
    }
  ];
}

function setupRules() {
  const rules = buildRules();
  chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [...new Set([...LEGACY_RULE_IDS, ...rules.map(rule => rule.id)])],
    addRules: rules
  }).catch(err => console.error("注册 DNR 规则失败", err));
}

chrome.runtime.onInstalled.addListener(setupRules);
chrome.runtime.onStartup.addListener(setupRules);
setupRules();

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.action === "downgradeQr") {
    handleDowngrade(msg.qrUrl).then(sendResponse).catch(err => {
      sendResponse({ ok: false, error: String(err && err.message ? err.message : err) });
    });
    return true;
  }
});

// 所有后台请求统一走这里：非 2xx 直接抛出带状态码的错误，而不是让后续正则提取报出间接错误
async function fetchText(url, init, label) {
  const resp = await fetch(url, init);
  if (!resp.ok) {
    throw new Error(`${label}失败：HTTP ${resp.status}`);
  }
  return await resp.text();
}

// 解析 batchexecute 响应中指定 rpcid 的 payload：
// 响应形如 )]}'\n\n[["wrb.fr","YDtwf","[3,null,4]",...]]，payload 是第三项的 JSON 字符串。
// 不同接口的外层嵌套层数不固定，这里递归查找 ["wrb.fr", rpcid, ...] 这一行。
// 结构变化时返回 null，由调用方回退到字符串匹配。
function parseRpcPayload(text, rpcid) {
  const start = text.indexOf("[");
  if (start < 0) return null;
  const findRpcRow = node => {
    if (!Array.isArray(node)) return null;
    if (node[0] === "wrb.fr" && node[1] === rpcid) return node;
    for (const child of node) {
      const found = findRpcRow(child);
      if (found) return found;
    }
    return null;
  };
  try {
    const row = findRpcRow(JSON.parse(text.slice(start)));
    if (!row || typeof row[2] !== "string") return null;
    return JSON.parse(row[2]);
  } catch (e) {
    return null;
  }
}

async function handleDowngrade(qrUrl) {
  let targetUrl = qrUrl;
  if (targetUrl.includes("g.co/verify/")) {
    const shortHtml = await fetchText(targetUrl, { credentials: "include" }, "请求 g.co 短链");
    const m = shortHtml.match(/devicephoneverification\/begin\?[^"'\s<>]+/);
    if (m) {
      targetUrl = "https://accounts.google.com/" + m[0]
        .replace(/\\u003d/g, "=")
        .replace(/\\u0026/g, "&")
        .replace(/&quot;.*$/, "");
    }
    // 若短链直接 302 到 begin 页，则 m 为空，下方复用短链地址同样能取到页面
  }

  const html = await fetchText(targetUrl, { credentials: "include" }, "请求二维码 begin 页");

  const atMatch = html.match(/"SNlM0e":"([^"]+)"/);
  const dshMatch = html.match(/"Qzxixc":"([^"]+)"/);
  let tl = "";
  const ds0Match = html.match(/key:\s*['"]ds:0['"][^\}]*data:\["([^"]+)"\]/);
  if (ds0Match) {
    tl = ds0Match[1];
  } else {
    const tlMatch = html.match(/ADG-[A-Za-z0-9_-]+/);
    if (tlMatch) tl = tlMatch[0];
  }
  const missing = [
    atMatch ? null : "SNlM0e",
    dshMatch ? null : "Qzxixc",
    tl ? null : "TL"
  ].filter(Boolean);
  if (missing.length) {
    throw new Error(`未能从二维码页面提取出 ${missing.join(" / ")} 参数`);
  }
  const at = atMatch[1];
  const dsh = dshMatch[1];

  async function callRpc(rpcid, payload, sourcePath) {
    const url = `https://accounts.google.com/devicephoneverification/_/DevicePhoneVerificationUi/data/batchexecute?rpcids=${rpcid}&source-path=${sourcePath}&hl=en&tl=${encodeURIComponent(tl)}&rt=c`;
    const body = new URLSearchParams({
      "f.req": JSON.stringify([[[rpcid, JSON.stringify(payload), null, "generic"]]]),
      "at": at
    });
    return await fetchText(url, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
      body: body.toString()
    }, `调用 ${rpcid}`);
  }

  await callRpc("MypxBd", [tl, dsh, false, null, null, false, null, null, "browser"], "%2Fdevicephoneverification%2Finitiate");

  const consentUrl = `https://accounts.google.com/devicephoneverification/consent?flow=browser&plt&dsh=${encodeURIComponent(dsh)}&hl=en&tl=${encodeURIComponent(tl)}`;
  const consentHtml = await fetchText(consentUrl, { credentials: "include" }, "请求 consent 页");
  const uuidMatch = consentHtml.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
  if (!uuidMatch) {
    throw new Error("未能从 consent 页面提取到 UUID");
  }
  const rid = uuidMatch[0];

  const ydResp = await callRpc("YDtwf", [null, rid, dsh, 7, null, tl, false], "%2Fdevicephoneverification%2Fmodacintro");
  // state 为解析后的 payload（期望 [3, null, 4]）；解析失败时为 null，content.js 会回退到字符串匹配
  return { ok: true, rid, state: parseRpcPayload(ydResp, "YDtwf"), raw: ydResp };
}
