package com.lianyue.studyguard.mobile

import android.content.Context
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONException
import java.io.IOException
import java.io.InterruptedIOException
import java.net.HttpURLConnection
import java.net.Proxy
import java.net.SocketTimeoutException
import java.net.URL

// StudyGuard 5.3 · 手机端三级推理大脑（不强依赖 GMS / Gemini Nano）
// Tier 1: Kotlin 本地规则与轻量统计分类/整理（100% 离线可用）
// Tier 2: 设备端侧小模型（自动探测 ML Kit GenAI / AICore 或本机 OpenAI 兼容端点）
// Tier 3: 电脑端 Local AI（深度学习、长期记忆与项目规划）
enum class CaptureKind(val label: String, val tag: String) {
    LIFE_EVENT("生活事件", "life_event"),
    TASK("行动任务", "task"),
    KNOWLEDGE("知识点", "knowledge"),
    IDEA("灵感随记", "idea"),
}

data class CapabilityReport(
    val tier1Ready: Boolean,
    val tier2Available: Boolean,
    val tier2Provider: String,
    val tier3Configured: Boolean,
    val mlKitLinkageFailed: Boolean = false,
) {
    fun summaryText(): String {
        val t2 = when {
            tier2Available -> "已配置（$tier2Provider，未验证推理）"
            mlKitLinkageFailed -> "ML Kit 依赖加载失败（使用 Tier 1）"
            else -> "未检测到（自动使用 Tier 1 本地引擎）"
        }
        val t3 = if (tier3Configured) "已配对 PC" else "未配对（离线独立运行）"
        return "Tier 1 本地引擎：✓ 可用\nTier 2 端侧模型：$t2\nTier 3 电脑 AI：$t3"
    }
}

data class StructuredNote(
    val kind: CaptureKind,
    val title: String,
    val direction: String,
    val bullets: List<String>,
    val reviewQuestion: String,
    val markdown: String,
    val usedTier: String,
)

object OnDeviceBrain {
    private const val TAG = "StudyGuardOnDeviceAI"

    private val LIFE_KEYWORDS = listOf(
        "感冒", "发烧", "生病", "不舒服", "头疼", "失眠", "没睡好", "熬夜",
        "出差", "旅行", "回家", "请假", "加班", "体检", "医院", "ddl", "截止"
    )
    private val TASK_KEYWORDS = listOf(
        "待办", "todo", "记得", "需要完成", "明天前", "今天要", "提交", "修复",
        "实现", "重构", "实验", "作业", "复习", "买", "预约", "发邮件", "打卡"
    )
    private val KNOWLEDGE_KEYWORDS = listOf(
        "原理", "机制", "算法", "索引", "事务", "并发", "协议", "架构", "本质",
        "概念", "公式", "定理", "推导", "区别", "为什么", "因为", "所以", "总结",
        "http", "tcp", "sql", "b+tree", "mvcc", "fsrs", "transformer", "attention"
    )
    private val DIRECTION_RULES = listOf(
        "数据库" to listOf("数据库", "sql", "索引", "b+tree", "mvcc", "事务", "mysql", "postgres", "sqlite", "redis"),
        "算法与数据结构" to listOf("算法", "动态规划", "dp", "二叉树", "图论", "贪心", "二分", "复杂度", "leetcode"),
        "系统与网络" to listOf("tcp", "udp", "http", "操作系统", "进程", "线程", "锁", "内存", "linux", "内核", "分布式"),
        "AI 与机器学习" to listOf("模型", "llm", "transformer", "attention", "梯度", "微调", "rag", "embedding", "prompt", "ai"),
        "移动与前端" to listOf("android", "kotlin", "compose", "react", "vue", "css", "typescript", "javascript", "dom"),
        "语言与写作" to listOf("英语", "单词", "语法", "阅读", "写作", "论文", "翻译"),
        "数学基础" to listOf("微积分", "线代", "概率", "统计", "矩阵", "贝叶斯", "期望", "方差"),
    )

    internal enum class MlKitStatus { MISSING, PRESENT, MISSING_DEPENDENCY }

    // Presence is not a successful inference. Do not execute any optional class initializer.
    internal fun probeMlKit(loader: ClassLoader? = OnDeviceBrain::class.java.classLoader): MlKitStatus {
        return try {
            Class.forName("com.google.mlkit.genai.prompt.Generation", false, loader)
            MlKitStatus.PRESENT
        } catch (missing: ClassNotFoundException) {
            if (missing.cause != null) throw missing
            MlKitStatus.MISSING
        } catch (broken: NoClassDefFoundError) {
            val cause = broken.cause
            if (cause !is ClassNotFoundException || cause.cause != null) throw broken
            MlKitStatus.MISSING_DEPENDENCY
        }
    }

    fun probeCapabilities(context: Context): CapabilityReport {
        val prefs = Prefs(context)
        val hasLocalLoopbackLlm = localEndpoint(prefs.localLlmUrl) != null
        val mlKit = if (hasLocalLoopbackLlm) null else probeMlKit()
        val tier2Available = hasLocalLoopbackLlm || mlKit == MlKitStatus.PRESENT
        val tier2Provider = when {
            hasLocalLoopbackLlm -> "本机小模型端点"
            mlKit == MlKitStatus.PRESENT -> "ML Kit GenAI 类已检测到"
            else -> "无"
        }
        val tier3Configured = prefs.pcLanUrl.isNotBlank() && prefs.pcToken.isNotBlank()
        return CapabilityReport(
            tier1Ready = true,
            tier2Available = tier2Available,
            tier2Provider = tier2Provider,
            tier3Configured = tier3Configured,
            mlKitLinkageFailed = mlKit == MlKitStatus.MISSING_DEPENDENCY,
        )
    }

    // Match the whole address, then rebuild using a literal IP. No DNS, userinfo or arbitrary path.
    private val endpointPattern = Regex(
        """(?i:http://(?:localhost|127\.0\.0\.1))(?::([0-9]{1,5}))?(?:/v1(?:/chat/completions)?)?/?"""
    )

    internal fun localEndpoint(raw: String): String? {
        val match = endpointPattern.matchEntire(raw.trim()) ?: return null
        val port = match.groups[1]?.value?.toInt() ?: 80
        if (port !in 1..65535) return null
        return "http://127.0.0.1:$port/v1/chat/completions"
    }

    fun classifyKind(rawText: String): CaptureKind {
        val lower = rawText.trim().lowercase()
        if (lower.isBlank()) return CaptureKind.IDEA
        val lifeScore = LIFE_KEYWORDS.count { lower.contains(it) }
        val taskScore = TASK_KEYWORDS.count { lower.contains(it) }
        val knowScore = KNOWLEDGE_KEYWORDS.count { lower.contains(it) }
        return when {
            lifeScore > 0 && lifeScore >= taskScore && lifeScore >= knowScore -> CaptureKind.LIFE_EVENT
            knowScore > 0 && knowScore >= taskScore -> CaptureKind.KNOWLEDGE
            taskScore > 0 -> CaptureKind.TASK
            lower.length >= 60 && (lower.contains("http://") || lower.contains("https://")) -> CaptureKind.KNOWLEDGE
            else -> CaptureKind.IDEA
        }
    }

    fun detectDirection(rawText: String): String {
        val lower = rawText.lowercase()
        for ((dir, words) in DIRECTION_RULES) {
            if (words.any { lower.contains(it) }) return dir
        }
        return "通用成长"
    }

    fun generateOfflineReviewQuestion(title: String, content: String): String {
        val cleanTitle = title.trim().ifBlank { "这个知识点" }
        val lower = content.lowercase()
        return when {
            lower.contains("区别") || lower.contains("对比") -> "「$cleanTitle」中提到的核心区别是什么？各自适用什么场景？"
            lower.contains("为什么") || lower.contains("原因") -> "请用自己的话解释「$cleanTitle」背后的根本原因："
            lower.contains("步骤") || lower.contains("流程") -> "请复述「$cleanTitle」的关键步骤，并说明最容易出错的一环："
            else -> "请用 2 分钟大白话讲清「$cleanTitle」的核心原理，并举一个具体例子："
        }
    }

    fun structureNote(context: Context, rawText: String): StructuredNote {
        val cleaned = rawText.trim().replace(Regex("\\s+"), " ")
        val endpoint = localEndpoint(Prefs(context).localLlmUrl)
        if (endpoint != null) {
            val llmResult = tryLocalLoopbackLlm(endpoint, cleaned)
            if (llmResult != null) return llmResult
        }
        return structureWithTier1(cleaned)
    }

    private fun structureWithTier1(cleaned: String): StructuredNote {
        val kind = classifyKind(cleaned)
        val direction = detectDirection(cleaned)
        val sentences = cleaned
            .split(Regex("[。！？!?\\n;；]+"))
            .map { it.trim() }
            .filter { it.length >= 3 }
        val title = (sentences.firstOrNull() ?: cleaned)
            .replace(Regex("https?://\\S+"), "")
            .trim()
            .take(26)
            .ifBlank { "${direction}随记" }
        val bullets = if (sentences.size > 1) sentences.take(5) else listOf(cleaned.take(180))
        val question = if (kind == CaptureKind.KNOWLEDGE) generateOfflineReviewQuestion(title, cleaned) else ""
        val md = buildString {
            append("【${kind.label} · $direction】$title\n")
            for (b in bullets) append("- $b\n")
            if (question.isNotBlank()) append("自测题：$question")
        }.trim()
        return StructuredNote(
            kind = kind,
            title = title,
            direction = direction,
            bullets = bullets,
            reviewQuestion = question,
            markdown = md,
            usedTier = "Tier1-Local",
        )
    }

    // Tier 2 可选增强：当手机本地运行了 OpenAI 兼容小模型服务（如 Termux llama-server）时自动调用，失败无缝退回 Tier 1
    internal fun <T> withLocalFallback(report: (String) -> Unit, operation: () -> T): T? {
        return try {
            operation()
        } catch (failure: IOException) {
            if (Thread.currentThread().isInterrupted ||
                (failure is InterruptedIOException && failure !is SocketTimeoutException)) throw failure
            report("Local Tier 2 request failed; using Tier 1")
            null
        } catch (_: JSONException) {
            report("Invalid local Tier 2 response; using Tier 1")
            null
        }
    }

    private fun tryLocalLoopbackLlm(endpoint: String, text: String): StructuredNote? =
        withLocalFallback({ Log.w(TAG, it) }) {
            val reqBody = JSONObject().apply {
                put("model", "local")
                put("temperature", 0.2)
                put("max_tokens", 260)
                put("messages", JSONArray().apply {
                    put(JSONObject().apply {
                        put("role", "system")
                        put("content", "你是端侧笔记整理助手。把用户输入整理为 JSON：{\"kind\":\"knowledge|task|life_event|idea\",\"title\":\"<=20字\",\"direction\":\"学习方向\",\"bullets\":[\"要点1\"],\"reviewQuestion\":\"若为知识则给1道复习题，否则空\"}")
                    })
                    put(JSONObject().apply {
                        put("role", "user")
                        put("content", text.take(800))
                    })
                })
            }.toString()
            val conn = (URL(endpoint).openConnection(Proxy.NO_PROXY) as HttpURLConnection).apply {
                instanceFollowRedirects = false
                requestMethod = "POST"
                doOutput = true
                connectTimeout = 1500
                readTimeout = 6000
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
            }
            val body = try {
                conn.outputStream.use { it.write(reqBody.toByteArray(Charsets.UTF_8)) }
                if (conn.responseCode !in 200..299) throw IOException("Local provider rejected request")
                conn.inputStream.bufferedReader().use { it.readText() }
            } finally {
                conn.disconnect()
            }
            val content = JSONObject(body)
                .optJSONArray("choices")
                ?.optJSONObject(0)
                ?.optJSONObject("message")
                ?.optString("content", "")
                ?.trim()
                .orEmpty()
            val jsonStart = content.indexOf('{')
            val jsonEnd = content.lastIndexOf('}')
            if (jsonStart < 0 || jsonEnd <= jsonStart) throw JSONException("Expected a local note object")
            val parsed = JSONObject(content.substring(jsonStart, jsonEnd + 1))
            val kind = when (parsed.optString("kind", "").lowercase()) {
                "life_event" -> CaptureKind.LIFE_EVENT
                "task" -> CaptureKind.TASK
                "knowledge" -> CaptureKind.KNOWLEDGE
                else -> CaptureKind.IDEA
            }
            val title = parsed.optString("title", "").trim().take(28).ifBlank { text.take(22) }
            val direction = parsed.optString("direction", "").trim().ifBlank { detectDirection(text) }
            val bArr = parsed.optJSONArray("bullets") ?: JSONArray()
            val bullets = mutableListOf<String>()
            for (i in 0 until bArr.length()) {
                val b = bArr.optString(i, "").trim()
                if (b.isNotBlank()) bullets += b
            }
            if (bullets.isEmpty()) bullets += text.take(180)
            val q = parsed.optString("reviewQuestion", "").trim()
                .ifBlank { if (kind == CaptureKind.KNOWLEDGE) generateOfflineReviewQuestion(title, text) else "" }
            val md = buildString {
                append("【${kind.label} · $direction】$title\n")
                for (b in bullets) append("- $b\n")
                if (q.isNotBlank()) append("自测题：$q")
            }.trim()
            StructuredNote(kind, title, direction, bullets, q, md, usedTier = "Tier2-OnDeviceLLM")
        }
}
