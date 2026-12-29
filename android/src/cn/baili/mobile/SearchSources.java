package cn.baili.mobile;

import java.net.URI;
import java.util.LinkedHashMap;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;

/** Only structured search records and URL citations count as evidence of a search. */
final class SearchSources {
    private static final int LIMIT = 12;
    private final Map<URI,String> citations = new LinkedHashMap<>();
    private final Map<URI,String> consulted = new LinkedHashMap<>();
    private boolean completed;

    static URI webUrl(String url) {
        if (url == null || url.isEmpty() || url.length() > 8192) return null;
        try {
            URI uri = new URI(url);
            if (!"https".equalsIgnoreCase(uri.getScheme()) && !"http".equalsIgnoreCase(uri.getScheme()))
                return null;
            if (uri.getHost() == null || uri.getRawUserInfo() != null
                    || uri.getPort() == 0 || uri.getPort() > 65535) return null;
            return uri;
        } catch (java.net.URISyntaxException invalid) { return null; }
    }

    private void add(JSONObject source, boolean citation) {
        if (source == null) return;
        JSONObject nested = source.optJSONObject("url_citation");
        if (citation && nested == null && !"url_citation".equals(source.optString("type"))) return;
        if (nested != null) source = nested;
        if (!(source.opt("url") instanceof String)) return;
        URI uri = webUrl(source.optString("url"));
        if (uri == null) return;
        Map<URI,String> list = citation ? citations : consulted;
        String existing = list.get(uri);
        if (existing != null && !existing.isEmpty() || existing == null && list.size() >= LIMIT) return;
        String title = source.opt("title") instanceof String ? source.optString("title").trim() : "";
        if (title.length() > 300) title = title.substring(0, Character.isHighSurrogate(title.charAt(299)) ? 299 : 300);
        list.put(uri, title);
    }

    private void annotations(JSONObject part) {
        if (part == null) return;
        JSONArray list = part.optJSONArray("annotations");
        if (list != null) for (int i=0; i<list.length(); i++) add(list.optJSONObject(i), true);
    }

    private void content(JSONArray parts) {
        if (parts == null) return;
        for (int i=0; i<parts.length(); i++) {
            JSONObject part = parts.optJSONObject(i);
            if (part != null && "output_text".equals(part.optString("type"))) annotations(part);
        }
    }

    private void search(JSONObject call) {
        completed = true;
        JSONObject action = call.optJSONObject("action");
        JSONArray sources = action == null ? null : action.optJSONArray("sources");
        if (sources != null) for (int i=0; i<sources.length(); i++) add(sources.optJSONObject(i), false);
    }

    private void item(JSONObject item) {
        if (item == null) return;
        String type = item.optString("type");
        if ("web_search_call".equals(type) && "completed".equals(item.optString("status"))) search(item);
        else if ("message".equals(type)) content(item.optJSONArray("content"));
        else if ("output_text".equals(type)) annotations(item);
    }

    void accept(JSONObject msg) {
        String type = msg.optString("type");
        if ("response.web_search_call.completed".equals(type)) search(msg);
        else if ("response.output_text.annotation.added".equals(type)) add(msg.optJSONObject("annotation"), true);
        else if ("response.output_item.done".equals(type)) item(msg.optJSONObject("item"));
        else if ("response.content_part.done".equals(type)) item(msg.optJSONObject("part"));
        else if ("response.output_text.done".equals(type)) annotations(msg);
        if ("response.completed".equals(type) || "response.incomplete".equals(type)) {
            msg = msg.optJSONObject("response");
            if (msg == null) return;
        }
        JSONArray output = msg.optJSONArray("output");
        if (output != null) for (int i=0; i<output.length(); i++) item(output.optJSONObject(i));
        content(msg.optJSONArray("output_text"));
        JSONArray choices = msg.optJSONArray("choices");
        JSONObject choice = choices == null ? null : choices.optJSONObject(0);
        if (choice != null) {
            annotations(choice.optJSONObject("message"));
            annotations(choice.optJSONObject("delta"));
        }
    }

    void attach(JSONObject result) throws Exception {
        if (!completed && citations.isEmpty()) return;
        // A long search log must not crowd out the pages cited by the actual answer.
        for (Map.Entry<URI,String> entry : consulted.entrySet()) {
            URI key = entry.getKey();
            if (citations.containsKey(key) ? citations.get(key).isEmpty() : citations.size() < LIMIT)
                citations.put(key, entry.getValue());
        }
        JSONArray sources = new JSONArray();
        for (Map.Entry<URI,String> entry : citations.entrySet()) {
            URI uri = entry.getKey();
            String title = entry.getValue().isEmpty() ? uri.getHost() : entry.getValue();
            sources.put(new JSONObject().put("title", title).put("url", uri.toString()));
        }
        result.put("searched", true).put("sources", sources);
    }
}
