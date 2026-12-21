/**
 * 徐汇日月光 - 每日签到（多账号版）
 *
 * 功能：扫描 RXGYG_Token_1/2/3，每个账号用自己槽位的 memberId 签到。
 *       账号1 由 GetToken 脚本自动抓取，其他账号可手动填写；
 *       自动槽位会按 JWT 身份写入对应槽位。
 *
 * Loon [Script] 配置：
 * cron "0 9 * * *" script-path=rxgyg_signin.js, tag=日月光签到, enabled=true, timeout=60
 *
 * BoxJS 可配置项：
 * - RXGYG_Token_1/2/3   各账号 Token
 * - RXGYG_MEMBER_ID_1/2/3 各账号 memberId（自动抓取时写入，也可手动补）
 * - RXGYG_ExpireWarning Token 过期预警小时数（默认 6）
 * - RXGYG_AccountCount  兼容旧版；自动槽位下会扫描全部 3 个槽位
 */

const $env = (function () {
  const isLoon = typeof $loon !== "undefined";
  const isSurge = typeof $httpClient !== "undefined" && !isLoon;
  const isQX = typeof $task !== "undefined";
  return { isLoon, isSurge, isQX, isCli: isLoon || isSurge };
})();

function notify(title, sub, body) {
  if ($env.isQX && typeof $notify === "function") {
    $notify(title, sub, body);
  } else if (typeof $notification !== "undefined" && $notification.post) {
    $notification.post(title, sub, body);
  } else if (typeof $notify === "function") {
    $notify(title, sub, body);
  }
}

function finish() { $done(); }

// === 配置 ===
var MAX_SLOTS = 3;
var TOKEN_PREFIX = "RXGYG_Token_";
var MEMBER_PREFIX = "RXGYG_MEMBER_ID_";
var expireWarningHours = parseFloat($persistentStore.read("RXGYG_ExpireWarning")) || 6;

// 兼容旧版：如果只有 RXGYG_Token 没有 RXGYG_Token_1，自动迁移
if (!$persistentStore.read("RXGYG_Token_1")) {
  var legacyToken = $persistentStore.read("RXGYG_Token");
  if (legacyToken) $persistentStore.write(legacyToken, "RXGYG_Token_1");
}

// === 结果汇总 ===
var results = [];
var expiredAccounts = [];

// === JWT 解析 ===
function parseJwtPayload(token) {
  try {
    var parts = String(token).split(".");
    if (parts.length < 2) return null;
    var b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    while (b64.length % 4 !== 0) b64 += "=";
    return JSON.parse(atob(b64));
  } catch (e) {
    return null;
  }
}

function identityOf(token) {
  var p = parseJwtPayload(token) || {};
  var vals = [p.jti, p.memberId, p.userId, p.uid, p.sub];
  for (var i = 0; i < vals.length; i++) {
    if (vals[i] != null && /^\d+$/.test(String(vals[i]))) return String(vals[i]);
  }
  return "";
}

// === 单账号签到 ===
function signInAccount(index, callback) {
  var token = $persistentStore.read(TOKEN_PREFIX + index);
  var label = "账号" + index;

  if (!token) {
    results.push(label + ": 未配置 Token");
    callback();
    return;
  }

  // JWT 过期检测
  var payload = parseJwtPayload(token);
  var exp = payload && payload.exp;
  if (exp) {
    var nowSec = Math.floor(Date.now() / 1000);
    var remainSec = exp - nowSec;
    var remainHour = Math.round(remainSec / 3600 * 10) / 10;

    if (remainSec <= 0) {
      results.push(label + ": Token 已过期");
      expiredAccounts.push(label);
      callback();
      return;
    } else if (remainHour <= expireWarningHours) {
      results.push(label + ": Token 即将过期（" + remainHour + "h）");
    }
  }

  var memberId = $persistentStore.read(MEMBER_PREFIX + index) || identityOf(token);
  if (!memberId) {
    results.push(label + ": 缺少 memberId（JWT 无身份字段），请重新进签到页抓取");
    callback();
    return;
  }
  if (!/^\d+$/.test(String(memberId))) {
    results.push(label + ": memberId 非数字（" + memberId + "），无法签到");
    callback();
    return;
  }

  // 执行签到
  var url = "https://asemp.cjtzn.com/api/user/memberSign/sign";
  var headers = {
    "content-type": "application/json",
    "Referer": "https://servicewechat.com/wxa54b6089da3daefa/71/page-frame.html",
    "token": token,
    "Connection": "keep-alive",
    "Accept-Encoding": "gzip,compress,br,deflate",
    "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 26_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.75(0x18004b2f) NetType/WIFI Language/zh_CN",
    "Host": "asemp.cjtzn.com"
  };
  var body = JSON.stringify({
    currentMemberId: 13,
    projectId: 13,
    memberId: Number(memberId)
  });

  $httpClient.post({
    url: url,
    timeout: 5000,
    headers: headers,
    body: body
  }, function (errormsg, response, data) {
    if (errormsg) {
      results.push(label + ": 请求异常 - " + errormsg);
    } else if (response.status === 200) {
      var msg = "签到成功";
      try {
        var parsed = JSON.parse(data);
        if (parsed.msg) msg = parsed.msg;
        else if (parsed.message) msg = parsed.message;
      } catch (e) {}
      results.push(label + ": " + msg);
    } else {
      var failMsg = "Status " + response.status;
      try {
        var parsed2 = JSON.parse(data);
        if (parsed2.msg) failMsg = parsed2.msg;
        else if (parsed2.message) failMsg = parsed2.message;
      } catch (e) {}
      results.push(label + ": " + failMsg);
    }
    callback();
  });
}

// === 顺序执行所有已填槽位 ===
var accounts = [];
for (var i = 1; i <= MAX_SLOTS; i++) {
  if ($persistentStore.read(TOKEN_PREFIX + i)) accounts.push(i);
}
var currentIdx = 0;

function processNext() {
  if (currentIdx >= accounts.length) {
    if (accounts.length === 0) {
      results.push("未配置 Token");
    }
    var summary = results.join("\n");

    if (expiredAccounts.length > 0) {
      notify("徐汇日月光签到", expiredAccounts.join("、") + " Token 已过期", summary);
    } else {
      notify("徐汇日月光签到", "共 " + accounts.length + " 个账号", summary);
    }
    finish();
    return;
  }

  var index = accounts[currentIdx++];
  signInAccount(index, function () {
    setTimeout(processNext, 1500);
  });
}

processNext();
