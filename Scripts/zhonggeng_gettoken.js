/**
 * 中庚漫游城 - Token(JWT) 抓取（多账号，无感版）
 *
 * 依据 HAR 抓包实证：
 *   域名 shmyc.cjtzn.com，鉴权 = 请求头 token: <JWT>
 *   JWT payload: {"iss":"auth0","exp":...,"iat":...,"jti":"141326164"}  → jti 即 memberId
 *   签到页加载状态 POST /api/user/memberSign/findMemberSign
 *        body {"currentMemberId":41,"projectId":41,"memberId":141326164}
 *
 * 设计：
 *   - 多账号通过 BoxJS 的「抓取槽位（账号）」（key: ZG_CAPTURE_SLOT，值 1/2/3）选择，互不覆盖。
 *   - 只拦截签到页的 findMemberSign：该请求同时带 token 头和 memberId/projectId 上下文，
 *     不会命中用户信息等其它接口，避免 requires-body 缓冲整个小程序的 API 请求。
 *   - 读到 token 后同步写入并立即 $done({})，不再额外发校验请求；原请求零等待放行。
 *   - token 与已存值一致 → 静默，不弹通知。
 */

var SLOT_KEY = "ZG_CAPTURE_SLOT";
var TOKEN_PREFIX = "ZG_TOKEN_";
var MEMBER_PREFIX = "ZG_MEMBER_ID_";
var PROJECT_PREFIX = "ZG_PROJECT_ID_";
var CURMEMBER_PREFIX = "ZG_CURRENT_MEMBER_ID_";
var OPENID_PREFIX = "ZG_OPENID_";
var TARGET_PATH = "/api/user/memberSign/findMemberSign";

function getSlot() {
  var s = $persistentStore.read(SLOT_KEY);
  return s && /^[1-3]$/.test(s) ? parseInt(s, 10) : 1;
}
function getToken(slot) { return $persistentStore.read(TOKEN_PREFIX + slot) || ""; }

function mask(t) {
  if (!t) return "(空)";
  return t.length <= 12 ? t : t.substring(0, 8) + "****" + t.substring(t.length - 4);
}

function getHeader(headers, name) {
  var target = name.toLowerCase();
  for (var k in headers) {
    if (k.toLowerCase() === target) {
      var v = headers[k];
      if (Object.prototype.toString.call(v) === "[object Array]") v = v[0];
      return v == null ? "" : String(v);
    }
  }
  return "";
}

// 兼容 token / accessToken / Authorization: Bearer 几种常见写法
function extractToken(headers) {
  var token = getHeader(headers, "token") || getHeader(headers, "accessToken") || getHeader(headers, "access-token");
  if (!token) {
    var auth = getHeader(headers, "authorization");
    if (auth) token = auth.replace(/^Bearer\s+/i, "");
  }
  return String(token || "").trim();
}

// base64url 解码（不依赖 atob）
var B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function b64urlDecode(str) {
  if (!str) return "";
  var s = String(str).replace(/-/g, "+").replace(/_/g, "/").replace(/[^A-Za-z0-9+/]/g, "");
  var out = "";
  var buf = 0, bits = 0;
  for (var i = 0; i < s.length; i++) {
    var v = B64.indexOf(s.charAt(i));
    if (v < 0) continue;
    buf = (buf << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out += String.fromCharCode((buf >> bits) & 0xff);
    }
  }
  return out;
}

// 解析 JWT payload，取 jti(memberId) 与 exp
function parseJwt(token) {
  var parts = String(token).split(".");
  if (parts.length < 2) return null;
  try {
    var json = b64urlDecode(parts[1]);
    // 处理 UTF-8 中文（一般 payload 无中文，这里做基本兼容）
    try { json = decodeURIComponent(escape(json)); } catch (e) {}
    return JSON.parse(json);
  } catch (e) {
    return null;
  }
}

function main() {
  var headers = $request.headers || {};
  var url = String($request.url || "");

  // 规则已收窄，这里再做一次保护，避免误命中其它接口
  if (url.indexOf(TARGET_PATH) < 0) { $done({}); return; }

  var token = extractToken(headers);
  console.log("[中庚抓取] url=" + url + " token=" + mask(token));
  if (!token) { $done({}); return; }

  var payload = parseJwt(token);
  if (payload && payload.exp && Number(payload.exp) * 1000 < Date.now()) {
    console.log("[中庚抓取] JWT 已过期，忽略");
    $done({});
    return;
  }

  var body = {};
  if ($request.body) {
    try { body = JSON.parse($request.body) || {}; } catch (e) {}
  }

  var memberId = "";
  if (payload && payload.jti) memberId = String(payload.jti);
  else if (payload && payload.memberId) memberId = String(payload.memberId);
  else if (body.memberId != null) memberId = String(body.memberId);

  if (!memberId) {
    console.log("[中庚抓取] 未能解析出 memberId，忽略");
    $done({});
    return;
  }

  var projectId = body.projectId != null ? String(body.projectId) : "41";
  var currentMemberId = body.currentMemberId != null ? String(body.currentMemberId) : "41";
  var slot = getSlot();
  var oldToken = getToken(slot);

  // 先落库，再立即放行原请求：不做二次校验请求，避免挂起小程序
  $persistentStore.write(token, TOKEN_PREFIX + slot);
  $persistentStore.write(memberId, MEMBER_PREFIX + slot);
  $persistentStore.write(projectId, PROJECT_PREFIX + slot);
  $persistentStore.write(currentMemberId, CURMEMBER_PREFIX + slot);
  if (body.openid) $persistentStore.write(String(body.openid), OPENID_PREFIX + slot);

  if (oldToken === token) {
    console.log("[中庚] 账号" + slot + " token 未变化（memberId=" + memberId + "）");
  } else {
    console.log("[中庚] 账号" + slot + " token 已更新（memberId=" + memberId + "）");
    $notification.post("中庚漫游城 账号" + slot, "Token 已更新", "会员ID " + memberId + "，可运行签到");
  }

  $done({});
}

main();
