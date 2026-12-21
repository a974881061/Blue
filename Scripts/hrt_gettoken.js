/**
 * 华润通 - 签到凭证自动抓取（半自动槽位）
 *
 * 功能：拦截 saveQuestionSignin 请求，提取加密请求体作为签到凭证。
 *       华润通签到 API 使用全加密 body，无法提取独立 token，也无法从 body
 *       解出账号身份；因此按 body 完全相同 -> 第一个空槽 -> 覆盖最旧 兜底。
 *
 * BoxJS 槽位：HRT_CAPTURE_SLOT = auto/1/2/3，默认 auto。
 *
 * Loon [Script] 配置：
 * http-request ^https://mid\.huaruntong\.cn/api/points/saveQuestionSignin$ script-path=hrt_gettoken.js, tag=华润通凭证抓取, requires-body=true, timeout=10, enabled=true
 *
 * Loon [MITM]：
 * hostname = mid.huaruntong.cn
 */

var SLOT_KEY = "HRT_CAPTURE_SLOT";
var BODY_PREFIX = "HRT_Body_";
var SEEN_PREFIX = "HRT_SLOT_SEEN_";
var MAX_SLOTS = 3;

function getManualSlot() {
  var s = $persistentStore.read(SLOT_KEY);
  return s && /^[1-3]$/.test(s) ? parseInt(s, 10) : 0;
}
function getBody(slot) { return $persistentStore.read(BODY_PREFIX + slot) || ""; }

function resolveSlot(body) {
  var manual = getManualSlot();
  if (manual) return manual;

  var i;
  for (i = 1; i <= MAX_SLOTS; i++) {
    if (getBody(i) === body) return i;
  }
  for (i = 1; i <= MAX_SLOTS; i++) {
    if (!getBody(i)) return i;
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

(function () {
  // 只处理 POST 请求
  if (String($request.method || "").toUpperCase() !== "POST") {
    $done({});
    return;
  }

  var body = $request.body;
  if (!body) {
    $done({});
    return;
  }

  var slot = resolveSlot(body);
  var oldBody = getBody(slot);

  $persistentStore.write(body, BODY_PREFIX + slot);
  $persistentStore.write(String(Date.now()), SEEN_PREFIX + slot);

  if (oldBody === body) {
    console.log("[华润通] 账号" + slot + " 凭证未变化");
  } else {
    console.log("[华润通] 账号" + slot + " 凭证已更新");
    $notification.post("华润通 账号" + slot, "签到凭证已更新",
      "已写入槽位 " + slot + "；加密凭证无法识别账号，全满时可能覆盖最旧账号");
  }

  $done({});
})();
