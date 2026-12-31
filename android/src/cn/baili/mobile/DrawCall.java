package cn.baili.mobile;

import android.util.JsonReader;
import android.util.JsonToken;
import java.io.StringReader;
import org.json.JSONArray;
import org.json.JSONObject;

/** Accumulates one app tool call. Never dispatch an intermediate event. */
final class DrawCall {
    private static final int MAX_ARGUMENTS = 32768;
    private final StringBuilder fragments = new StringBuilder();
    private String toolName, itemId, callId, completeArgs;
    private int outputIndex = -1;
    private boolean seen, invalid, completed, added, chat, legacy;

    boolean seen() { return seen; }

    private String same(String current, String value) {
        if (value.isEmpty()) return current;
        if (current != null && !current.equals(value)) invalid = true;
        return value;
    }

    private void identify(boolean isChat, JSONObject source) {
        if (seen && chat != isChat) invalid = true;
        seen = true;
        chat = isChat;
        if (!source.isNull("name")) {
            Object name = source.opt("name");
            if (!"draw_image".equals(name) && !"edit_image".equals(name)
                    && !"view_reference".equals(name) && !"search_web".equals(name)) invalid = true;
            else toolName = same(toolName, (String) name);
        }
    }

    private void arguments(Object value, boolean partial) {
        if (!(value instanceof String)) { invalid = true; return; }
        String s = (String)value;
        if (s.length() > MAX_ARGUMENTS) { invalid = true; return; }
        if (partial) {
            if (completeArgs != null || fragments.length() + s.length() > MAX_ARGUMENTS) invalid = true;
            else fragments.append(s);
        } else {
            // Responses repeats arguments in arguments.done, output_item.done and completed.
            if (s.isEmpty() || (fragments.length() > 0 && !s.contentEquals(fragments))) invalid = true;
            completeArgs = same(completeArgs, s);
        }
    }

    private void choice(JSONObject response) {
        if (seen && !chat) { invalid = true; return; }
        JSONArray choices = response.optJSONArray("choices");
        if (choices == null || choices.length() == 0) return; // final usage chunk
        JSONObject choice = choices.optJSONObject(0);
        if (choices.length() != 1 || choice == null || choice.optInt("index", 0) != 0) {
            invalid = true;
            return;
        }
        JSONObject msg = choice.optJSONObject("message");
        boolean partial = msg == null;
        if (partial) msg = choice.optJSONObject("delta");
        if (msg != null) {
            if (!msg.isNull("refusal") && !msg.optString("refusal").isEmpty()) invalid = true;
            if (!msg.isNull("tool_calls")) {
                JSONArray calls = msg.optJSONArray("tool_calls");
                if (calls == null || calls.length() > 1 || legacy) { invalid = true; return; }
                if (calls.length() == 1) {
                    JSONObject tool = calls.optJSONObject(0);
                    if (tool == null || tool.optInt("index", 0) != 0 ||
                            !"function".equals(tool.optString("type", "function"))) { invalid = true; return; }
                    callId = same(callId, tool.optString("id", ""));
                    function(tool.optJSONObject("function"), partial);
                }
            }
            if (!msg.isNull("function_call")) {
                if (seen && !legacy) invalid = true;
                legacy = true;
                function(msg.optJSONObject("function_call"), partial);
            }
        }
        if (!choice.isNull("finish_reason")) {
            if (!(legacy ? "function_call" : "tool_calls").equals(choice.optString("finish_reason")))
                invalid = true;
            completed = true;
        }
    }

    private void function(JSONObject function, boolean partial) {
        if (function == null || completed) { invalid = true; return; }
        identify(true, function);
        if (function.has("arguments")) arguments(function.opt("arguments"), partial);
    }

    private void responseItem(JSONObject item, int index, boolean start) {
        if (item == null) { invalid = true; return; }
        String type = item.optString("type");
        if (!type.equals("function_call")) {
            if (type.endsWith("_call") || type.equals("tool_call")) invalid = true;
            return;
        }
        identify(false, item);
        track(index, item.optString("id", ""));
        callId = same(callId, item.optString("call_id", ""));
        if (start) {
            if (added) invalid = true;
            added = true;
            if (!item.optString("arguments", "").isEmpty()) arguments(item.opt("arguments"), true);
        } else {
            if (!"completed".equals(item.optString("status", "completed"))) invalid = true;
            arguments(item.opt("arguments"), false);
        }
    }

    private void track(int index, String id) {
        if (index >= 0) {
            if (outputIndex >= 0 && outputIndex != index) invalid = true;
            outputIndex = index;
        }
        itemId = same(itemId, id);
    }

    private void response(JSONObject response, boolean event) {
        if (chat || response == null || !response.isNull("error") || !response.isNull("incomplete_details")
                || !"completed".equals(response.optString("status", event ? "completed" : ""))) {
            invalid = true;
            return;
        }
        JSONArray items = response.optJSONArray("output");
        if (items != null) {
            boolean containsCall = false;
            for (int i=0; i<items.length(); i++) {
                JSONObject item = items.optJSONObject(i);
                if (item != null && "function_call".equals(item.optString("type"))) {
                    if (containsCall) invalid = true;
                    containsCall = true;
                }
                responseItem(item, i, false);
            }
            if (seen && !containsCall) invalid = true;
        }
        completed = true;
    }

    void whole(JSONObject result) {
        if (result.has("choices")) choice(result);
        else response(result, false);
    }

    void event(JSONObject event) {
        if (invalid) return;
        if (event.has("choices")) { choice(event); return; }
        String type = event.optString("type");
        int index = event.optInt("output_index", -1);
        if (type.equals("response.output_item.added") || type.equals("response.output_item.done")) {
            responseItem(event.optJSONObject("item"), index, type.endsWith(".added"));
        } else if (type.equals("response.function_call_arguments.delta") ||
                type.equals("response.function_call_arguments.done")) {
            boolean partial = type.endsWith(".delta");
            identify(false, event);
            track(index, event.optString("item_id", ""));
            arguments(event.opt(partial ? "delta" : "arguments"), partial);
        } else if (type.equals("response.completed")) response(event.optJSONObject("response"), true);
        else if (type.equals("response.incomplete") || type.equals("response.cancelled")
                || type.startsWith("response.refusal.")) invalid = true;
    }

    private static String clean(String value, int limit) {
        if (value.length() > limit) return null;
        int start = value.length(), end = 0;
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (Character.isWhitespace(c) || Character.isSpaceChar(c)) continue;
            start = Math.min(start, i);
            if (Character.isHighSurrogate(c)) {
                if (++i == value.length() || !Character.isLowSurrogate(value.charAt(i))) return null;
            } else if (Character.isLowSurrogate(c)) return null;
            end = i + 1;
        }
        return end == 0 ? "" : value.substring(start, end);
    }

    JSONObject result() {
        if (!completed || !seen || toolName == null || invalid || (!chat && completeArgs == null)) return null;
        boolean view = "view_reference".equals(toolName);
        String raw = completeArgs == null ? fragments.toString() : completeArgs;
        // Read each name explicitly so duplicates cannot silently overwrite an earlier value.
        try (JsonReader reader = new JsonReader(new StringReader(raw))) {
            String prompt = null, caption = null, reference = null;
            reader.beginObject();
            boolean edit = "edit_image".equals(toolName);
            if (edit || "search_web".equals(toolName)) {
                // Only the app may choose the source image. Reject even optional draw fields.
                String key = edit ? "prompt" : "query";
                if (!reader.hasNext() || !key.equals(reader.nextName()) || reader.peek() != JsonToken.STRING)
                    return null;
                String value = clean(reader.nextString(), edit ? 4000 : 500);
                if (value == null || value.isEmpty() || reader.hasNext()) return null;
                reader.endObject();
                if (reader.peek() != JsonToken.END_DOCUMENT) return null;
                return new JSONObject().put(edit ? "editPrompt" : "searchQuery", value);
            }
            while (reader.hasNext()) {
                String name = reader.nextName();
                if ("reference_id".equals(name) && reference == null) {
                    if (!view && reader.peek() == JsonToken.NULL) {
                        reader.nextNull();
                        reference = ""; // Optional draw argument; a duplicate still fails.
                    } else if (reader.peek() == JsonToken.STRING) {
                        reference = reader.nextString();
                        if (!reference.matches("[a-zA-Z0-9_-]{1,64}")) return null;
                    } else return null;
                } else if (view) return null;
                else if ("prompt".equals(name) && prompt == null && reader.peek() == JsonToken.STRING) {
                    prompt = clean(reader.nextString(), 4000);
                    if (prompt == null || prompt.isEmpty()) return null;
                } else if ("caption".equals(name) && caption == null) {
                    if (reader.peek() == JsonToken.NULL) {
                        reader.nextNull();
                        caption = "";
                    } else if (reader.peek() == JsonToken.STRING) {
                        caption = clean(reader.nextString(), 1000);
                        if (caption == null) return null;
                    } else return null;
                } else return null;
            }
            reader.endObject();
            if (reader.peek() != JsonToken.END_DOCUMENT) return null;
            if (view) return reference == null ? null : new JSONObject().put("viewRefId", reference);
            if (prompt == null) return null;
            JSONObject result = new JSONObject().put("drawPrompt", prompt);
            if (reference != null && !reference.isEmpty()) result.put("drawRefId", reference);
            if (caption != null && !caption.isEmpty()) result.put("drawCaption", caption);
            return result;
        } catch (Exception malformed) { return null; }
    }
}
