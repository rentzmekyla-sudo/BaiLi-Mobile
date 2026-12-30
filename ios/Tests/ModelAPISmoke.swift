// Run together with ModelAPI.swift in the same Swift script.
// The parser is intentionally file-private; this suffix runs in the same compilation unit.
struct AppError: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}
enum Generated {
    static func store(_ data: Data) throws -> [String: Any] { fatalError("No image writes expected") }
}

private func parseTest(_ wire: String, expectedStream: String = "") throws -> APIObject {
    var deltas = ""
    let reply = ChatStream { deltas += $0 }
    for byte in wire.utf8 { try reply.receive(Data([byte])) }
    let obj = try reply.result()
    precondition(deltas == expectedStream && JSONSerialization.isValidJSONObject(obj))
    return obj
}

private func smoke() throws {
    let chat = try parseTest(#"""
    data: {"model":"demo","choices":[{"delta":{"content":"早上好🐉"}}]}
    data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":9}}
    data: {"choices":[],"usage":{"prompt_tokens":9,"completion_tokens":1,"prompt_tokens_details":{"cached_tokens":0},"cached_tokens":4,"cost_usd":0.05}}
    data: {"usage":{"cache_creation_input_tokens":6}}
    data: [DONE]
    """#, expectedStream: "早上好🐉")
    let usage = chat["usage"] as! APIObject
    precondition(usage["input"] as? Int64 == 9 && usage["cached"] as? Int64 == 0)
    precondition(usage["currency"] as? String == "USD" && usage["cacheWriteStandalone"] as? Bool == true)

    let response = try parseTest(#"""
    event: response.output_text.delta
    data: {"type":"response.output_text.delta","delta":"甲"}
    data: {"type":"response.output_text.annotation.added","annotation":{"type":"url_citation","url":"https://example.org"}}
    data: {"type":"response.completed","response":{"status":"completed","output_text":"甲乙","usage":{"input_tokens":20,"output_tokens":2}}}
    """#, expectedStream: "甲乙")
    precondition(response["text"] as? String == "甲乙" && response["searched"] as? Bool == true)

    let plain = try parseTest(#"{"choices":[{"message":{"content":"普通回复"}}]}"#)
    precondition(plain["text"] as? String == "普通回复")
    let call = try parseTest(#"""
    data: {"choices":[{"delta":{"tool_calls":[{"id":"a","function":{"name":"draw_image","arguments":"{\"prompt\":\""}}]}}]}
    data: {"choices":[{"delta":{"tool_calls":[{"function":{"arguments":"山水\",\"caption\":\"午后\"}"}}]},"finish_reason":"tool_calls"}]}
    """#)
    precondition(call["drawPrompt"] as? String == "山水" && call["drawCaption"] as? String == "午后")

    let suggested = try parseTest(#"""
    data: {"type":"response.output_item.added","output_index":0,"item":{"type":"function_call","name":"draw_image","id":"a","arguments":""}}
    data: {"type":"response.function_call_arguments.delta","output_index":0,"item_id":"a","delta":"{\"prompt\":\"春天\"}"}
    data: {"type":"response.function_call_arguments.done","output_index":0,"item_id":"a","arguments":"{\"prompt\":\"春天\"}"}
    data: {"type":"response.completed","response":{"status":"completed"}}
    """#)
    precondition(suggested["drawPrompt"] as? String == "春天")
    for rejected in [
        #"data: {"type":"response.output_text.delta","delta":"未完成"}"#,
        #"{"status":"completed","output":[{"type":"function_call","name":"draw_image","arguments":"{\"prompt\":\"A\",\"prompt\":\"B\"}"}]}"#,
        #"{"choices":[{"message":{"content":"未完成"},"finish_reason":"length"}]}"#
    ] {
        do {
            _ = try parseTest(rejected)
            preconditionFailure("Expected incomplete or invalid response to throw.")
        } catch is AppError { }
    }
    let rss = """
    <rss><channel>
    <item><title>甲</title><link>https://example.org</link><description><![CDATA[摘要]]></description></item>
    <item><title>乙</title><link>https://example.org</link></item>
    <item><title>丙</title><link>file:///data</link></item>
    </channel></rss>
    """
    let found = try BingResults().parse(Data(rss.utf8))["sources"] as! [[String:String]]
    precondition(found.count == 1 && found.first?["snippet"] == "摘要")
    let orange = try ModelAPI.orangeSummary(["quota": ["remaining": "3.4", "unit": "CNY"]])
    precondition(orange["limited"] as? Bool == true && orange["balance"] as? Double == 3.4)
    precondition(orange["today"] is NSNull && JSONSerialization.isValidJSONObject(orange))
}
try smoke()
print("ModelAPI parser checks passed")
