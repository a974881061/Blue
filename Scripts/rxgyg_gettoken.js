/**
 * 徐汇日月光 - Token 自动抓取（自动槽位）
 *
 * 功能：拦截 asem.cjtzn.com/api/ 请求，提取 token header 并自动匹配账号槽位。
 *       Token 为 JWT，优先用 jti/memberId 识别账号；识别不到时按
 *       token 完全相同 -> 第一个空槽 -> 覆盖最旧 兜底。
 *       Token 相同时静默跳过，不同时更新并通知。
 *
 * Loon [Script] 配置：
 * http-request ^https://asemp\.cjtzn\.com/api/ script-path=rxgyg_gettoken.js, tag=日月光Token抓取, requires-body=false, timeout=10, enabled=true
 *
 * Loon [MITM]：
 * hostname = asem.cjtzn.com
 */

var SLOT_KEY = "RXGYG_CAPTURE_SLOT";
var TOKEN_PREFIX = "RXGYG_Token_";
var MEMBER_PREFIX = "RXGYG_MEMBER_ID_";
var SEEN_PREFIX = "RXGYG_SLOT_SEEN_";
var MAX_SLOTS = 3;

function getManualSlot() {
  var s = $persistentStore.read(SLOT_KEY);
  return s && /^[1-3]$/.test(s) ? parseInt(s, 10) : 0;
}
function getToken(slot) { return $persistentStore.read(TOKEN_PREFIX + slot) || ""; }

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

// 自动槽位：手动指定 > memberId 匹配 > token 完全相等 > 第一个空槽 > 覆盖最旧
function resolveSlot(token, memberId) {
  var manual = getManualSlot();
  if (manual) return manual;

  var i, t, id;
  for (i = 1; i <= MAX_SLOTS; i++) {
    t = getToken(i);
    if (!t) continue;
    id = $persistentStore.read(MEMBER_PREFIX + i) || identityOf(t);
    if (memberId && id && String(id) === String(memberId)) return i;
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
  return t.length <= 16 ? t : t.substring(0, 10) + "****" + t.substring(t.length - 4);
}

function labelOf(payload, token, memberId) {
  var p = payload || {};
  var phone = p.mobile || p.phone || "";
  if (phone && String(phone).length >= 4) return "尾号" + String(phone).slice(-4);
  var nick = p.nickName || p.nickname || p.name || "";
  if (nick) return String(nick);
  return memberId ? ("memberId=" + memberId) : ("token " + mask(token));
}

function getHeader(headers, name) {
  var target = name.toLowerCase();
  for (var k in headers) {
    if (k.toLowerCase() === target) return headers[k];
  }
  return "";
}

(function () {
  var headers = $request.headers || {};
  var token = String(getHeader(headers, "token") || "").trim();
  if (!token) { $done({}); return; }

  var payload = parseJwtPayload(token);
  var memberId = identityOf(token);
  var slot = resolveSlot(token, memberId);
  var oldToken = getToken(slot);
  var label = labelOf(payload, token, memberId);

  $persistentStore.write(token, TOKEN_PREFIX + slot);
  if (memberId) $persistentStore.write(memberId, MEMBER_PREFIX + slot);
  else $persistentStore.write("", MEMBER_PREFIX + slot);
  $persistentStore.write(String(Date.now()), SEEN_PREFIX + slot);

  if (oldToken === token) {
    console.log("[日月光] 账号" + slot + " token 未变化（" + label + "）");
  } else {
    console.log("[日月光] 账号" + slot + " token 已更新（" + label + "）");
    var tail = memberId ? "，可运行签到" : "；未识别会员ID，签到可能无法运行";
    $notification.post("徐汇日月光 账号" + slot, "Token 已更新", label + "，已写入槽位 " + slot + tail);
  }

  $done({});
})();
