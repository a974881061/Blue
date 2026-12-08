/**
 * 中庚漫游城 - Token(JWT) 抓取（多账号）
 *
 * 依据 HAR 抓包实证：
 *   域名 shmyc.cjtzn.com，鉴权 = 请求头 token: <JWT>
 *   JWT payload: {"iss":"auth0","exp":...,"iat":...,"jti":"141326164"}  → jti 即 memberId
 *   校验接口 POST /api/user/memberSign/findMemberSign
 *        body {"currentMemberId":41,"projectId":41,"memberId":141326164}
 *        → resCode 0 表示 token 有效
 *
 * 设计：
 *   - 多账号通过 BoxJS 的「抓取槽位（账号）」（key: ZG_CAPTURE_SLOT，值 1/2/3）选择，互不覆盖。
 *   - 拦截 shmyc.cjtzn.com/api/ 任意请求，从 token 请求头取 JWT，并从请求体补齐 memberId/openid 等上下文。
 *   - 拿到新 token 后先调 findMemberSign 验证，只有 resCode=0 才写入，避免无效 token 覆盖有效 token。
 *   - token 与已存值一致 → 静默，不弹通知。
 *   - 防递归：本脚本自身请求带 X-Zg-Internal 头，检测到直接放行。
 */

var SLOT_KEY = "ZG_CAPTURE_SLOT";
var TOKEN_PREFIX = "ZG_TOKEN_";
var MEMBER_PREFIX = "ZG_MEMBER_ID_";
var PROJECT_PREFIX = "ZG_PROJECT_ID_";
var CURMEMBER_PREFIX = "ZG_CURRENT_MEMBER_ID_";
var RESULT_PREFIX = "ZG_LAST_RESULT_";
var API = "https://shmyc.cjtzn.com";

var UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 27_2_1 like Mac OS X) AppleWebKit/605.1.15 " +
  "(KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.81(0x18005125) NetType/WIFI Language/zh_CN";
var REFERER = "https://servicewechat.com/wxbe4c21ee6341319f/24/page-frame.html";

function getSlot() {
  var s = $persistentStore.read(SLOT_KEY);
  return s && /^[1-9]$/.test(s) ? parseInt(s, 10) : 1;
}
function getToken(slot) { return $persistentStore.read(TOKEN_PREFIX + slot) || ""; }

function mask(t) {
  if (!t) return "(空)";
  return t.length <= 12 ? t : t.substring(0, 8) + "****" + t.substring(t.length - 4);
}

function getHeader(headers, name) {
  var target = name.toLowerCase();
  for (var k in headers) {
    if (k.toLowerCase() === target) return headers[k];
  }
  return "";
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

function postJson(path, token, obj, retry, cb) {
  var body = JSON.stringify(obj);
  $httpClient.post(
    {
      url: API + path,
      headers: {
        "X-Zg-Internal": "1",
        token: token,
        "Content-Type": "application/json",
        "User-Agent": UA,
        Referer: REFERER,
        Accept: "*/*",
      },
      body: body,
      timeout: 15000,
    },
    function (err, resp, data) {
      if (err) {
        if (retry > 0) {
          setTimeout(function () { postJson(path, token, obj, retry - 1, cb); }, 2000);
          return;
        }
        cb(null, String(err));
        return;
      }
      var parsed = null;
      try { parsed = JSON.parse(data); } catch (e) {}
      cb(parsed, null);
    }
  );
}

function main() {
  var headers = $request.headers || {};

  // 防递归：本脚本自身发出的请求直接放行
  if (getHeader(headers, "X-Zg-Internal")) { $done({}); return; }

  var token = getHeader(headers, "token");
  console.log("[中庚抓取] url=" + ($request.url || "") + " token=" + mask(token));
  if (!token) { $done({}); return; }

  var payload = parseJwt(token);
  var memberId = "";
  var expired = false;
  if (payload) {
    memberId = payload.jti ? String(payload.jti) : "";
    if (payload.exp && Number(payload.exp) * 1000 < Date.now()) expired = true;
  }
  if (expired) {
    console.log("[中庚抓取] JWT 已过期，忽略");
    $done({});
    return;
  }

  // 从请求体补齐上下文（不同接口字段不同，取到就用）
  var projectId = "";
  var currentMemberId = "";
  var bodyMemberId = "";
  var openid = "";
  if ($request.body) {
    try {
      var b = JSON.parse($request.body);
      if (b.projectId != null) projectId = String(b.projectId);
      if (b.currentMemberId != null) currentMemberId = String(b.currentMemberId);
      if (b.memberId != null) bodyMemberId = String(b.memberId);
      if (b.openid) openid = String(b.openid);
    } catch (e) {}
  }
  if (!memberId && bodyMemberId) memberId = bodyMemberId;

  var slot = getSlot();
  var oldToken = getToken(slot);

  // 与已存 token 一致 → 静默，但补齐可能缺失的上下文
  if (oldToken === token) {
    if (memberId && !$persistentStore.read(MEMBER_PREFIX + slot)) $persistentStore.write(memberId, MEMBER_PREFIX + slot);
    if (projectId && !$persistentStore.read(PROJECT_PREFIX + slot)) $persistentStore.write(projectId, PROJECT_PREFIX + slot);
    if (currentMemberId && !$persistentStore.read(CURMEMBER_PREFIX + slot)) $persistentStore.write(currentMemberId, CURMEMBER_PREFIX + slot);
    $done({});
    return;
  }

  if (!memberId) {
    console.log("[中庚抓取] 未能解析出 memberId，忽略");
    $done({});
    return;
  }

  var pid = projectId || "41";
  var cmid = currentMemberId || "41";

  // 验证 token：findMemberSign 返回 resCode=0 才算有效
  postJson("/api/user/memberSign/findMemberSign", token, {
    currentMemberId: Number(cmid),
    projectId: Number(pid),
    memberId: Number(memberId),
  }, 1, function (json, err) {
    if (err) {
      console.log("[中庚抓取] 验证请求失败: " + err + "（不覆盖已有 token）");
      $done({});
      return;
    }
    if (json && json.resCode === 0) {
      $persistentStore.write(token, TOKEN_PREFIX + slot);
      $persistentStore.write(memberId, MEMBER_PREFIX + slot);
      $persistentStore.write(pid, PROJECT_PREFIX + slot);
      $persistentStore.write(cmid, CURMEMBER_PREFIX + slot);
      if (openid) $persistentStore.write(openid, "ZG_OPENID_" + slot);
      console.log("[中庚] 账号" + slot + " token 验证通过并已更新（memberId=" + memberId + "）");
      $notification.post("中庚漫游城 账号" + slot, "Token 已更新", "会员ID " + memberId + "，可运行签到");
    } else {
      console.log("[中庚] 账号" + slot + " 抓到的 token 无效，已忽略（resCode=" +
        (json ? json.resCode : "?") + " " + (json ? json.resMsg : "") + "）");
    }
    $done({});
  });
}

main();
