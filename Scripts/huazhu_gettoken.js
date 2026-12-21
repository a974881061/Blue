/**
 * 华住会 - userToken 自动抓取（半自动槽位）
 *
 * 设计：
 *   - 拦截任意 *.huazhu.com 请求（排除 appgw），从 Cookie 或 User-Token 头提取 userToken。
 *   - 不在 request 阶段发校验请求：抓到即写入并立即 $done({})，避免挂起小程序。
 *   - userToken 不透明，抓取时通常无法识别账号：
 *       若 token 本身可解析出身份，则按身份匹配；
 *       否则按 token 完全相同 -> 第一个空槽 -> 覆盖最旧 兜底。
 *   - 签到脚本会把 sign_header 里的 memberId/手机号写入 HZ_MEMBER_ID_n/HZ_LABEL_n，
 *     用于通知展示；不透明 token 的新值仍无法据此反查账号。
 *
 * BoxJS 槽位：HZ_CAPTURE_SLOT = auto/1/2/3，默认 auto。
 */

var SLOT_KEY = "HZ_CAPTURE_SLOT";
var TOKEN_PREFIX = "HZ_TOKEN_";
var MEMBER_PREFIX = "HZ_MEMBER_ID_";
var LABEL_PREFIX = "HZ_LABEL_";
var SEEN_PREFIX = "HZ_SLOT_SEEN_";
var MAX_SLOTS = 3;

function getManualSlot() {
  var s = $persistentStore.read(SLOT_KEY);
  return s && /^[1-3]$/.test(s) ? parseInt(s, 10) : 0;
}
function getToken(slot) { return $persistentStore.read(TOKEN_PREFIX + slot) || ""; }

function identityOf(token) {
  try {
    var parts = String(token).split(".");
    if (parts.length < 2) return "";
    var b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    while (b64.length % 4 !== 0) b64 += "=";
    var p = JSON.parse(atob(b64));
    return p.jti ? String(p.jti) : (p.memberId ? String(p.memberId) : "");
  } catch (e) {
    return "";
  }
}

// 自动槽位：手动指定 > 已学到的 memberId 匹配 > token 完全相等 > 第一个空槽 > 覆盖最旧
function resolveSlot(token, identity) {
  var manual = getManualSlot();
  if (manual) return manual;

  var i, t, id;
  for (i = 1; i <= MAX_SLOTS; i++) {
    t = getToken(i);
    if (!t) continue;
    id = $persistentStore.read(MEMBER_PREFIX + i) || identityOf(t);
    if (identity && id && String(id) === String(identity)) return i;
  }

  for (i = 1; i <= MAX_SLOTS; i++) {
    if (getToken(i) === token) return i;
  }

  for (i = 1; i <= MAX_SLOTS; i++) {
    if (!getToken(i)) return i;
  }

  var oldest = 1;
  var oldestTs = Infinity;
  for (i = 1; i <= MAX_SLOTS; i++) {
    var ts = Number($persistentStore.read(SEEN_PREFIX + i)) || 0;
    if (ts < oldestTs) {
      oldestTs = ts;
      oldest = i;
    }
  }
  return oldest;
}

function mask(t) {
  if (!t) return "(空)";
  return t.length <= 10 ? t : t.substring(0, 8) + "****" + t.substring(t.length - 4);
}

function extractUserToken(headers) {
  var cookie = "";
  for (var k in headers) {
    if (k.toLowerCase() === "cookie") { cookie = headers[k]; break; }
  }
  if (cookie) {
    var m = /(?:^|;\s*)userToken=([^;]+)/i.exec(cookie);
    if (m) return m[1].trim();
  }
  for (var k2 in headers) {
    var lk = k2.toLowerCase();
    if (lk === "user-token" || lk === "usertoken") {
      var v = headers[k2];
      if (Object.prototype.toString.call(v) === "[object Array]") v = v[0];
      return String(v).trim();
    }
  }
  return "";
}

(function () {
  var headers = $request.headers || {};
  var token = extractUserToken(headers);
  console.log("[华住抓取] url=" + ($request.url || "") + " 提取到token=" + mask(token));
  if (!token) { $done({}); return; }

  var identity = identityOf(token);
  var slot = resolveSlot(token, identity);
  var oldToken = getToken(slot);
  var storedLabel = oldToken === token ? ($persistentStore.read(LABEL_PREFIX + slot) || "") : "";
  var label = storedLabel || (identity ? ("memberId=" + identity) : "未识别身份");

  $persistentStore.write(token, TOKEN_PREFIX + slot);
  if (identity) $persistentStore.write(identity, MEMBER_PREFIX + slot);
  else if (oldToken !== token) $persistentStore.write("", MEMBER_PREFIX + slot);
  $persistentStore.write(label, LABEL_PREFIX + slot);
  $persistentStore.write(String(Date.now()), SEEN_PREFIX + slot);

  if (oldToken === token) {
    console.log("[华住] 账号" + slot + " token 未变化（" + label + "）");
  } else {
    console.log("[华住] 账号" + slot + " token 已更新（" + label + "）");
    var tail = identity ? "，已识别 memberId" : "；不透明 token 无法在抓取时识别账号";
    $notification.post("华住会 账号" + slot, "Token 已更新", label + "，已写入槽位 " + slot + tail);
  }

  $done({});
})();
