package cn.baili.mobile;

import java.util.Locale;
import org.json.JSONException;
import org.json.JSONObject;

final class OrangeUsage {
    static final String BASE = "https://api.orange30.top/v1";

    static ClientProblem failure(int status) {
        if (status == 401 || status == 403)
            return new ClientProblem("橘子拒绝查询，请检查聊天密钥和查询权限。");
        if (status == 429) return new ClientProblem("橘子账单查询受限，请稍后再试。");
        return new ClientProblem("橘子账单查询失败（" + status + "），请稍后重试。");
    }

    private static Object amount(Object value) {
        if (!(value instanceof Number || value instanceof String)) return JSONObject.NULL;
        try {
            double n = Double.parseDouble(value.toString().trim());
            if (Double.isFinite(n)) return n;
        } catch (NumberFormatException ignored) {}
        return JSONObject.NULL;
    }

    static JSONObject summary(JSONObject data) throws JSONException, ClientProblem {
        if (!data.optBoolean("isValid", true)) throw new ClientProblem("橘子未确认密钥有效，请检查聊天设置。");
        JSONObject quota = data.optJSONObject("quota");
        boolean limited = quota != null && !quota.isNull("remaining");
        Object balance = amount(limited ? quota.opt("remaining")
                : data.isNull("balance") ? data.opt("remaining") : data.opt("balance"));
        JSONObject usage = data.optJSONObject("usage");
        JSONObject daily = usage == null ? null : usage.optJSONObject("today");
        Object today = amount(daily == null ? null : daily.opt("actual_cost"));
        if (balance == JSONObject.NULL && today == JSONObject.NULL)
            throw new ClientProblem("橘子未返回余额或今日实扣。");
        String unit = quota != null && !quota.isNull("unit") ? quota.optString("unit")
                : data.isNull("unit") ? "USD" : data.optString("unit");
        unit = unit.trim().toUpperCase(Locale.ROOT);
        return new JSONObject().put("balance", balance).put("today", today)
                .put("currency", unit.matches("[A-Z]{3}") ? unit : "").put("limited", limited);
    }
}
