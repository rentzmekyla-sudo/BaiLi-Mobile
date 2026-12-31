package cn.baili.mobile;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import org.json.JSONArray;
import org.json.JSONObject;
import org.json.JSONTokener;

final class ChatReply {
    private static final ScheduledExecutorService TAIL_LIMIT = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread worker = new Thread(r, "Baili-usage");
        worker.setDaemon(true);
        return worker;
    });
    private final StringBuilder text = new StringBuilder();
    private final Consumer<String> onDelta;
    private final Runnable stopTail;
    private final StringBuilder pending = new StringBuilder();
    private final DrawCall tool = new DrawCall();
    private final SearchSources sources = new SearchSources();
    private final Usage usage = new Usage();
    private long lastFlush = 0;

    ChatReply(Consumer<String> callback) { this(callback, null); }

    ChatReply(Consumer<String> callback, Runnable stopTail) {
        onDelta = callback;
        this.stopTail = stopTail;
    }

    private static String content(Object part) {
        if (part instanceof String) return (String)part;
        if (!(part instanceof JSONArray)) return "";
        JSONArray list = (JSONArray)part;
        StringBuilder out = new StringBuilder();
        for (int i=0; i<list.length(); i++) {
            JSONObject entry = list.optJSONObject(i);
            if (entry == null) continue;
            String type = entry.optString("type");
            if (type.equals("text") || type.equals("output_text")) out.append(content(entry.opt("text")));
            else if (type.equals("refusal")) out.append(content(entry.opt("refusal")));
        }
        return out.toString();
    }

    private static String whole(JSONObject response) {
        if (response == null) return "";
        JSONArray choices = response.optJSONArray("choices");
        if (choices != null && choices.optJSONObject(0) != null) {
            JSONObject choice = choices.optJSONObject(0);
            JSONObject msg = choice.optJSONObject("message");
            if (msg == null) msg = choice.optJSONObject("delta");
            if (msg == null) return content(choice.opt("text"));
            String body = content(msg.opt("content"));
            return body.isEmpty() ? content(msg.opt("refusal")) : body;
        }
        String direct = content(response.opt("output_text"));
        if (!direct.isEmpty()) return direct;
        JSONArray output = response.optJSONArray("output");
        StringBuilder out = new StringBuilder();
        if (output != null) for (int i=0; i<output.length(); i++) {
            JSONObject entry = output.optJSONObject(i);
            if (entry != null && "message".equals(entry.optString("type")))
                out.append(content(entry.opt("content")));
        }
        return out.toString();
    }

    private static JSONObject parse(String source) throws Exception {
        JSONTokener input = new JSONTokener(source);
        Object result = input.nextValue();
        if (!(result instanceof JSONObject) || input.nextClean() != 0)
            throw new ClientProblem("聊天接口返回的格式无效，请检查接口类型。");
        return (JSONObject)result;
    }

    // Only a response-level terminal signal can end the stream. An individual output or
    // tool may finish before the answer, citations, or later tool calls have arrived.
    private static boolean terminal(JSONObject msg, boolean streaming) throws ClientProblem {
        String type = msg.optString("type");
        JSONObject response = msg.optJSONObject("response");
        if (response == null) response = msg;
        String status = response.optString("status", "");
        if (type.equals("error") || type.equals("response.failed") || status.equals("failed")
                || !msg.isNull("error") || !response.isNull("error"))
            throw ChatFailure.service(response);
        if (type.equals("response.incomplete") || type.equals("response.cancelled")
                || status.equals("incomplete") || status.equals("cancelled")
                || !response.isNull("incomplete_details"))
            throw new ClientProblem("聊天接口未完成回复，请缩短问题或稍后重试。");
        boolean finalResponse = type.equals("response.completed");
        if ((finalResponse || !streaming) && (status.equals("in_progress") || status.equals("queued")))
            throw new ClientProblem("聊天接口仍在处理，尚未返回完整回复。");
        JSONArray choices = msg.optJSONArray("choices");
        JSONObject choice = choices == null ? null : choices.optJSONObject(0);
        if (choice == null || choice.isNull("finish_reason")) return finalResponse;
        String finish = choice.optString("finish_reason");
        if (finish.equals("length")) throw new ClientProblem("聊天回复达到长度上限，请缩短问题或分段提问。");
        if (finish.equals("content_filter")) throw new ClientProblem("聊天接口未能返回完整回复，请调整问题。");
        return finish.equals("stop") || finish.equals("tool_calls") || finish.equals("function_call");
    }

    // A relay may omit the empty choices array on a standalone usage record.
    private static boolean usageRecord(JSONObject msg) {
        JSONArray choices = msg.optJSONArray("choices");
        if (choices != null && choices.length() != 0) return false;
        String type = msg.optString("type");
        if (choices == null && !type.isEmpty() && !type.equals("usage")) return false;
        return msg.optJSONObject("usage") != null || !msg.isNull("cost") || !msg.isNull("cost_usd");
    }

    private boolean event(JSONObject msg) throws Exception {
        String type = msg.optString("type");
        boolean finished = terminal(msg, true);
        tool.event(msg);
        sources.accept(msg);
        if (finished || usageRecord(msg)) usage.accept(msg, !type.startsWith("response."));
        else usage.model(msg);
        JSONObject response = msg.optJSONObject("response");
        if (response != null) {
            if (finished) usage.accept(response);
            else usage.model(response);
        }
        String delta = "";
        if (type.equals("response.output_text.delta") || type.equals("response.refusal.delta"))
            delta = content(msg.opt("delta"));
        else if (msg.has("choices")) delta = whole(msg);
        else if (type.equals("response.completed")) {
            String answer = whole(msg.optJSONObject("response"));
            if (answer.startsWith(text.toString())) delta = answer.substring(text.length());
        }
        else if (text.length() == 0 && type.equals("response.output_text.done"))
            delta = content(msg.opt("text"));
        if (delta.isEmpty()) return finished;
        text.append(delta);
        pending.append(delta);
        long now = System.nanoTime();
        if (now - lastFlush > 40000000L) {
            onDelta.accept(pending.toString());
            pending.setLength(0);
            lastFlush = now;
        }
        return finished;
    }

    // Some relays emit usage in a separate empty-choice chunk after finish_reason. Do not
    // feed this optional trailer into the answer/tool parsers, or wait a full network timeout.
    private void trailer(BufferedReader reader, int remaining) {
        // A finish frame may already contain totals, with cache details following separately.
        boolean writesOnly = !usage.needsTrailer();
        if (writesOnly && !usage.missingWrite()) return;
        int waitMs = usage.hasTokens() ? 250 : 1500;
        ScheduledFuture<?> timeout = writesOnly || stopTail == null ? null
                : TAIL_LIMIT.schedule(stopTail, waitMs, TimeUnit.MILLISECONDS);
        try {
            StringBuilder line = new StringBuilder();
            for (int i = 0; i < Math.min(remaining, 65536); i++) {
                // Never block for an optional write count once totals and reads are complete.
                if ((writesOnly || timeout == null) && !reader.ready()) break;
                int ch = reader.read();
                if (ch < 0 || ch == '\n' || ch == '\r') {
                    String row = line.toString().trim();
                    line.setLength(0);
                    if (row.startsWith("data:")) {
                        String payload = row.substring(5).trim();
                        if (payload.equals("[DONE]")) break;
                        if (payload.isEmpty()) continue;
                        JSONObject msg = parse(payload);
                        if (usageRecord(msg)) {
                            if (writesOnly) usage.chatWrite(msg.optJSONObject("usage"));
                            else usage.accept(msg, true);
                            writesOnly = !usage.needsTrailer();
                            if (writesOnly && !usage.missingWrite()) break;
                        }
                    }
                    if (ch < 0) break;
                } else line.append((char)ch);
            }
        } catch (Exception ignored) {
            // The answer already finished. An unavailable usage trailer is not a chat failure.
        } finally {
            if (timeout != null) timeout.cancel(false);
        }
    }

    // Some API relays return SSE even for a regular JSON request.
    JSONObject read(InputStream in) throws Exception {
        BufferedReader reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
        StringBuilder json = new StringBuilder();
        boolean streaming = false, finished = false;
        int size = 0;
        for (String line; (line = reader.readLine()) != null; ) {
            size += line.length();
            if (size > 16 * 1024 * 1024) throw new ClientProblem("这次回复太长，请分成较小的任务。");
            line = line.trim();
            if (line.startsWith("\uFEFF")) line = line.substring(1);
            if (line.isEmpty()) continue;
            if (line.startsWith("data:")) {
                streaming = true;
                String payload = line.substring(5).trim();
                if (payload.equals("[DONE]")) {
                    finished = true;
                    break;
                }
                if (payload.isEmpty()) continue;
                JSONObject frame = parse(payload);
                if (event(frame)) {
                    finished = true;
                    if (frame.has("choices"))
                        trailer(reader, 16 * 1024 * 1024 - size);
                    break;
                }
            } else if (line.startsWith(":") || line.startsWith("event:")) {
                streaming = true;
            } else if (!streaming) json.append(line);
        }
        if (streaming && !finished) throw new java.io.EOFException();
        if (!streaming && json.length() > 0) {
            JSONObject result = parse(json.toString());
            terminal(result, false);
            tool.whole(result);
            sources.accept(result);
            usage.accept(result);
            text.append(whole(result));
        }
        JSONObject result = tool.result();
        if (text.length() == 0 && result == null) {
            if (tool.seen()) throw new ClientProblem("工具调用不完整或包含多项操作，请重新提问。");
            throw new ClientProblem("没有收到文字回复，请核对模型名称和接口格式。");
        }
        if (pending.length() > 0) onDelta.accept(pending.toString());
        if (result == null) result = new JSONObject();
        result.put("text", text.toString());
        sources.attach(result);
        // A response that has already searched must not launch another tool.
        if (result.optBoolean("searched") && tool.seen()) {
            if (text.length() == 0) throw new ClientProblem("已执行搜索，未收到完整的文字回复。");
            result.remove("searchQuery");
            result.remove("editPrompt");
            result.remove("drawPrompt");
            result.remove("drawCaption");
            result.remove("drawRefId");
            result.remove("viewRefId");
        }
        return usage.attach(result);
    }

    JSONObject readAndClose(InputStream input) throws Exception {
        try {
            return read(input);
        } finally {
            // A server can reset its socket after the terminal event. Cleanup must not
            // replace a successfully parsed answer or obscure the original exception.
            try { input.close(); } catch (IOException ignored) {}
        }
    }
}

final class ClientProblem extends Exception {
    ClientProblem(String message) { super(message); }
}
