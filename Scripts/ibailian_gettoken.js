/**
 * i百联 - 凭证自动抓取（半自动槽位）
 *
 * 功能：拦截 mh5.bl.com/h5_gateway/ 请求，提取 membertoken + devicekey + sm-deviceid
 *       组合为 JSON 凭证写入槽位。
 *       - membertoken 是非 JWT 的 64 位 hex，无法识别账号；
 *         因此按 membertoken 完全相同 -> 第一个空槽 -> 覆盖最旧 兜底。
 *       - 同一槽位 membertoken 不变时静默更新 devicekey/sm-deviceid。
 *       - 凭证失效后重新打开 App 积分页即可刷新。
 *
 * BoxJS 槽位：IBL_CAPTURE_SLOT = auto/1/2/3，默认 auto。
 *
 * Loon [Script] 配置：
 * http-request ^https?:\/\/mh5\.bl\.com\/h5_gateway\/ script-path=ibailian_gettoken.js, tag=i百联Token抓取, requires-body=false, timeout=10, enabled=true
 *
 * Loon [MITM]：
 * hostname = mh5.bl.com
 */
var SLOT_KEY = "IBL_CAPTURE_SLOT";
var CREDS_PREFIX = "IBL_Creds_";
var SEEN_PREFIX = "IBL_SLOT_SEEN_";
var MAX_SLOTS = 3;

function getManualSlot() {
  var s = $persistentStore.read(SLOT_KEY);
  return s && /^[1-3]$/.test(s) ? parseInt(s, 10) : 0;
}
function getCreds(slot) { return $persistentStore.read(CREDS_PREFIX + slot) || ""; }

function getMemberToken(slot) {
  var saved = getCreds(slot);
  if (!saved) return "";
  try {
    return JSON.parse(saved).membertoken || "";
  } catch (e) {
    return "";
  }
}

function resolveSlot(token) {
  var manual = getManualSlot();
  if (manual) return manual;

  var i;
  for (i = 1; i <= MAX_SLOTS; i++) {
    if (getMemberToken(i) === token) return i;
  }
  for (i = 1; i <= MAX_SLOTS; i++) {
    if (!getCreds(i)) return i;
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
  return t.length <= 20 ? t : t.substring(0, 16) + "..." + t.substring(t.length - 4);
}

(function () {
  var headers = $request.headers || {};

  // HTTP headers 大小写不固定，遍历查找
  function getHeader(name) {
    var lower = name.toLowerCase();
    for (var key in headers) {
      if (key.toLowerCase() === lower) return headers[key];
    }
    return null;
  }

  var token = getHeader("membertoken");
  if (!token) {
    $done({});
    return;
  }

  var newCreds = {
    membertoken: token,
    devicekey: getHeader("devicekey") || "",
    smDeviceid: getHeader("sm-deviceid") || ""
  };

  var newStr = JSON.stringify(newCreds);
  var slot = resolveSlot(token);
  var saved = getCreds(slot);

  var oldToken = "";
  if (saved) {
    try {
      oldToken = JSON.parse(saved).membertoken || "";
    } catch (e) {
      oldToken = "";
    }
  }

  var ok = $persistentStore.write(newStr, CREDS_PREFIX + slot);
  $persistentStore.write(String(Date.now()), SEEN_PREFIX + slot);

  if (!ok) {
    $notification.post("i百联 账号" + slot, "凭证保存失败", "写入 persistentStore 失败");
  } else if (oldToken !== token) {
    $notification.post("i百联 账号" + slot, "Token 已更新",
      mask(token) + "，已写入槽位 " + slot + "；不透明 token 无法真正区分账号");
  } else {
    console.log("[i百联] 账号" + slot + " membertoken 未变化，仅更新设备信息");
  }

  $done({});
})();
