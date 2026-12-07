use crate::rules::builtin_rules;
use crate::safety::{expand_env_path, SafetyGuard};
use crate::scanner::scan_rule;
use crate::slimming::get_system_slimming_info;
use crate::social::scan_social_apps;
use crate::system::{get_c_drive_overview, hidden_command, list_drives};
use crate::{
    AiDirectoryScreenItem, AiDirectoryVerdict, AiHealthReport, AiRecommendation, AiSettings,
    DecisionAction, DirectoryEntrySummary, GoalPlanFinding, GoalPlanResult, GoalPlanStep,
    ModelEndpointConfig, NaturalLanguagePlanResult, RiskLevel, RootDirExplanation, ScannedFile,
    TypeSafeCleanQuery,
};
use chrono::{DateTime, Local};
use jwalk::WalkDir;
use rayon::prelude::*;
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::{Duration, SystemTime};

const MAX_PREVIEW_FILES: usize = 80;

/// Normalizes an OpenAI-compatible base URL into a chat completions endpoint.
pub fn normalize_chat_endpoint(base_url: &str) -> String {
    let trimmed = base_url.trim().trim_end_matches('/');
    if trimmed.ends_with("/chat/completions") {
        trimmed.to_string()
    } else if trimmed.ends_with("/v1") || trimmed.contains("/compatible-mode/v1") {
        format!("{}/chat/completions", trimmed)
    } else {
        format!("{}/v1/chat/completions", trimmed)
    }
}

/// Normalizes a TypeSafe / Alibaba Cloud Bailian System One endpoint.
pub fn normalize_systemone_endpoint(base_url: &str) -> String {
    let trimmed = base_url.trim().trim_end_matches('/');
    if trimmed.ends_with("/systemone") {
        trimmed.to_string()
    } else if trimmed.ends_with("/compatible-mode/v1") || trimmed.ends_with("/v1") {
        format!("{}/systemone", trimmed)
    } else {
        format!("{}/compatible-mode/v1/systemone", trimmed)
    }
}

/// Detects whether an endpoint uses the TypeSafe System One protocol (e.g. Bailian `decision-model-preview` or Jev).
pub fn is_systemone_endpoint(endpoint: &ModelEndpointConfig) -> bool {
    let url = endpoint.base_url.to_lowercase();
    let model = endpoint.model.to_lowercase();
    url.contains("systemone") || model.contains("decision-model") || model.contains("jev")
}

/// Picks the configured Type-Safe decision model (or falls back to the main LLM).
pub fn resolve_decision_endpoint(settings: &AiSettings) -> &ModelEndpointConfig {
    if settings.use_separate_decision_model
        && !settings.decision_model.base_url.trim().is_empty()
        && !settings.decision_model.model.trim().is_empty()
    {
        &settings.decision_model
    } else {
        &settings.llm
    }
}

/// Calls an Alibaba Cloud Bailian / TypeSafe System One decision model (`state` + `questions`).
pub fn call_systemone_decision(
    endpoint: &ModelEndpointConfig,
    state: Value,
    questions: Value,
) -> Result<Value, String> {
    if endpoint.base_url.trim().is_empty() || endpoint.model.trim().is_empty() {
        return Err("请先填写 Type-Safe 决策模型的 Base URL 和 Model 名称".to_string());
    }

    let url = normalize_systemone_endpoint(&endpoint.base_url);
    let body = json!({
        "model": endpoint.model.trim(),
        "state": state,
        "questions": questions
    });
    let payload = serde_json::to_string(&body).map_err(|e| e.to_string())?;
    let raw = post_json_via_curl(&url, endpoint.api_key.trim(), &payload)?;

    let parsed: Value = serde_json::from_str(&raw).map_err(|e| {
        format!(
            "System One 决策模型返回非 JSON 响应 ({}): {}",
            e,
            raw.chars().take(240).collect::<String>()
        )
    })?;

    if let Some(err) = parsed.get("error") {
        let msg = err
            .get("message")
            .and_then(|m| m.as_str())
            .or_else(|| err.as_str())
            .unwrap_or("未知决策模型错误");
        return Err(format!("决策模型接口返回错误: {}", msg));
    }

    if let Some(msg) = parsed.get("message").and_then(|m| m.as_str()) {
        if parsed.get("answers").is_none() {
            return Err(format!("决策模型接口返回错误: {}", msg));
        }
    }

    parsed
        .get("answers")
        .cloned()
        .ok_or_else(|| {
            format!(
                "决策模型响应中缺少 answers 字段: {}",
                raw.chars().take(240).collect::<String>()
            )
        })
}

/// Extracts structured JSON arguments from an OpenAI/DeepSeek chat response:
/// prefers `choices[0].message.tool_calls[0].function.arguments` (Function Calling),
/// falling back to `choices[0].message.content`.
pub fn extract_structured_from_chat_response(parsed: &Value) -> Result<String, String> {
    if let Some(args) = parsed.pointer("/choices/0/message/tool_calls/0/function/arguments") {
        if let Some(s) = args.as_str() {
            return Ok(s.to_string());
        }
        if args.is_object() {
            return serde_json::to_string(args).map_err(|e| e.to_string());
        }
    }

    parsed
        .pointer("/choices/0/message/content")
        .and_then(|c| c.as_str())
        .map(|s| s.to_string())
        .ok_or_else(|| "模型响应中缺少 tool_calls.arguments 与 message.content".to_string())
}

/// Sends a chat completion request supporting OpenAI/DeepSeek Function Calling (`tools` + `tool_choice`)
/// or standard `json_object` / text mode.
fn call_chat_with_messages(
    endpoint: &ModelEndpointConfig,
    messages: &[Value],
    tool_spec: Option<(&str, &str, &Value)>,
    expect_json: bool,
) -> Result<String, String> {
    if endpoint.base_url.trim().is_empty() || endpoint.model.trim().is_empty() {
        return Err("请先在 AI 设置中填写通用大模型的接口地址和模型名称".to_string());
    }

    let url = normalize_chat_endpoint(&endpoint.base_url);
    let mut body = json!({
        "model": endpoint.model.trim(),
        "temperature": 0.1,
        "messages": messages,
    });

    if let Some((fn_name, fn_desc, schema)) = tool_spec {
        body["tools"] = json!([
            {
                "type": "function",
                "function": {
                    "name": fn_name,
                    "description": fn_desc,
                    "parameters": schema
                }
            }
        ]);
        body["tool_choice"] = json!({
            "type": "function",
            "function": { "name": fn_name }
        });
    } else if expect_json {
        body["response_format"] = json!({ "type": "json_object" });
    }

    let payload = serde_json::to_string(&body).map_err(|e| e.to_string())?;
    let raw = post_json_via_curl(&url, endpoint.api_key.trim(), &payload)?;

    let parsed: Value = serde_json::from_str(&raw).map_err(|e| {
        format!(
            "模型返回非 JSON 响应 ({}): {}",
            e,
            raw.chars().take(240).collect::<String>()
        )
    })?;

    if let Some(err) = parsed.get("error") {
        let msg = err
            .get("message")
            .and_then(|m| m.as_str())
            .or_else(|| err.as_str())
            .unwrap_or("未知 API 错误");
        return Err(format!("模型接口返回错误: {}", msg));
    }

    extract_structured_from_chat_response(&parsed)
}

/// Reliable 4-layer structured LLM caller:
/// 1) Primary: Forced Function Calling (`tools` + `tool_choice` with full JSON Schema)
/// 2) Auto-fallback to `json_object` if a third-party endpoint doesn't support `tools`
/// 3) Network/5xx transient retry with brief backoff
/// 4) Self-correction retry (up to `max_retries` times) feeding exact serde error back to the LLM
pub fn call_llm_structured_with_retry<T: DeserializeOwned>(
    endpoint: &ModelEndpointConfig,
    system_prompt: &str,
    user_prompt: &str,
    tool_name: &str,
    tool_desc: &str,
    schema: &Value,
    max_retries: usize,
) -> Result<T, String> {
    let mut messages = vec![
        json!({ "role": "system", "content": system_prompt }),
        json!({ "role": "user", "content": user_prompt }),
    ];
    let mut use_tools = true;
    let mut last_err = String::new();

    for attempt in 0..=max_retries {
        let spec = if use_tools {
            Some((tool_name, tool_desc, schema))
        } else {
            None
        };

        match call_chat_with_messages(endpoint, &messages, spec, true) {
            Ok(raw_reply) => {
                let cleaned = extract_json_payload(&raw_reply);
                match serde_json::from_str::<T>(cleaned) {
                    Ok(val) => return Ok(val),
                    Err(parse_err) => {
                        last_err = format!(
                            "结构化输出校验失败: {}\n原始输出: {}",
                            parse_err,
                            raw_reply.chars().take(240).collect::<String>()
                        );
                        if attempt < max_retries {
                            // Feed exact validation error back to the LLM for self-correction
                            messages.push(json!({
                                "role": "assistant",
                                "content": raw_reply
                            }));
                            messages.push(json!({
                                "role": "user",
                                "content": format!(
                                    "你上一次返回的 JSON 参数未通过强类型校验，错误如下：{}。请严格补全缺失的必填字段并修正枚举/类型后重新提交。",
                                    parse_err
                                )
                            }));
                        }
                    }
                }
            }
            Err(api_err) => {
                let lower = api_err.to_lowercase();
                // Smooth fallback if a third-party endpoint rejects `tools`/`tool_choice`
                if use_tools
                    && (lower.contains("tool")
                        || lower.contains("function")
                        || lower.contains("unsupported"))
                {
                    use_tools = false;
                    last_err = api_err;
                    continue;
                }

                last_err = api_err;
                // Transient network / timeout / 5xx backoff retry
                if attempt < max_retries {
                    std::thread::sleep(Duration::from_millis(600));
                }
            }
        }
    }

    Err(format!(
        "经 {} 次自动纠错重试后仍失败：{}",
        max_retries + 1,
        last_err
    ))
}

/// Infers a sensible default `targetTab` from `DecisionAction` if the LLM omitted it.
pub fn infer_target_tab_from_action(action: DecisionAction) -> &'static str {
    match action {
        DecisionAction::MigrateToDrive => "migrator",
        DecisionAction::AskUser | DecisionAction::Keep => "analyzer",
        DecisionAction::MoveToRecycleBin | DecisionAction::OfficialCleanup => "cleaner",
    }
}

/// Sends a chat completion request to any OpenAI-compatible LLM endpoint (e.g. DeepSeek).
pub fn call_chat_completion(
    endpoint: &ModelEndpointConfig,
    system_prompt: &str,
    user_prompt: &str,
    expect_json: bool,
) -> Result<String, String> {
    let messages = vec![
        json!({ "role": "system", "content": system_prompt }),
        json!({ "role": "user", "content": user_prompt }),
    ];
    call_chat_with_messages(endpoint, &messages, None, expect_json)
}

fn post_json_via_curl(url: &str, api_key: &str, json_body: &str) -> Result<String, String> {
    let mut cmd = hidden_command("curl.exe");
    cmd.args([
        "-sS",
        "--ssl-no-revoke",
        "--max-time",
        "60",
        "-X",
        "POST",
        "-H",
        "Content-Type: application/json",
    ]);

    if !api_key.is_empty() {
        cmd.args(["-H", &format!("Authorization: Bearer {}", api_key)]);
    }

    cmd.args(["--data-binary", "@-", url])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("无法启动 curl.exe 发送请求: {}", e))?;

    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(json_body.as_bytes())
            .map_err(|e| format!("写入请求体失败: {}", e))?;
    }

    let output = child
        .wait_with_output()
        .map_err(|e| format!("等待模型响应失败: {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("网络请求失败: {}", stderr.trim()));
    }

    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

/// Tests connectivity to either a System One decision model or an OpenAI-compatible LLM.
pub fn test_model_connection(endpoint: &ModelEndpointConfig) -> Result<String, String> {
    if is_systemone_endpoint(endpoint) {
        let answers = call_systemone_decision(
            endpoint,
            json!("C:\\Users\\Demo\\AppData\\Local\\Temp"),
            json!({
                "is_temp": {
                    "type": "noul",
                    "instructions": "这是一个临时缓存目录吗？"
                }
            }),
        )?;
        let prob = answers
            .pointer("/is_temp/noul")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        return Ok(format!(
            "决策模型连接成功（{}），测试安全概率：{:.0}%",
            endpoint.model.trim(),
            prob * 100.0
        ));
    }

    let reply = call_chat_completion(
        endpoint,
        "You are a connectivity test assistant. Reply briefly with OK.",
        "Reply with OK",
        false,
    )?;
    Ok(format!(
        "模型连接成功（{}）：{}",
        endpoint.model.trim(),
        reply.trim().chars().take(60).collect::<String>()
    ))
}

/// Strips optional ```json ... ``` markdown fences so strict serde deserialization succeeds cleanly.
pub fn extract_json_payload(raw: &str) -> &str {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("```json") {
        if let Some(inner) = rest.strip_suffix("```") {
            return inner.trim();
        }
    }
    if let Some(rest) = trimmed.strip_prefix("```") {
        if let Some(inner) = rest.strip_suffix("```") {
            return inner.trim();
        }
    }
    if let (Some(start), Some(end)) = (trimmed.find('{'), trimmed.rfind('}')) {
        if end > start {
            return &trimmed[start..=end];
        }
    }
    trimmed
}

// ---------- 1. Type-Safe Unknown Directory Inspector (System One Primary + Chat Fallback) ----------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawDirectoryVerdict {
    app_owner: String,
    risk_level: RiskLevel,
    action: DecisionAction,
    confidence: f32,
    summary: String,
    side_effects: String,
}

/// Collects ONLY anonymized metadata (never file contents) for privacy-safe inspection.
fn summarize_directory_metadata(target_path: &Path) -> Value {
    let mut total_bytes = 0u64;
    let mut file_count = 0u64;
    let mut ext_counts: HashMap<String, u64> = HashMap::new();
    let mut sample_names: Vec<String> = Vec::new();

    for entry in WalkDir::new(target_path)
        .max_depth(3)
        .follow_links(false)
        .into_iter()
        .flatten()
    {
        if entry.file_type().is_file() {
            file_count += 1;
            if let Ok(m) = entry.metadata() {
                total_bytes = total_bytes.saturating_add(m.len());
            }
            let ext = entry
                .path()
                .extension()
                .and_then(|e| e.to_str())
                .map(|s| s.to_lowercase())
                .unwrap_or_else(|| "(无后缀)".to_string());
            *ext_counts.entry(ext).or_insert(0) += 1;

            if sample_names.len() < 12 {
                sample_names.push(entry.file_name().to_string_lossy().to_string());
            }
        }
        if file_count >= 5000 {
            break;
        }
    }

    let mut top_exts: Vec<(String, u64)> = ext_counts.into_iter().collect();
    top_exts.sort_by(|a, b| b.1.cmp(&a.1));
    top_exts.truncate(8);

    json!({
        "path": target_path.to_string_lossy(),
        "sampled_file_count": file_count,
        "sampled_size_mb": total_bytes / (1024 * 1024),
        "top_extensions": top_exts,
        "sample_filenames": sample_names
    })
}

/// Deterministic Rust SafetyGuard enforcement on top of any AI verdict.
pub fn enforce_safety_on_verdict(
    mut verdict: AiDirectoryVerdict,
    guard: &SafetyGuard,
) -> AiDirectoryVerdict {
    verdict.confidence = verdict.confidence.clamp(0.0, 1.0);
    if let Err(reason) = guard.check_path(Path::new(&verdict.path)) {
        if verdict.action != DecisionAction::Keep {
            verdict.action = DecisionAction::Keep;
            verdict.risk_level = RiskLevel::High;
            verdict.safety_override_note = Some(format!(
                "已被内置安全守卫强制覆写为「保留」：{}",
                reason
            ));
        }
    }
    verdict
}

/// Parses a System One (`answers`) payload into a strict `AiDirectoryVerdict`.
pub fn parse_systemone_directory_answers(
    dir_path: &str,
    answers: &Value,
    model_used: &str,
) -> Result<AiDirectoryVerdict, String> {
    let action_key = answers
        .pointer("/action/choice")
        .and_then(|v| v.as_str())
        .unwrap_or("ask_user");
    let action = match action_key {
        "keep" => DecisionAction::Keep,
        "move_to_recycle_bin" => DecisionAction::MoveToRecycleBin,
        "migrate_to_drive" => DecisionAction::MigrateToDrive,
        "official_cleanup" => DecisionAction::OfficialCleanup,
        _ => DecisionAction::AskUser,
    };

    let confidence = answers
        .pointer("/action/confidence")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.5) as f32;

    let safe_prob = answers
        .pointer("/safe_to_delete/noul")
        .and_then(|v| v.as_f64())
        .map(|v| (v as f32).clamp(0.0, 1.0));

    let risk_score = answers
        .pointer("/risk_score/score")
        .and_then(|v| v.as_f64())
        .map(|v| v as f32);

    let risk_level = match risk_score {
        Some(s) if s >= 2.0 => RiskLevel::High,
        Some(s) if s >= 1.0 => RiskLevel::Medium,
        _ => RiskLevel::Low,
    };

    let category_key = answers
        .pointer("/category/choice")
        .and_then(|v| v.as_str())
        .unwrap_or("unknown");

    let (app_owner, side_effects) = match category_key {
        "system_core" => (
            "Windows 系统核心组件",
            "属于系统关键运行目录，严禁删除或手动改动，否则可能导致系统异常。",
        ),
        "app_binary" => (
            "已安装应用程序本体",
            "删除会导致对应软件无法启动；如需释放空间，建议通过应用卸载或无损搬家处理。",
        ),
        "cache_temp" => (
            "应用/系统临时缓存目录",
            "清理后不影响软件本体功能，下次启动可能按需重建少量缓存。",
        ),
        "dev_or_model_cache" => (
            "开发者依赖或 AI 模型缓存",
            "体积通常较大，推荐优先使用「C 盘无损搬家」迁至 D 盘；删除后下次运行会重新下载。",
        ),
        "user_media_data" => (
            "用户文档/媒体/聊天数据目录",
            "可能包含个人重要文件，建议优先无损搬家到 D 盘或逐项预览后再移入回收站。",
        ),
        _ => ("未知应用目录", "建议先打开目录核对内容后再决定是否迁移或清理。"),
    };

    let summary = format!(
        "决策模型判定为「{}」（可安全清理概率 {}%，风险评分 {:.2}/3.0）。",
        app_owner,
        (safe_prob.unwrap_or(0.0) * 100.0).round() as i32,
        risk_score.unwrap_or(0.0)
    );

    Ok(AiDirectoryVerdict {
        path: dir_path.to_string(),
        app_owner: app_owner.to_string(),
        risk_level,
        action,
        confidence,
        safe_probability: safe_prob,
        risk_score,
        summary,
        side_effects: side_effects.to_string(),
        safety_override_note: None,
        model_used: model_used.to_string(),
    })
}

pub fn inspect_directory_with_ai(
    dir_path: &str,
    settings: &AiSettings,
    guard: &SafetyGuard,
) -> Result<AiDirectoryVerdict, String> {
    let path = Path::new(dir_path);
    if !path.exists() {
        return Err(format!("路径不存在: {}", dir_path));
    }

    let endpoint = resolve_decision_endpoint(settings);
    let metadata_val = summarize_directory_metadata(path);

    // Primary path: Dual-model collaboration (Decision Model fast scoring + LLM deep explanation)
    if is_systemone_endpoint(endpoint) {
        let questions = build_systemone_directory_questions();
        let answers = call_systemone_decision(endpoint, metadata_val.clone(), questions)?;
        let mut verdict = parse_systemone_directory_answers(dir_path, &answers, &endpoint.model)?;

        // If general LLM is also configured, enrich with concrete human-readable diagnosis
        if !settings.llm.base_url.trim().is_empty()
            && !settings.llm.model.trim().is_empty()
            && !settings.llm.api_key.trim().is_empty()
        {
            if let Ok(enriched) = enrich_verdict_with_llm(&settings.llm, &metadata_val, &verdict) {
                verdict.app_owner = enriched.app_owner;
                verdict.summary = enriched.summary;
                verdict.side_effects = enriched.side_effects;
                verdict.model_used = format!("{} + {}", endpoint.model, settings.llm.model);
            }
        }

        return Ok(enforce_safety_on_verdict(verdict, guard));
    }

    // Fallback path: Standard OpenAI-compatible Chat LLM with strict JSON Schema
    let system_prompt = r#"你是 Windows C 盘存储与安全决策引擎。
根据提供的脱敏目录元数据，严格只输出一个 JSON 对象，不要输出任何额外解释文本。
JSON 字段必须严格满足以下 Schema：
{
  "appOwner": "所属软件或 Windows 组件名称（中文）",
  "riskLevel": "low" | "medium" | "high",
  "action": "keep" | "move_to_recycle_bin" | "migrate_to_drive" | "official_cleanup" | "ask_user",
  "confidence": 0.0 到 1.0 之间的小数,
  "summary": "一句话清晰结论（中文）",
  "sideEffects": "如果清理或搬家可能产生的影响（中文）"
}"#;

    let raw_reply = call_chat_completion(endpoint, system_prompt, &metadata_val.to_string(), true)?;
    let cleaned = extract_json_payload(&raw_reply);
    let parsed: RawDirectoryVerdict = serde_json::from_str(cleaned).map_err(|e| {
        format!(
            "模型输出未通过 Type-Safe Schema 校验（已拒绝执行）: {}\n原始输出: {}",
            e,
            raw_reply.chars().take(240).collect::<String>()
        )
    })?;

    let verdict = AiDirectoryVerdict {
        path: dir_path.to_string(),
        app_owner: parsed.app_owner,
        risk_level: parsed.risk_level,
        action: parsed.action,
        confidence: parsed.confidence,
        safe_probability: None,
        risk_score: None,
        summary: parsed.summary,
        side_effects: parsed.side_effects,
        safety_override_note: None,
        model_used: endpoint.model.clone(),
    };

    Ok(enforce_safety_on_verdict(verdict, guard))
}

fn build_systemone_directory_questions() -> Value {
    json!({
        "safe_to_delete": {
            "type": "noul",
            "instructions": "这个 Windows C 盘目录是否属于可以安全清理的缓存/临时文件，清理后不会破坏系统或软件本体？"
        },
        "category": {
            "type": "choice",
            "instructions": "判断这个 C 盘目录的归属类别",
            "criteria": {
                "system_core": "Windows 系统核心、驱动、系统服务或引导文件",
                "app_binary": "已安装软件的程序本体、可执行文件或运行库",
                "cache_temp": "临时文件、网页缓存、日志、缩略图或过期安装包",
                "dev_or_model_cache": "开发包缓存(npm/pip/maven/cargo)或大模型权重缓存",
                "user_media_data": "用户个人文档、下载目录、视频图片或微信/QQ数据"
            }
        },
        "action": {
            "type": "choice",
            "instructions": "针对该目录选择最合理的处理动作",
            "criteria": {
                "keep": "系统关键目录或软件本体，必须保留",
                "move_to_recycle_bin": "纯缓存或临时文件，可安全移入回收站清理",
                "migrate_to_drive": "体积较大的用户数据或模型/开发缓存，推荐无损搬家到 D 盘",
                "official_cleanup": "Windows 组件或更新残留，建议调用官方工具清理",
                "ask_user": "用途不明确，需要用户人工打开核对"
            }
        },
        "risk_score": {
            "type": "score",
            "instructions": "评估清理该目录可能带来的系统或数据风险等级",
            "criteria": [
                "0级：几乎无风险，属于可自动重建的纯缓存",
                "1级：低风险，清理后可能需要重新登录或重新下载资源",
                "2级：中风险，可能包含个人文件或导致部分应用异常",
                "3级：高风险，属于系统核心或软件本体，严禁删除"
            ]
        }
    })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LlmEnrichedExplanation {
    app_owner: String,
    summary: String,
    side_effects: String,
}

fn enrich_verdict_with_llm(
    llm_endpoint: &ModelEndpointConfig,
    metadata_val: &Value,
    verdict: &AiDirectoryVerdict,
) -> Result<LlmEnrichedExplanation, String> {
    let system_prompt = r#"你是 Windows C 盘存储分析专家。
智能决策模型已经对一个 C 盘目录给出了安全概率与风险分。请结合该目录的脱敏路径、文件后缀和样本文件名，用通俗易懂的中文向普通用户解释：
1. 它具体是哪款软件或系统组件产生的目录；
2. 为什么会占用空间，推荐清理还是无损搬家到其他盘；
3. 如果清理会有什么具体副作用。
严格只输出以下 JSON 对象（不要输出额外文字）：
{
  "appOwner": "具体软件或组件名称（中文）",
  "summary": "2 句以内的实用诊断与处理建议（中文）",
  "sideEffects": "清理或搬家可能产生的具体影响（中文）"
}"#;

    let user_payload = json!({
        "directory_metadata": metadata_val,
        "decision_model_scoring": {
            "preliminary_owner": verdict.app_owner,
            "action": verdict.action,
            "safe_probability": verdict.safe_probability,
            "risk_score_out_of_3": verdict.risk_score
        }
    })
    .to_string();

    let schema = json!({
        "type": "object",
        "properties": {
            "appOwner": { "type": "string", "description": "具体软件或组件名称（中文）" },
            "summary": { "type": "string", "description": "2 句以内的实用诊断与处理建议（中文）" },
            "sideEffects": { "type": "string", "description": "清理或搬家可能产生的具体影响（中文）" }
        },
        "required": ["appOwner", "summary", "sideEffects"]
    });

    call_llm_structured_with_retry::<LlmEnrichedExplanation>(
        llm_endpoint,
        system_prompt,
        &user_payload,
        "submit_dir_diagnosis",
        "提交目录的中文深度诊断与影响说明",
        &schema,
        2,
    )
}

fn action_short_tag(action: DecisionAction) -> &'static str {
    match action {
        DecisionAction::Keep => "建议保留",
        DecisionAction::MoveToRecycleBin => "可安全清理",
        DecisionAction::MigrateToDrive => "推荐无损搬家",
        DecisionAction::OfficialCleanup => "建议官方清理",
        DecisionAction::AskUser => "需人工核对",
    }
}

/// Fast batch screening for AnalyzerPage directory list (powered by Decision Model in parallel).
pub fn batch_screen_directories(
    dir_paths: &[String],
    settings: &AiSettings,
    guard: &SafetyGuard,
) -> Result<Vec<AiDirectoryScreenItem>, String> {
    let endpoint = resolve_decision_endpoint(settings);
    if endpoint.base_url.trim().is_empty() || endpoint.model.trim().is_empty() {
        return Err("请先在「AI 决策助手」中配置模型信息".to_string());
    }

    let targets: Vec<String> = dir_paths.iter().take(8).cloned().collect();
    let results: Vec<AiDirectoryScreenItem> = targets
        .par_iter()
        .map(|dir_path| {
            let p = Path::new(dir_path);
            if let Err(reason) = guard.check_path(p) {
                return AiDirectoryScreenItem {
                    path: dir_path.clone(),
                    risk_level: RiskLevel::High,
                    action: DecisionAction::Keep,
                    safe_probability: Some(0.0),
                    risk_score: Some(3.0),
                    short_tag: "受保护目录".to_string(),
                    safety_override_note: Some(reason),
                };
            }

            let meta = summarize_directory_metadata(p);
            if is_systemone_endpoint(endpoint) {
                let questions = build_systemone_directory_questions();
                if let Ok(answers) = call_systemone_decision(endpoint, meta, questions) {
                    if let Ok(v) =
                        parse_systemone_directory_answers(dir_path, &answers, &endpoint.model)
                    {
                        let safe_v = enforce_safety_on_verdict(v, guard);
                        return AiDirectoryScreenItem {
                            path: dir_path.clone(),
                            risk_level: safe_v.risk_level,
                            action: safe_v.action,
                            safe_probability: safe_v.safe_probability,
                            risk_score: safe_v.risk_score,
                            short_tag: action_short_tag(safe_v.action).to_string(),
                            safety_override_note: safe_v.safety_override_note,
                        };
                    }
                }
            } else if let Ok(v) = inspect_directory_with_ai(dir_path, settings, guard) {
                return AiDirectoryScreenItem {
                    path: dir_path.clone(),
                    risk_level: v.risk_level,
                    action: v.action,
                    safe_probability: v.safe_probability,
                    risk_score: v.risk_score,
                    short_tag: action_short_tag(v.action).to_string(),
                    safety_override_note: v.safety_override_note,
                };
            }

            AiDirectoryScreenItem {
                path: dir_path.clone(),
                risk_level: RiskLevel::Medium,
                action: DecisionAction::AskUser,
                safe_probability: None,
                risk_score: None,
                short_tag: "快筛失败".to_string(),
                safety_override_note: None,
            }
        })
        .collect();

    Ok(results)
}

// ---------- Real C-Drive Anonymized Snapshot Collector (Read-Only, Bounded) ----------

fn quick_dir_size_bounded(path: &Path, max_files: usize) -> (u64, usize) {
    let mut bytes = 0u64;
    let mut count = 0usize;
    for entry in WalkDir::new(path)
        .max_depth(4)
        .follow_links(false)
        .into_iter()
        .flatten()
    {
        if entry.file_type().is_file() {
            count += 1;
            if let Ok(m) = entry.metadata() {
                bytes = bytes.saturating_add(m.len());
            }
            if count >= max_files {
                break;
            }
        }
    }
    (bytes, count)
}

fn format_gb_mb(bytes: u64) -> String {
    const GB: f64 = 1024.0 * 1024.0 * 1024.0;
    const MB: f64 = 1024.0 * 1024.0;
    if bytes as f64 >= GB {
        format!("{:.2} GB", bytes as f64 / GB)
    } else {
        format!("{:.0} MB", bytes as f64 / MB)
    }
}

/// Collects a real, read-only, anonymized snapshot of C: drive storage hogs for LLM reasoning.
pub fn collect_real_c_drive_snapshot(guard: &SafetyGuard) -> (Value, String) {
    let overview = get_c_drive_overview();
    let drives = list_drives();
    let slimming = get_system_slimming_info();
    let cancel = Arc::new(AtomicBool::new(false));

    // 1. Scan builtin rules (read-only)
    let rules = builtin_rules();
    let mut cache_items = Vec::new();
    let mut total_cache_bytes = 0u64;
    for rule in &rules {
        let res = scan_rule(rule, guard, &cancel);
        if res.total_size_bytes >= 1024 * 1024 {
            total_cache_bytes = total_cache_bytes.saturating_add(res.total_size_bytes);
            cache_items.push(json!({
                "rule_id": res.rule.id,
                "name": res.rule.name,
                "size_mb": res.total_size_bytes / (1024 * 1024),
                "file_count": res.file_count,
                "risk": res.rule.risk_level,
            }));
        }
    }

    // 2. Scan social apps (WeChat / QQ / DingTalk media & cache, never .db)
    let social = scan_social_apps(0, None, guard, &cancel);
    let social_items: Vec<Value> = social
        .items
        .iter()
        .filter(|i| i.total_size_bytes >= 10 * 1024 * 1024)
        .take(10)
        .map(|i| {
            json!({
                "app": i.app_name,
                "label": i.label,
                "path": i.root_path,
                "size_mb": i.total_size_bytes / (1024 * 1024),
                "file_count": i.file_count,
            })
        })
        .collect();

    // 3. Scan top large directories in Downloads, AppData\Local, ProgramData (bounded for speed)
    let mut candidate_dirs: Vec<PathBuf> = Vec::new();
    if let Some(dl) = expand_env_path(r"%USERPROFILE%\Downloads") {
        if dl.exists() {
            candidate_dirs.push(dl);
        }
    }
    for parent_tpl in [r"%LOCALAPPDATA%", r"C:\ProgramData"] {
        if let Some(parent) = expand_env_path(parent_tpl) {
            if let Ok(rd) = fs::read_dir(&parent) {
                for entry in rd.flatten().take(40) {
                    let p = entry.path();
                    if p.is_dir() && guard.is_safe(&p) {
                        candidate_dirs.push(p);
                    }
                }
            }
        }
    }

    let mut large_dirs: Vec<(String, u64, usize)> = candidate_dirs
        .par_iter()
        .filter_map(|p| {
            let (sz, cnt) = quick_dir_size_bounded(p, 2000);
            if sz >= 100 * 1024 * 1024 {
                Some((p.to_string_lossy().to_string(), sz, cnt))
            } else {
                None
            }
        })
        .collect();
    large_dirs.sort_by(|a, b| b.1.cmp(&a.1));
    large_dirs.truncate(12);

    let large_dir_json: Vec<Value> = large_dirs
        .iter()
        .map(|(p, sz, cnt)| {
            json!({
                "path": p,
                "size_mb": sz / (1024 * 1024),
                "sampled_files": cnt,
            })
        })
        .collect();

    let other_drives: Vec<Value> = drives
        .iter()
        .filter(|d| !d.mount_point.to_uppercase().starts_with('C'))
        .map(|d| {
            json!({
                "drive": d.mount_point,
                "available_gb": d.available_bytes / (1024 * 1024 * 1024),
            })
        })
        .collect();

    let snapshot = json!({
        "c_drive": {
            "total_gb": overview.total_bytes / (1024 * 1024 * 1024),
            "used_gb": overview.used_bytes / (1024 * 1024 * 1024),
            "available_gb": overview.available_bytes / (1024 * 1024 * 1024),
            "usage_percent": overview.usage_percent,
        },
        "other_drives_for_migration": other_drives,
        "system_slimming": {
            "hibernation_enabled": slimming.hibernation_enabled,
            "hiberfil_gb": slimming.hiberfil_size_bytes / (1024 * 1024 * 1024),
            "pagefile_gb": slimming.pagefile_size_bytes / (1024 * 1024 * 1024),
        },
        "builtin_caches_total_mb": total_cache_bytes / (1024 * 1024),
        "builtin_caches": cache_items,
        "social_apps_total_mb": social.total_size_bytes / (1024 * 1024),
        "social_apps": social_items,
        "top_large_directories": large_dir_json,
    });

    let summary = format!(
        "已实测 C 盘剩余 {}：日常缓存 {}、社交软件缓存 {}、休眠文件 {}、发现 {} 个超 100MB 大目录",
        format_gb_mb(overview.available_bytes),
        format_gb_mb(total_cache_bytes),
        format_gb_mb(social.total_size_bytes),
        format_gb_mb(slimming.hiberfil_size_bytes),
        large_dirs.len()
    );

    (snapshot, summary)
}

// ---------- 1B. Goal-Oriented AI Cleanup & Migration Advisor (Real Snapshot + LLM) ----------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawGoalPlan {
    #[serde(alias = "goal_summary")]
    goal_summary: String,
    #[serde(default, alias = "estimated_total_savings")]
    estimated_total_savings: String,
    #[serde(default)]
    findings: Vec<GoalPlanFinding>,
    #[serde(default)]
    steps: Vec<GoalPlanStep>,
}

/// Extracts all explicit Windows drive letters mentioned in the prompt (e.g. "C盘", "F:", "D 盘").
fn extract_all_mentioned_drive_letters(goal_prompt: &str) -> Vec<char> {
    let chars: Vec<char> = goal_prompt.chars().collect();
    let mut letters = Vec::new();

    for i in 0..chars.len() {
        let ch = chars[i];
        if !ch.is_ascii_alphabetic() {
            continue;
        }
        // Avoid matching inside English words like "id:" or "word:"
        if i > 0 && chars[i - 1].is_ascii_alphanumeric() {
            continue;
        }
        let next1 = chars.get(i + 1).copied();
        let next2 = chars.get(i + 2).copied();
        if matches!(next1, Some('盘') | Some(':') | Some('：'))
            || (next1 == Some(' ') && matches!(next2, Some('盘') | Some(':') | Some('：')))
        {
            let upper = ch.to_ascii_uppercase();
            if !letters.contains(&upper) {
                letters.push(upper);
            }
        }
    }

    letters
}

/// Validates that all explicitly mentioned drive letters actually exist on this PC.
fn validate_mentioned_drives_exist(
    goal_prompt: &str,
    drives: &[crate::DriveInfo],
) -> Result<(), String> {
    let mentioned = extract_all_mentioned_drive_letters(goal_prompt);
    if mentioned.is_empty() || drives.is_empty() {
        return Ok(());
    }
    let existing: Vec<char> = drives
        .iter()
        .filter_map(|d| d.mount_point.chars().next().map(|c| c.to_ascii_uppercase()))
        .collect();
    let missing: Vec<String> = mentioned
        .into_iter()
        .filter(|ch| !existing.contains(ch))
        .map(|ch| format!("{} 盘", ch))
        .collect();
    if !missing.is_empty() {
        let avail: Vec<String> = drives
            .iter()
            .map(|d| d.mount_point.clone())
            .collect();
        return Err(format!(
            "未在本机检测到 {}（当前可用磁盘：{}），请确认盘符是否正确或外接硬盘已连接。",
            missing.join("、"),
            avail.join("、")
        ));
    }
    Ok(())
}

/// Checks whether the user's prompt explicitly mentions C: drive (e.g. "C盘", "C:", "系统盘").
fn mentions_c_drive(goal_prompt: &str) -> bool {
    let lower = goal_prompt.to_lowercase();
    if lower.contains("系统盘") {
        return true;
    }
    let chars: Vec<char> = lower.chars().collect();
    for i in 0..chars.len() {
        if chars[i] != 'c' {
            continue;
        }
        if i > 0 && chars[i - 1].is_ascii_alphanumeric() {
            continue;
        }
        let next1 = chars.get(i + 1).copied();
        let next2 = chars.get(i + 2).copied();
        if matches!(next1, Some('盘') | Some(':') | Some('：'))
            || (next1 == Some(' ') && matches!(next2, Some('盘') | Some(':') | Some('：')))
        {
            return true;
        }
    }
    false
}

/// Detects non-C drives explicitly mentioned in the user's prompt (e.g. "D盘", "D:", "E 盘").
fn detect_mentioned_non_c_drives(goal_prompt: &str, drives: &[crate::DriveInfo]) -> Vec<String> {
    let lower = goal_prompt.to_lowercase();
    let chars: Vec<char> = lower.chars().collect();
    let mut matched = Vec::new();

    for d in drives {
        let Some(letter) = d.mount_point.chars().next().map(|c| c.to_ascii_lowercase()) else {
            continue;
        };
        if !letter.is_ascii_alphabetic() || letter == 'c' {
            continue;
        }

        let mut found = false;
        for i in 0..chars.len() {
            if chars[i] != letter {
                continue;
            }
            // Avoid matching inside English words like "id:" or "word:"
            if i > 0 && chars[i - 1].is_ascii_alphanumeric() {
                continue;
            }
            let next1 = chars.get(i + 1).copied();
            let next2 = chars.get(i + 2).copied();
            if matches!(next1, Some('盘') | Some(':') | Some('：'))
                || (next1 == Some(' ') && matches!(next2, Some('盘') | Some(':') | Some('：')))
            {
                found = true;
                break;
            }
        }

        if found && !matched.contains(&d.mount_point) {
            matched.push(d.mount_point.clone());
        }
    }

    matched
}

/// Quickly samples top-level directories on a requested non-C drive (bounded for speed).
fn collect_other_drive_detail(mount_point: &str, drive_info: Option<&crate::DriveInfo>) -> (Value, String) {
    let root = Path::new(mount_point);
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Ok(rd) = fs::read_dir(root) {
        for entry in rd.flatten().take(80) {
            let p = entry.path();
            if p.is_dir() && !crate::migrator::is_reparse_point(&p) {
                let name_lower = p
                    .file_name()
                    .map(|n| n.to_string_lossy().to_lowercase())
                    .unwrap_or_default();
                if matches!(
                    name_lower.as_str(),
                    "$recycle.bin" | "system volume information" | "recovery"
                ) {
                    continue;
                }
                dirs.push(p);
            }
        }
    }

    let mut sampled: Vec<(String, u64, usize)> = dirs
        .par_iter()
        .filter_map(|p| {
            let (sz, cnt) = quick_dir_size_bounded(p, 5000);
            if sz >= 20 * 1024 * 1024 {
                Some((p.to_string_lossy().to_string(), sz, cnt))
            } else {
                None
            }
        })
        .collect();
    sampled.sort_by(|a, b| b.1.cmp(&a.1));
    sampled.truncate(12);

    let dir_json: Vec<Value> = sampled
        .iter()
        .map(|(p, sz, cnt)| {
            json!({
                "path": p,
                "size_mb": sz / (1024 * 1024),
                "sampled_files": cnt,
            })
        })
        .collect();

    let total_gb = drive_info.map(|d| d.total_bytes / (1024 * 1024 * 1024)).unwrap_or(0);
    let avail_gb = drive_info.map(|d| d.available_bytes / (1024 * 1024 * 1024)).unwrap_or(0);

    let detail = json!({
        "drive": mount_point,
        "total_gb": total_gb,
        "available_gb": avail_gb,
        "top_directories": dir_json,
    });

    let summary_part = if let Some((top_path, top_sz, _)) = sampled.first() {
        let top_name = Path::new(top_path)
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| top_path.clone());
        format!(
            "{} 剩余 {} GB，发现 {} 个大目录（最大 {} {}）",
            mount_point,
            avail_gb,
            sampled.len(),
            top_name,
            format_gb_mb(*top_sz)
        )
    } else {
        format!("{} 剩余 {} GB，未发现超过 20MB 的一级大目录", mount_point, avail_gb)
    };

    (detail, summary_part)
}

/// Enforces `SafetyGuard` deterministically on every step proposed by the LLM,
/// and normalizes steps into the standard 3-slot flow:
///   1. 空间分析 (analyzer, view-only, at most 1)
///   2. 前往搬家 (migrator, lossless move, at most 1)
///   3. 前往清理 (cleaner/social/duplicates, safe cleanup, at most 1)
/// Plus any safety-overridden steps so guard warnings remain visible.
pub fn enforce_safety_on_goal_steps(
    steps: Vec<GoalPlanStep>,
    guard: &SafetyGuard,
) -> Vec<GoalPlanStep> {
    let mut analyzer_slot: Option<GoalPlanStep> = None;
    let mut migrator_slot: Option<GoalPlanStep> = None;
    let mut cleanup_slot: Option<GoalPlanStep> = None;
    let mut overridden_steps: Vec<GoalPlanStep> = Vec::new();

    for mut step in steps {
        // Auto-infer missing targetTab from action first so read-only analyzer steps are recognized
        if step.target_tab.trim().is_empty() {
            step.target_tab = infer_target_tab_from_action(step.action).to_string();
        }

        let is_read_only_analyzer = step.target_tab == "analyzer";
        let mut overridden = false;
        if !is_read_only_analyzer {
            if let Some(ref p) = step.target_path {
                if !p.trim().is_empty() {
                    if let Err(reason) = guard.check_path(Path::new(p)) {
                        if step.action != DecisionAction::Keep {
                            step.action = DecisionAction::Keep;
                            step.risk_level = RiskLevel::High;
                            step.safety_override_note = Some(format!(
                                "已被内置安全守卫强制拦截为「保留」：{}",
                                reason
                            ));
                            overridden = true;
                        }
                    }
                }
            }
        }

        // Keep safety-overridden steps so the user sees the guard warning
        if overridden {
            overridden_steps.push(step);
            continue;
        }

        // Slot 1: View-only analyzer step (drop duplicate analyzer or filler keep steps)
        if is_read_only_analyzer || step.action == DecisionAction::Keep {
            if is_read_only_analyzer && analyzer_slot.is_none() {
                step.action = DecisionAction::AskUser;
                step.estimated_savings = String::new();
                analyzer_slot = Some(step);
            }
            continue;
        }

        // Slot 2: Lossless migration step (at most 1)
        if step.target_tab == "migrator" || step.action == DecisionAction::MigrateToDrive {
            if migrator_slot.is_none() {
                step.target_tab = "migrator".to_string();
                migrator_slot = Some(step);
            }
            continue;
        }

        // Slot 3: Safe cleanup step (cleaner / social / duplicates, at most 1)
        if cleanup_slot.is_none() {
            cleanup_slot = Some(step);
        }
    }

    let mut result = Vec::with_capacity(3 + overridden_steps.len());
    if let Some(s) = analyzer_slot {
        result.push(s);
    }
    if let Some(s) = migrator_slot {
        result.push(s);
    }
    if let Some(s) = cleanup_slot {
        result.push(s);
    }
    result.extend(overridden_steps);
    result
}

pub fn plan_goal_cleanup(
    goal_prompt: &str,
    settings: &AiSettings,
    guard: &SafetyGuard,
) -> Result<GoalPlanResult, String> {
    if goal_prompt.trim().is_empty() {
        return Err("请描述你的瘦身目标或约束（例如：帮我安全腾出 20GB，不要动工作文档）".to_string());
    }

    let endpoint = &settings.llm;
    let all_drives = list_drives();
    validate_mentioned_drives_exist(goal_prompt, &all_drives)?;
    let mentioned_drives = detect_mentioned_non_c_drives(goal_prompt, &all_drives);
    let is_non_c_only = !mentioned_drives.is_empty() && !mentions_c_drive(goal_prompt);

    let (snapshot, scanned_summary, system_prompt) = if is_non_c_only {
        let mut other_details = Vec::new();
        let mut extra_summaries = Vec::new();
        for mount in &mentioned_drives {
            let drv_info = all_drives.iter().find(|d| &d.mount_point == mount);
            let (detail, part) = collect_other_drive_detail(mount, drv_info);
            other_details.push(detail);
            extra_summaries.push(part);
        }
        let snap = json!({
            "scope": "target_non_c_drives_only",
            "target_drives_detail": other_details,
        });
        let summary = format!("已实测 {}", extra_summaries.join("；"));
        let prompt = r#"你是 Windows 磁盘空间分析顾问。
当前用户**只询问了非 C 盘（如 D 盘 / E 盘）的空间占用情况**，下方快照仅包含目标盘的真实一级大目录采样数据。
请严格围绕用户指定的目标盘回答，**严禁提及、推测或硬凑任何 C 盘目录、C 盘缓存或 C 盘搬家建议**！

严格只输出以下 JSON 对象（不要输出任何额外文字）：
{
  "goalSummary": "极简 1 句话定调（严格不超过 35 字，直答目标盘空间结论）",
  "estimatedTotalSavings": "针对目标盘可安全处理的项预计可释放空间（若仅为只读排查不确定是否删除，请填 视核对结果而定）",
  "findings": [
    {
      "name": "目标盘排行项名称（仅引用快照真实目录）",
      "path": "快照中的真实目录路径",
      "sizeLabel": "真实体积（如：约 6.7 GB）",
      "note": "一句话说明这是什么、为什么占空间（中文）"
    }
  ],
  "steps": [
    {
      "title": "具体行动步骤标题（中文）",
      "action": "ask_user" | "move_to_recycle_bin",
      "targetPath": "来自目标盘真实快照的具体目录路径",
      "estimatedSavings": "该步骤预计释放空间（纯查看分析步骤请填空字符串 \"\"）",
      "riskLevel": "low" | "medium" | "high",
      "reason": "1~2 句精炼理由（不与 goalSummary 重复）",
      "targetTab": "analyzer" | "duplicates"
    }
  ]
}
规则：
1. findings（占用排行前 3）：只输出目标盘排名前 3 的真实目录，按体积从大到小排列，严禁编造路径；
2. steps（处理建议）严格只针对目标盘（1~2 条，宁缺毋滥）：
   - **第 1 条（空间分析·只读查看）**：`targetTab="analyzer"`, `action="ask_user"`, `estimatedSavings=""`，引导用户在「空间分析与瘦身」中下钻查看目标盘最大目录内部构成；
   - **第 2 条（可选·重复文件查重）**：若目标盘存在下载目录、网盘目录或大体积数据目录，可建议用「重复文件查重」(`targetTab="duplicates"`, `action="move_to_recycle_bin"`) 排查该目录或目标盘内的冗余重复副本；
3. **严禁**输出 `targetTab="migrator"` 或 `targetTab="cleaner"`，也严禁在 `goalSummary`、`estimatedTotalSavings`、`findings`、`steps` 中出现任何 C 盘路径或 C 盘数据；
4. 提及软件功能页时，必须使用正式中文菜单名：「空间分析与瘦身」(analyzer)、「重复文件查重」(duplicates)。"#;
        (snap, summary, prompt)
    } else {
        let (mut snap, mut summary) = collect_real_c_drive_snapshot(guard);
        if !mentioned_drives.is_empty() {
            let mut other_details = Vec::new();
            let mut extra_summaries = Vec::new();
            for mount in &mentioned_drives {
                let drv_info = all_drives.iter().find(|d| &d.mount_point == mount);
                let (detail, part) = collect_other_drive_detail(mount, drv_info);
                other_details.push(detail);
                extra_summaries.push(part);
            }
            if let Some(obj) = snap.as_object_mut() {
                obj.insert(
                    "requested_other_drives_detail".to_string(),
                    Value::Array(other_details),
                );
            }
            summary = format!("{}；{}", summary, extra_summaries.join("；"));
        }
        let prompt = r#"你是 Windows 磁盘智能瘦身总顾问。
你会收到用户的一句话需求或约束，以及该电脑的**真实脱敏扫描快照**（默认包含 C 盘缓存、社交软件缓存、休眠文件、其他盘剩余空间及大目录；当用户同时提到 D 盘/E 盘等其他盘时，快照中还会包含 `requested_other_drives_detail` 对应盘符的一级大目录实测排行）。
请严格按「读（先看清事实）+ 写（再安全处置）」两部分输出，并**严格紧扣用户当前提问的目标盘与诉求，严禁编造数据**！

严格只输出以下 JSON 对象（不要输出任何额外文字）：
{
  "goalSummary": "极简 1 句话定调（严格不超过 35 字，直答用户问题，不复述下方明细）",
  "estimatedTotalSavings": "针对相关处置项预计可释放空间（如：约 10.9 GB；若用户仅查询且不建议删则填 视核对结果而定）",
  "findings": [
    {
      "name": "与用户提问最相关的排行项名称（如：Claude-3p 或 用户临时文件）",
      "path": "快照中的真实目录路径（无特定路径可为 null）",
      "sizeLabel": "真实体积（如：约 10.9 GB）",
      "note": "一句话说明这是什么、为什么占空间（中文）"
    }
  ],
  "steps": [
    {
      "title": "具体行动步骤标题（中文）",
      "action": "move_to_recycle_bin" | "migrate_to_drive" | "official_cleanup" | "ask_user" | "keep",
      "targetPath": "来自真实快照的具体目录路径（通用缓存可为 null）",
      "estimatedSavings": "该步骤预计释放空间（纯查看分析步骤请填空字符串 \"\"）",
      "riskLevel": "low" | "medium" | "high",
      "reason": "1~2 句精炼理由（不与 goalSummary 重复）",
      "targetTab": "cleaner" | "social" | "migrator" | "duplicates" | "analyzer"
    }
  ]
}
规则：
1. findings（读·排行前三）：严格只输出与用户当前问题最相关的 **前 3 名**（最多 3 条，按体积从大到小排），只引用快照真实数据，严禁编造路径；
2. steps（处理建议）默认按标准 **3 段式闭环（空间分析 + 前往搬家 + 前往清理）** 输出，严格各司其职、不重复：
   - **第 1 条（空间分析·只读查看）**：`targetTab="analyzer"`, `action="ask_user"`, `estimatedSavings=""`，引导用户先在「空间分析与瘦身」中打开排第一的目标目录确认内部构成；
   - **第 2 条（前往搬家·无损迁移）**：`targetTab="migrator"`, `action="migrate_to_drive"`，从快照中挑出最适合无损搬迁的非系统大目录并写清目标盘（如 D 盘）；仅当快照中 `other_drives` 为空、无可搬家的非系统大目录、或用户明确排除搬家时才可省略；
   - **第 3 条（前往清理·安全清理）**：`targetTab="cleaner"`（若涉及微信/QQ 可用 `"social"`，重复文件可用 `"duplicates"`），`action="move_to_recycle_bin"`，从快照中挑出最安全的缓存或安装包残留项（如日常缓存、更新器残留等）；仅当快照中无可清理缓存或用户明确排除清理时才可省略；
3. 严禁出现重复类型的步骤（最多 1 条空间分析、1 条搬家、1 条清理），也不要把“暂不删除/保持不动”拆成独立步骤（注意事项直接写进对应步骤的 reason 里）；
4. 必须严格遵守用户的排除约束（例如“不动微信聊天记录”“不动工作文档”“不要搬家”）；
5. 提及软件功能页时，必须使用正式中文菜单名：「安全清理」(cleaner)、「微信 / QQ 专清」(social)、「C 盘无损搬家」(migrator)、「重复文件查重」(duplicates)、「空间分析与瘦身」(analyzer)，严禁使用“分析器”“清理器”等英文直译词。"#;
        (snap, summary, prompt)
    };

    let user_payload = json!({
        "user_goal": goal_prompt,
        "real_c_drive_snapshot": snapshot,
    })
    .to_string();

    let schema = json!({
        "type": "object",
        "properties": {
            "goalSummary": { "type": "string", "description": "极简 1 句话定调（不超过 35 字）" },
            "estimatedTotalSavings": { "type": "string", "description": "预计释放空间（如：约 10.9 GB）" },
            "findings": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "name": { "type": "string" },
                        "path": { "type": ["string", "null"] },
                        "sizeLabel": { "type": "string" },
                        "note": { "type": "string" }
                    },
                    "required": ["name", "sizeLabel", "note"]
                }
            },
            "steps": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "title": { "type": "string" },
                        "action": {
                            "type": "string",
                            "enum": ["move_to_recycle_bin", "migrate_to_drive", "official_cleanup", "ask_user", "keep"]
                        },
                        "targetPath": { "type": ["string", "null"] },
                        "estimatedSavings": { "type": "string" },
                        "riskLevel": {
                            "type": "string",
                            "enum": ["low", "medium", "high"]
                        },
                        "reason": { "type": "string" },
                        "targetTab": {
                            "type": "string",
                            "enum": ["cleaner", "social", "migrator", "duplicates", "analyzer"]
                        }
                    },
                    "required": ["title", "action", "estimatedSavings", "riskLevel", "reason", "targetTab"]
                }
            }
        },
        "required": ["goalSummary", "estimatedTotalSavings", "findings", "steps"]
    });

    let parsed: RawGoalPlan = call_llm_structured_with_retry(
        endpoint,
        system_prompt,
        &user_payload,
        "submit_goal_cleanup_plan",
        "提交 C 盘占用排行与安全处理建议方案",
        &schema,
        2,
    )?;

    let safe_steps = enforce_safety_on_goal_steps(parsed.steps, guard);
    let mut top_findings = parsed.findings;
    top_findings.truncate(3);

    Ok(GoalPlanResult {
        goal_summary: parsed.goal_summary,
        estimated_total_savings: parsed.estimated_total_savings,
        scanned_summary,
        findings: top_findings,
        steps: safe_steps,
        model_used: endpoint.model.clone(),
    })
}

// ---------- 2. Natural Language -> Type-Safe Cleanup Query (Uses System 2 LLM, Always Dry-Run) ----------

pub fn plan_natural_language_cleanup(
    user_prompt: &str,
    settings: &AiSettings,
    guard: &SafetyGuard,
) -> Result<NaturalLanguagePlanResult, String> {
    if user_prompt.trim().is_empty() {
        return Err("请输入你的清理需求描述".to_string());
    }
    let endpoint = &settings.llm;
    let user_profile =
        std::env::var("USERPROFILE").unwrap_or_else(|_| r"C:\Users\Administrator".to_string());

    let system_prompt = format!(
        r#"你是 Windows C 盘清理的 Type-Safe 查询编译器。
请将用户的自然语言需求翻译为严格符合以下 JSON Schema 的只读扫描查询对象（不要输出任何额外文字）：
{{
  "rootPath": "要扫描的绝对目录路径（当前用户目录为 {}，例如 {}\Downloads）",
  "minSizeMb": 最小文件体积整数（MB，默认 10）,
  "olderThanDays": 文件距今最小天数整数（0 表示不限时间）,
  "extensions": ["小写扩展名数组，不含点号，如 mp4, exe, zip；为空数组表示不限类型"],
  "dryRun": true,
  "explanation": "用一句中文向用户复述即将扫描的条件"
}}
安全规则：禁止输出 C:\Windows\System32、C:\Program Files 等系统核心路径；dryRun 必须为 true。"#,
        user_profile, user_profile
    );

    let raw_reply = call_chat_completion(endpoint, &system_prompt, user_prompt, true)?;
    let cleaned = extract_json_payload(&raw_reply);
    let mut query: TypeSafeCleanQuery = serde_json::from_str(cleaned).map_err(|e| {
        format!(
            "AI 生成的查询未通过 Type-Safe Schema 校验: {}\n原始输出: {}",
            e,
            raw_reply.chars().take(240).collect::<String>()
        )
    })?;

    query.dry_run = true;
    query.extensions = query
        .extensions
        .into_iter()
        .map(|s| s.trim().trim_start_matches('.').to_lowercase())
        .filter(|s| !s.is_empty())
        .collect();

    execute_typesafe_query(query, guard, &endpoint.model)
}

/// Executes a Type-Safe read-only scan matching `query` while enforcing `SafetyGuard`.
pub fn execute_typesafe_query(
    query: TypeSafeCleanQuery,
    guard: &SafetyGuard,
    model_used: &str,
) -> Result<NaturalLanguagePlanResult, String> {
    let root = Path::new(&query.root_path);
    if !root.exists() || !root.is_dir() {
        return Err(format!("查询目标目录不存在: {}", query.root_path));
    }
    guard.check_path(root)?;

    let min_bytes = query.min_size_mb.saturating_mul(1024 * 1024);
    let cutoff = if query.older_than_days > 0 {
        SystemTime::now().checked_sub(Duration::from_secs(query.older_than_days * 86400))
    } else {
        None
    };

    let mut total_count = 0u64;
    let mut total_bytes = 0u64;
    let mut all_paths = Vec::new();
    let mut preview: Vec<ScannedFile> = Vec::new();

    for entry in WalkDir::new(root)
        .follow_links(false)
        .skip_hidden(false)
        .into_iter()
        .flatten()
    {
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        if !guard.is_safe(&path) {
            continue;
        }
        if !query.extensions.is_empty() {
            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|s| s.to_lowercase())
                .unwrap_or_default();
            if !query.extensions.contains(&ext) {
                continue;
            }
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let size = meta.len();
        if size < min_bytes {
            continue;
        }
        if let Some(cut) = cutoff {
            if let Ok(mtime) = meta.modified() {
                if mtime > cut {
                    continue;
                }
            }
        }

        total_count = total_count.saturating_add(1);
        total_bytes = total_bytes.saturating_add(size);
        let p_str = path.to_string_lossy().to_string();
        all_paths.push(p_str.clone());

        let modified_at = meta.modified().ok().map(|t| {
            let dt: DateTime<Local> = t.into();
            dt.format("%Y-%m-%d %H:%M").to_string()
        });

        if preview.len() < MAX_PREVIEW_FILES {
            preview.push(ScannedFile {
                path: p_str,
                size_bytes: size,
                modified_at,
            });
        } else if let Some((min_idx, min_item)) = preview
            .iter()
            .enumerate()
            .min_by_key(|(_, f)| f.size_bytes)
        {
            if size > min_item.size_bytes {
                preview[min_idx] = ScannedFile {
                    path: p_str,
                    size_bytes: size,
                    modified_at,
                };
            }
        }
    }

    preview.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes));

    Ok(NaturalLanguagePlanResult {
        query,
        matched_files: preview,
        total_matched_count: total_count,
        total_matched_bytes: total_bytes,
        all_matched_paths: all_paths,
        model_used: model_used.to_string(),
    })
}

// ---------- 3. LLM C-Drive Health Report (Uses System 2 LLM) ----------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawHealthReport {
    score: u8,
    headline: String,
    recommendations: Vec<AiRecommendation>,
}

pub fn generate_health_report(
    settings: &AiSettings,
    guard: &SafetyGuard,
) -> Result<AiHealthReport, String> {
    let endpoint = &settings.llm;
    let (snapshot, scanned_summary) = collect_real_c_drive_snapshot(guard);

    let system_prompt = r#"你是 Windows C 盘深度健康体检顾问。
根据用户电脑 C 盘的**真实脱敏扫描快照**（包含磁盘容量、休眠文件、日常缓存、微信/QQ 缓存以及真实大目录路径），严格只输出以下 JSON 对象：
{
  "score": 0 到 100 的健康评分整数,
  "headline": "一句切中要害的 C 盘健康诊断总结（中文，点出最大空间占用元凶）",
  "recommendations": [
    {
      "title": "具体建议标题（如：无损搬家某大目录到 D 盘 / 关闭休眠文件）",
      "action": "keep" | "move_to_recycle_bin" | "migrate_to_drive" | "official_cleanup" | "ask_user",
      "estimatedSavings": "基于真实数据的预计释放空间（如：约 12.4 GB）",
      "reason": "结合真实数据的简明原因说明",
      "targetTab": "cleaner" | "social" | "migrator" | "duplicates" | "analyzer",
      "targetPath": "对应的真实目录路径（无特定目录时填 null）"
    }
  ]
}
请给出 3 条按收益/安全比排序的实用建议，必须基于快照里的真实数据；提及软件页面时统一使用正式中文名：「安全清理」「微信 / QQ 专清」「C 盘无损搬家」「重复文件查重」「空间分析与瘦身」，不要使用“分析器”等直译词。"#;

    let schema = json!({
        "type": "object",
        "properties": {
            "score": { "type": "integer", "minimum": 0, "maximum": 100 },
            "headline": { "type": "string" },
            "recommendations": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "title": { "type": "string" },
                        "action": {
                            "type": "string",
                            "enum": ["keep", "move_to_recycle_bin", "migrate_to_drive", "official_cleanup", "ask_user"]
                        },
                        "estimatedSavings": { "type": "string" },
                        "reason": { "type": "string" },
                        "targetTab": {
                            "type": "string",
                            "enum": ["cleaner", "social", "migrator", "duplicates", "analyzer"]
                        },
                        "targetPath": { "type": ["string", "null"] }
                    },
                    "required": ["title", "action", "estimatedSavings", "reason", "targetTab"]
                }
            }
        },
        "required": ["score", "headline", "recommendations"]
    });

    let mut parsed: RawHealthReport = call_llm_structured_with_retry(
        endpoint,
        system_prompt,
        &snapshot.to_string(),
        "submit_health_report",
        "提交 C 盘深度健康体检评分与前 3 项瘦身建议",
        &schema,
        2,
    )?;
    for rec in &mut parsed.recommendations {
        if rec.target_tab.trim().is_empty() {
            rec.target_tab = infer_target_tab_from_action(rec.action).to_string();
        }
    }

    Ok(AiHealthReport {
        score: parsed.score.min(100),
        headline: parsed.headline,
        scanned_summary,
        recommendations: parsed.recommendations,
        model_used: endpoint.model.clone(),
    })
}

// ---------- 4. C-Drive Root Directory Plain-Chinese Guide (LLM) ----------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawRootDirExplainResponse {
    items: Vec<RootDirExplanation>,
}

fn is_standard_windows_root_dir(name: &str) -> bool {
    matches!(
        name.to_lowercase().as_str(),
        "windows"
            | "users"
            | "program files"
            | "program files (x86)"
            | "programdata"
            | "recovery"
            | "perflogs"
            | "$recycle.bin"
            | "system volume information"
    )
}

pub fn explain_root_directories(
    dirs: &[DirectoryEntrySummary],
    settings: &AiSettings,
    guard: &SafetyGuard,
) -> Result<Vec<RootDirExplanation>, String> {
    if dirs.is_empty() {
        return Ok(vec![]);
    }
    let endpoint = &settings.llm;

    let dir_payload: Vec<Value> = dirs
        .iter()
        .take(12)
        .map(|d| {
            let mut obj = json!({
                "name": d.name,
                "path": d.path,
                "size_mb": d.size_bytes / (1024 * 1024),
                "file_count": d.file_count,
                "protected_by_guard": guard.check_path(Path::new(&d.path)).is_err(),
            });
            // For non-standard root directories (e.g. EdgeViewCache), attach anonymized file sample
            if !is_standard_windows_root_dir(&d.name) {
                let p = Path::new(&d.path);
                if p.exists() {
                    let meta = summarize_directory_metadata(p);
                    obj["non_standard_sample"] = meta;
                }
            }
            obj
        })
        .collect();

    let system_prompt = r#"你是 Windows C 盘存储科普与安全顾问。
用户扫描了 C 盘根目录下的所有一级文件夹。请用通俗易懂的中文，向普通电脑用户逐个解释每个目录的真实用途、是由什么软件或系统机制产生的、以及能不能清理或搬家。
严格只输出以下 JSON 对象（不要输出任何额外文字）：
{
  "items": [
    {
      "name": "原样返回目录名",
      "path": "原样返回目录路径",
      "roleTag": "简短性质标签（4~6字，如：系统核心、软件本体、主要清理区、第三方缓存、系统日志）",
      "riskLevel": "low" | "medium" | "high",
      "explanation": "1~2 句通俗白话解释：它是干什么的、由什么产生的（中文）",
      "suggestion": "一句明确建议：严禁删除 / 勿直接删，建议卸载或搬家 / 可重点扫描清理 / 可用 AI 鉴定后决定"
    }
  ]
}
注意：对于 protected_by_guard 为 true 的目录，riskLevel 必须是 "high"，且建议必须强调禁止直接删除。"#;

    let schema = json!({
        "type": "object",
        "properties": {
            "items": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "name": { "type": "string" },
                        "path": { "type": "string" },
                        "roleTag": { "type": "string" },
                        "riskLevel": {
                            "type": "string",
                            "enum": ["low", "medium", "high"]
                        },
                        "explanation": { "type": "string" },
                        "suggestion": { "type": "string" }
                    },
                    "required": ["name", "path", "roleTag", "riskLevel", "explanation", "suggestion"]
                }
            }
        },
        "required": ["items"]
    });

    let parsed: RawRootDirExplainResponse = call_llm_structured_with_retry(
        endpoint,
        system_prompt,
        &json!({ "c_root_directories": dir_payload }).to_string(),
        "submit_root_dir_guide",
        "提交 C 盘根目录用途与风险图鉴",
        &schema,
        2,
    )?;

    // Deterministic SafetyGuard enforcement
    let safe_items = parsed
        .items
        .into_iter()
        .map(|mut item| {
            if guard.check_path(Path::new(&item.path)).is_err() {
                item.risk_level = RiskLevel::High;
                if !item.role_tag.contains("禁") && !item.role_tag.contains("核心") {
                    item.role_tag = "系统保护 · 禁删".to_string();
                }
            }
            item
        })
        .collect();

    Ok(safe_items)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn normalizes_chat_and_systemone_urls() {
        assert_eq!(
            normalize_chat_endpoint("https://api.deepseek.com"),
            "https://api.deepseek.com/v1/chat/completions"
        );
        assert_eq!(
            normalize_systemone_endpoint("https://trial.cn-beijing.maas.aliyuncs.com"),
            "https://trial.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/systemone"
        );
        assert_eq!(
            normalize_systemone_endpoint(
                "https://trial.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/systemone"
            ),
            "https://trial.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/systemone"
        );
    }

    #[test]
    fn parses_systemone_answers_cleanly() {
        let answers = json!({
            "safe_to_delete": { "type": "noul", "noul": 0.91 },
            "category": { "type": "choice", "choice": "cache_temp", "confidence": 0.94 },
            "action": { "type": "choice", "choice": "move_to_recycle_bin", "confidence": 0.93 },
            "risk_score": { "type": "score", "score": 0.25, "confidence": 0.9 }
        });
        let verdict = parse_systemone_directory_answers(
            r"C:\Users\Demo\AppData\Local\Temp",
            &answers,
            "decision-model-preview",
        )
        .unwrap();

        assert_eq!(verdict.action, DecisionAction::MoveToRecycleBin);
        assert_eq!(verdict.risk_level, RiskLevel::Low);
        assert_eq!(verdict.safe_probability, Some(0.91));
        assert_eq!(verdict.risk_score, Some(0.25));
    }

    #[test]
    fn strips_markdown_json_fences() {
        let raw = "```json\n{\"a\": 1}\n```";
        assert_eq!(extract_json_payload(raw), "{\"a\": 1}");
    }

    #[test]
    fn safety_guard_overrides_unsafe_ai_verdict() {
        let guard = SafetyGuard::new(vec![]);
        let hallucinated = AiDirectoryVerdict {
            path: r"C:\Windows\System32".to_string(),
            app_owner: "Fake".to_string(),
            risk_level: RiskLevel::Low,
            action: DecisionAction::MoveToRecycleBin,
            confidence: 1.5,
            safe_probability: Some(0.99),
            risk_score: Some(0.1),
            summary: "Unsafe".to_string(),
            side_effects: "None".to_string(),
            safety_override_note: None,
            model_used: "decision-model-preview".to_string(),
        };

        let safe = enforce_safety_on_verdict(hallucinated, &guard);
        assert_eq!(safe.action, DecisionAction::Keep);
        assert_eq!(safe.risk_level, RiskLevel::High);
        assert_eq!(safe.confidence, 1.0);
        assert!(safe.safety_override_note.is_some());
    }

    #[test]
    fn typesafe_query_executes_dry_run_and_filters_extensions() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join("setup.exe"), vec![0u8; 2 * 1024 * 1024]).unwrap();
        fs::write(dir.path().join("notes.txt"), vec![0u8; 2 * 1024 * 1024]).unwrap();
        fs::write(dir.path().join("tiny.exe"), vec![0u8; 1024]).unwrap();

        let query = TypeSafeCleanQuery {
            root_path: dir.path().to_string_lossy().to_string(),
            min_size_mb: 1,
            older_than_days: 0,
            extensions: vec!["exe".to_string()],
            dry_run: true,
            explanation: "Find exe >= 1MB".to_string(),
        };

        let guard = SafetyGuard::new(vec![]);
        let res = execute_typesafe_query(query, &guard, "deepseek-flash").unwrap();
        assert_eq!(res.total_matched_count, 1);
        assert!(res.matched_files[0].path.ends_with("setup.exe"));
        assert!(dir.path().join("setup.exe").exists());
    }

    #[test]
    fn goal_plan_safety_guard_blocks_protected_paths() {
        let guard = SafetyGuard::new(vec![]);
        let steps = vec![GoalPlanStep {
            title: "危险测试".to_string(),
            action: DecisionAction::MoveToRecycleBin,
            target_path: Some(r"C:\Windows\System32".to_string()),
            estimated_savings: "5 GB".to_string(),
            risk_level: RiskLevel::Low,
            reason: "测试".to_string(),
            target_tab: "cleaner".to_string(),
            safety_override_note: None,
        }];
        let safe = enforce_safety_on_goal_steps(steps, &guard);
        assert_eq!(safe[0].action, DecisionAction::Keep);
        assert_eq!(safe[0].risk_level, RiskLevel::High);
        assert!(safe[0].safety_override_note.is_some());
    }

    #[test]
    fn goal_plan_deduplicates_extra_analyzer_and_keep_steps() {
        let guard = SafetyGuard::new(vec![]);
        let steps = vec![
            GoalPlanStep {
                title: "第1条空间分析".to_string(),
                action: DecisionAction::AskUser,
                target_path: Some(r"C:\Users\Demo\AppData\Local\Foo".to_string()),
                estimated_savings: "0 GB".to_string(),
                risk_level: RiskLevel::Low,
                reason: "先确认".to_string(),
                target_tab: "analyzer".to_string(),
                safety_override_note: None,
            },
            GoalPlanStep {
                title: "重复的第2条暂不删除".to_string(),
                action: DecisionAction::Keep,
                target_path: Some(r"C:\Users\Demo\AppData\Local\Foo".to_string()),
                estimated_savings: "".to_string(),
                risk_level: RiskLevel::Low,
                reason: "暂不删除".to_string(),
                target_tab: "analyzer".to_string(),
                safety_override_note: None,
            },
            GoalPlanStep {
                title: "无损搬家到 D 盘".to_string(),
                action: DecisionAction::MigrateToDrive,
                target_path: Some(r"C:\Users\Demo\AppData\Local\Foo".to_string()),
                estimated_savings: "约 10 GB".to_string(),
                risk_level: RiskLevel::Medium,
                reason: "真正操作".to_string(),
                target_tab: "migrator".to_string(),
                safety_override_note: None,
            },
        ];
        let cleaned = enforce_safety_on_goal_steps(steps, &guard);
        assert_eq!(cleaned.len(), 2);
        assert_eq!(cleaned[0].target_tab, "analyzer");
        assert_eq!(cleaned[0].estimated_savings, "");
        assert_eq!(cleaned[1].target_tab, "migrator");
    }

    #[test]
    fn tolerant_deserialization_infers_missing_target_tab_and_parses_tool_calls() {
        let fc_response = json!({
            "choices": [{
                "message": {
                    "role": "assistant",
                    "content": null,
                    "tool_calls": [{
                        "id": "call_1",
                        "type": "function",
                        "function": {
                            "name": "submit_goal_cleanup_plan",
                            "arguments": "{\"goalSummary\":\"测试\",\"steps\":[{\"title\":\"搬家\",\"action\":\"migrate_to_drive\",\"estimatedSavings\":\"10 GB\",\"riskLevel\":\"medium\",\"reason\":\"测试\"}]}"
                        }
                    }]
                }
            }]
        });

        let args = extract_structured_from_chat_response(&fc_response).unwrap();
        let parsed: RawGoalPlan = serde_json::from_str(&args).unwrap();
        let guard = SafetyGuard::new(vec![]);
        let steps = enforce_safety_on_goal_steps(parsed.steps, &guard);
        assert_eq!(steps.len(), 1);
        assert_eq!(steps[0].target_tab, "migrator");
    }

    #[test]
    fn goal_plan_normalizes_to_standard_three_slot_order() {
        let guard = SafetyGuard::new(vec![]);
        let steps = vec![
            GoalPlanStep {
                title: "清理缓存 1".to_string(),
                action: DecisionAction::MoveToRecycleBin,
                target_path: None,
                estimated_savings: "约 5 GB".to_string(),
                risk_level: RiskLevel::Low,
                reason: "日常缓存".to_string(),
                target_tab: "cleaner".to_string(),
                safety_override_note: None,
            },
            GoalPlanStep {
                title: "清理缓存 2（应被去重）".to_string(),
                action: DecisionAction::MoveToRecycleBin,
                target_path: None,
                estimated_savings: "约 1 GB".to_string(),
                risk_level: RiskLevel::Low,
                reason: "重复清理槽位".to_string(),
                target_tab: "social".to_string(),
                safety_override_note: None,
            },
            GoalPlanStep {
                title: "无损搬家到 D 盘".to_string(),
                action: DecisionAction::MigrateToDrive,
                target_path: Some(r"C:\Users\Demo\AppData\Local\BigApp".to_string()),
                estimated_savings: "约 10 GB".to_string(),
                risk_level: RiskLevel::Medium,
                reason: "搬家".to_string(),
                target_tab: "migrator".to_string(),
                safety_override_note: None,
            },
            GoalPlanStep {
                title: "空间分析确认".to_string(),
                action: DecisionAction::AskUser,
                target_path: Some(r"C:\Users\Demo\AppData\Local\BigApp".to_string()),
                estimated_savings: "10 GB".to_string(),
                risk_level: RiskLevel::Low,
                reason: "先看再动".to_string(),
                target_tab: "analyzer".to_string(),
                safety_override_note: None,
            },
        ];

        let normalized = enforce_safety_on_goal_steps(steps, &guard);
        assert_eq!(normalized.len(), 3);
        assert_eq!(normalized[0].target_tab, "analyzer");
        assert_eq!(normalized[0].estimated_savings, "");
        assert_eq!(normalized[1].target_tab, "migrator");
        assert_eq!(normalized[2].target_tab, "cleaner");
    }

    #[test]
    fn detects_mentioned_non_c_drives_and_allows_readonly_root_analysis() {
        let drives = vec![
            crate::DriveInfo {
                mount_point: "C:\\".to_string(),
                total_bytes: 400 * 1024 * 1024 * 1024,
                available_bytes: 190 * 1024 * 1024 * 1024,
            },
            crate::DriveInfo {
                mount_point: "D:\\".to_string(),
                total_bytes: 500 * 1024 * 1024 * 1024,
                available_bytes: 138 * 1024 * 1024 * 1024,
            },
        ];

        assert_eq!(
            detect_mentioned_non_c_drives("我想查询D盘空间目录占用空间最大的目录", &drives),
            vec!["D:\\".to_string()]
        );
        assert!(!mentions_c_drive("我想查询D盘空间目录占用空间最大的目录"));
        assert!(mentions_c_drive("把C盘大文件搬家到D盘"));
        assert!(validate_mentioned_drives_exist("我想查询D盘空间", &drives).is_ok());
        let missing_err = validate_mentioned_drives_exist("我想查询F盘空间", &drives).unwrap_err();
        assert!(missing_err.contains("F 盘"));
        assert!(detect_mentioned_non_c_drives("帮我清理 C 盘，不要动 id: 123", &drives).is_empty());

        // Read-only analyzer step on D:\ must NOT trigger SafetyGuard High-risk override
        let guard = SafetyGuard::new(vec![]);
        let steps = vec![
            GoalPlanStep {
                title: "在空间分析中查看 D 盘".to_string(),
                action: DecisionAction::AskUser,
                target_path: Some("D:\\".to_string()),
                estimated_savings: String::new(),
                risk_level: RiskLevel::Low,
                reason: "只读查看".to_string(),
                target_tab: "analyzer".to_string(),
                safety_override_note: None,
            },
            GoalPlanStep {
                title: "删除 D 盘根目录".to_string(),
                action: DecisionAction::MoveToRecycleBin,
                target_path: Some("D:\\".to_string()),
                estimated_savings: "100 GB".to_string(),
                risk_level: RiskLevel::Low,
                reason: "非法操作".to_string(),
                target_tab: "cleaner".to_string(),
                safety_override_note: None,
            },
        ];
        let checked = enforce_safety_on_goal_steps(steps, &guard);
        assert_eq!(checked.len(), 2);
        assert_eq!(checked[0].target_tab, "analyzer");
        assert!(checked[0].safety_override_note.is_none());
        assert_eq!(checked[0].risk_level, RiskLevel::Low);
        assert!(checked[1].safety_override_note.is_some());
        assert_eq!(checked[1].action, DecisionAction::Keep);
    }
}
