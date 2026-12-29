package cn.baili.mobile;

import java.util.Currency;
import java.util.Locale;
import org.json.JSONException;
import org.json.JSONObject;

/** Normalize provider-reported totals. Cached and reasoning counts are subsets, not additions. */
final class Usage {
    private final JSONObject values = new JSONObject();

    private void tokens(JSONObject raw, String key, String field) throws JSONException {
        if (raw == null || !(raw.opt(field) instanceof Number)) return;
        double n = raw.optDouble(field);
        if (n >= 0 && n <= 9007199254740991L && n == Math.rint(n)) values.put(key, (long)n);
    }

    private void cost(JSONObject source) throws JSONException {
        Object amount = source.opt("cost");
        String unit = source.optString("currency", "");
        if (amount instanceof JSONObject) {
            JSONObject bill = (JSONObject)amount;
            amount = bill.opt("amount");
            unit = bill.optString("currency", unit);
        } else if (source.isNull("cost") && source.has("cost_usd")) {
            amount = source.opt("cost_usd");
            unit = "USD";
        }
        if (!(amount instanceof Number) || !unit.matches("[a-zA-Z]{3}")) return;
        double n = ((Number)amount).doubleValue();
        if (n < 0 || !Double.isFinite(n)) return;
        unit = unit.toUpperCase(Locale.ROOT);
        try {
            if (Currency.getInstance(unit).getDefaultFractionDigits() < 0) return;
        } catch (IllegalArgumentException unknown) { return; }
        values.put("cost", n).put("currency", unit);
    }

    void model(JSONObject response) throws JSONException {
        if (!(response.opt("model") instanceof String)) return;
        String model = response.optString("model").trim();
        if (!model.isEmpty() && model.length() <= 256) values.put("model", model);
    }

    void accept(JSONObject response) throws JSONException {
        model(response);
        cost(response);
        JSONObject raw = response.optJSONObject("usage");
        if (raw == null) return;
        // A terminal snapshot may repeat an earlier one. Never sum stream events.
        tokens(raw, "input", "prompt_tokens");
        tokens(raw, "input", "input_tokens");
        tokens(raw, "output", "completion_tokens");
        tokens(raw, "output", "output_tokens");
        tokens(raw, "total", "total_tokens");
        tokens(raw, "cached", "prompt_cache_hit_tokens");
        tokens(raw, "cached", "cached_tokens");
        tokens(raw.optJSONObject("prompt_tokens_details"), "cached", "cached_tokens");
        tokens(raw.optJSONObject("input_tokens_details"), "cached", "cached_tokens");
        tokens(raw, "reasoning", "reasoning_tokens");
        tokens(raw.optJSONObject("completion_tokens_details"), "reasoning", "reasoning_tokens");
        tokens(raw.optJSONObject("output_tokens_details"), "reasoning", "reasoning_tokens");
        cost(raw);
    }

    boolean hasTokens() {
        return values.has("input") || values.has("output") || values.has("total");
    }

    JSONObject attach(JSONObject result) throws JSONException {
        if (values.length() != 0) result.put("usage", values);
        return result;
    }
}
