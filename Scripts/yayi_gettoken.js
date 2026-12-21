/**
 * 亚一金店 - Token/身份自动抓取（自动槽位）
 *
 * 方式：拦截 showMemberInfo.do 的响应（http-response），
 *       从 $request Cookie 取 JSESSIONID，从 $response.body 取
 *       data.memberId / data.mobile / data.memberName，
 *       按 memberId 自动匹配 YAYI_TOKEN_1/2/3；识别不到时按
 *       token 完全相同 -> 第一个空槽 -> 覆盖最旧 兜底。
 *
 * 说明：不再在 request 阶段发 $httpClient 校验请求，避免挂起小程序；
 *       脚本自身 cron 发出的 showMemberInfo 请求带 X-Yayi-Internal，直接跳过。
 *
 * Loon [Script] 配置：
 * http-response ^https?:\/\/www\.popcentury\.cn\/scrm-rz-minip-yi\/memberController\/showMemberInfo\.do script-path=yayi_gettoken.js, tag=亚一Token抓取, requires-body=true, timeout=10, enabled=true
 *
 * Loon [MITM]：
 * hostname = www.popcentury.cn
 */

var SLOT_KEY = "YAYI_CAPTURE_SLOT";
var TOKEN_PREFIX = "YAYI_TOKEN_";
var MEMBER_PREFIX = "YAYI_MEMBER_ID_";
var LABEL_PREFIX = "YAYI_LABEL_";
var SEEN_PREFIX = "YAYI_SLOT_SEEN_";
var MAX_SLOTS = 3;

function getManualSlot() {
  var s = $persistentStore.read(SLOT_KEY);
  return s && /^[1-3]$/.test(s) ? parseInt(s, 10) : 0;
}
function getToken(slot) { return $persistentStore.read(TOKEN_PREFIX + slot) || ""; }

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

function extractJsessid(cookieHeader) {
  if (!cookieHeader) return "";
  var m = /(?:^|;\s*)JSESSIONID=([^;]+)/i.exec(cookieHeader);
  return m ? m[1].trim() : "";
}

// 自动槽位：手动指定 > memberId 匹配 > token 完全相等 > 第一个空槽 > 覆盖最旧
function resolveSlot(token, memberId) {
  var manual = getManualSlot();
  if (manual) return manual;

  var i;
  for (i = 1; i <= MAX_SLOTS; i++) {
    var id = $persistentStore.read(MEMBER_PREFIX + i);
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

function labelOf(data, memberId) {
  var mobile = String(data.mobile || data.phone || "");
  if (mobile.length >= 4) return "尾号" + mobile.slice(-4);
  var name = data.memberName || data.nickName || data.nickname || "";
  if (name) return String(name);
  return memberId ? ("memberId=" + memberId) : "未识别";
}

(function () {
  var headers = $request.headers || {};

  // 签到脚本自己发的 showMemberInfo 请求，跳过，避免干扰 cron
  if (getHeader(headers, "X-Yayi-Internal")) { $done({}); return; }

  var token = extractJsessid(getHeader(headers, "cookie"));
  if (!token) { $done({}); return; }

  var json = null;
  try { json = JSON.parse($response.body || ""); } catch (e) {}
  if (!json || String(json.code) !== "200" || !json.data) {
    $done({});
    return;
  }

  var memberId = json.data.memberId != null ? String(json.data.memberId) : "";
  var slot = resolveSlot(token, memberId);
  var oldToken = getToken(slot);
  var oldMemberId = $persistentStore.read(MEMBER_PREFIX + slot) || "";
  var label = memberId ? labelOf(json.data, memberId)
    : (oldToken === token && $persistentStore.read(LABEL_PREFIX + slot)
      ? $persistentStore.read(LABEL_PREFIX + slot) : "未识别");

  $persistentStore.write(token, TOKEN_PREFIX + slot);
  if (memberId) $persistentStore.write(memberId, MEMBER_PREFIX + slot);
  else if (oldToken !== token) $persistentStore.write("", MEMBER_PREFIX + slot);
  else if (oldMemberId) $persistentStore.write(oldMemberId, MEMBER_PREFIX + slot);
  $persistentStore.write(label, LABEL_PREFIX + slot);
  $persistentStore.write(String(Date.now()), SEEN_PREFIX + slot);

  if (oldToken === token) {
    console.log("[亚一] 账号" + slot + " token 未变化（" + label + "）");
  } else {
    console.log("[亚一] 账号" + slot + " token 已更新（" + label + "）");
    var tail = memberId ? "，可运行签到" : "；未识别 memberId，签到可用但无法自动区分账号";
    $notification.post("亚一金店 账号" + slot, "Token 已更新", label + "，已写入槽位 " + slot + tail);
  }

  $done({});
})();
