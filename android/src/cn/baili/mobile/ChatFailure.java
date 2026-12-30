package cn.baili.mobile;

import java.io.IOException;
import java.net.ConnectException;
import java.net.HttpRetryException;
import java.net.NoRouteToHostException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.util.Locale;
import javax.net.ssl.SSLException;
import org.json.JSONObject;

/** Classify failures without returning provider messages, request contents, or addresses. */
final class ChatFailure {
    private static String category(JSONObject body) {
        if (body == null) return "";
        JSONObject error = body.optJSONObject("error");
        if (error == null) error = body;
        String fields = (error.optString("code") + " " + error.optString("param") + " "
                + error.optString("message") + " " + error.optString("type")).toLowerCase(Locale.ROOT);
        if (fields.contains("prompt_cache_key")) return "对话缓存标识";
        if (fields.contains("include_usage") || fields.contains("stream_options")) return "流式用量";
        if (fields.contains("web_search") || fields.contains("web search") || fields.contains("search_context_size")
                || fields.contains("联网搜索")) return "联网搜索";
        if (fields.contains("tool") || fields.contains("function_call")) return "工具调用";
        if (fields.contains("streaming") || fields.contains(" stream") || fields.startsWith("stream")) return "流式输出";
        if (fields.contains("reasoning")) return "推理参数";
        if (fields.contains("context_length") || fields.contains("context length")) return "上下文长度";
        if (fields.contains("input_file") || fields.contains("input_image") || fields.contains("file_data")) return "附件";
        return "";
    }

    static ClientProblem service(JSONObject response) {
        int code = response.optInt("status_code");
        if (code >= 400 && code <= 599) return http(code, response, null);
        String field = category(response);
        return new ClientProblem(field.isEmpty() ? "聊天服务未能完成回复，请检查模型权限、额度和接口格式。"
                : "聊天服务未能完成回复，请检查当前模型是否支持" + field + "。");
    }

    static ClientProblem http(int status, JSONObject body, String id) {
        if (status < 100) return new ClientProblem("聊天接口没有返回有效的 HTTP 响应，请核对地址。");
        String reason;
        switch (status) {
            case 400: case 422:
                String field = category(body);
                if (field.equals("对话缓存标识")) {
                    reason = "接口拒绝了缓存标识，请在「聊天 API」中关闭「对话缓存标识」后重试。";
                    break;
                }
                if (field.equals("流式用量")) {
                    reason = "接口不支持流式用量统计，请在聊天 API 设置中关闭「逐字显示回复」后重试。";
                    break;
                }
                reason = field.isEmpty() ? "请求参数不兼容，请核对模型和接口格式。"
                        : "服务拒绝了" + field + "参数，请检查模型和接口支持情况。";
                break;
            case 401: case 403: reason = "请检查聊天密钥和模型权限。"; break;
            case 404: case 405: reason = "请检查聊天地址、接口类型和模型名称。"; break;
            case 408: case 504: reason = "服务响应超时，请稍后重试。"; break;
            case 413: reason = "请求过大，请减少附件或分批发送。"; break;
            case 429: reason = "请求太频繁或额度不足，请稍后重试。"; break;
            default:
                reason = status >= 500 ? "服务暂时不可用，请稍后重试。"
                        : status >= 300 && status < 400 ? "需要跳转，请填写最终的 HTTPS 地址。"
                        : "请求失败，请检查模型和接口设置。";
        }
        String suffix = id != null && id.matches("(?:[0-9a-fA-F-]{16,64}|req_[a-zA-Z0-9_-]{8,100})")
                ? "\n请求 ID：" + id : "";
        return new ClientProblem("聊天接口 HTTP " + status + "：" + reason + suffix);
    }

    static ClientProblem network(IOException error, boolean reading) {
        for (Throwable e = error; e != null; e = e.getCause()) {
            if (e instanceof HttpRetryException) return http(((HttpRetryException)e).responseCode(), null, null);
            if (e instanceof UnknownHostException)
                return new ClientProblem("无法解析聊天接口域名，请核对地址和手机网络。");
            if (e instanceof SocketTimeoutException)
                return new ClientProblem(reading ? "等待聊天回复超时，请稍后重试。" : "聊天接口连接或响应超时，请稍后重试。");
            if (e instanceof SSLException)
                return new ClientProblem("聊天接口安全连接失败，请核对 HTTPS 地址和手机时间。");
            if (e instanceof ConnectException || e instanceof NoRouteToHostException)
                return new ClientProblem("无法连接聊天接口，请检查手机网络和服务地址。");
        }
        return new ClientProblem(reading ? "聊天回复中断，未收到完整结果。请稍后重试。"
                : "聊天接口连接中断，请检查手机网络或稍后重试。");
    }
}
