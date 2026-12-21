/**
 * i百联 - 凭证自动抓取（手动槽位）
 *
 * 功能：拦截 mh5.bl.com/h5_gateway/ 请求，提取 membertoken + devicekey + sm-deviceid
 *       组合为 JSON 凭证写入槽位。
 *       - membertoken 是非 JWT 的 64 位 hex，实测无法区分账号，
 *         因此不做自动落槽/自动识别，只写入 BoxJS「抓取槽位」手动指定的账号，
 *         并直接覆盖该槽位已有的凭证。
 *       - 抓取其它账号前，先在 BoxJS 把「抓取槽位」改到目标账号再操作。
 *       - 凭证失效后重新打开 App 积分页即可刷新。
 *
 * BoxJS 槽位：IBL_CAPTURE_SLOT = 1/2/3，默认 1。
 *
 * Loon [Script] 配置：
 * http-request ^https?:\/\/mh5\.bl\.com\/h5_gateway\/ script-path=ibailian_gettoken.js, tag=i百联Token抓取, requires-body=false, timeout=10, enabled=true
 *
 * Loon [MITM]：
 * hostname = mh5.bl.com
 */
var SLOT_KEY = "IBL_CAPTURE_SLOT";
var CREDS_PREFIX = "IBL_Creds_";

function getSlot() {
  var s = $persistentStore.read(SLOT_KEY);
  return s && /^[1-3]$/.test(s) ? parseInt(s, 10) : 1;
}
function getCreds(slot) { return $persistentStore.read(CREDS_PREFIX + slot) || ""; }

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
  var slot = getSlot();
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

  if (!ok) {
    $notification.post("i百联 账号" + slot, "凭证保存失败", "写入 persistentStore 失败");
  } else if (oldToken !== token) {
    $notification.post("i百联 账号" + slot, "Token 已更新",
      mask(token) + "，已覆盖写入槽位 " + slot);
  } else {
    console.log("[i百联] 账号" + slot + " membertoken 未变化，仅更新设备信息");
  }

  $done({});
})();
