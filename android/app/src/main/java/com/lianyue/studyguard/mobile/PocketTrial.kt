package com.lianyue.studyguard.mobile

import java.util.UUID

/** Device-private pilot; neither an evaluator nor a network DTO. */
internal object PocketTrial {
    const val BANK = "pocket-local-1"
    const val DAY = 86400000L
    data class Set(val id: String, val practice: String, val transfer: String, val prompt: String, val reference: String)
    val bank = listOf(
        Set("rule-a", "模拟包装：封口松且二次检查仍松→复核；只换外盒且封口稳→放行。在纸上写出可执行的判断分支，再构造一个会推翻规则的样本。",
            "换场景·档案归类：编号不符且复核仍不符→人工核对；重新编号且正文一致→放行。若两种情况同时出现怎么办？写判断、反例和进一步检查。",
            "有没有一种情况同时符合两条规则？先分清已知和假设。", "可以先判断是否重新编号，再检查正文和原始记录；矛盾样例可暂缓判定。答案不唯一。"),
        Set("rule-b", "模拟零件：边缘缺口在两次转向观察后仍出现→复核；反光随角度消失→放行。写一条初筛规则，说明在哪种情况下规则不可靠。",
            "换场景·书目匹配：作者与编号均不同→复核；仅封面更新且编号一致→放行。编号沿用但作者变了怎么办？说明可执行判断、替代解释和检查。",
            "面对证据冲突，什么额外观察能区分两种解释？", "同编号可能代表再版或记录错误；可比对版次和原始登记。说明取舍即可，不设唯一标签。"),
        Set("counter-a", "模拟计数器：连续读数突然多一格。提出两种原因，写一个能区分两者的小实验，并说明一种会让实验失效的情况。",
            "换场景·预约日历：升级后同一时段偶有两个提醒。请提出两个可区分的解释，给出对照实验和推翻你首选判断的结果。",
            "若第一种解释不对，你预期会看到什么不同结果？", "可能是重复预约或同一条提醒被重复发送。查唯一事件、匹配触发来源是一种思路；结果不足时保持未知。"),
        Set("counter-b", "模拟分拣：同一批盒子在入口和出口计数不同。提出两种原因，一次低成本的对照检查，以及一种不能得出结论的结果。",
            "换场景·灯光记录：换电池后两次亮度不一样。提出两个可区分的解释和一项对照，给出让你改判的结果及未排除因素。",
            "能不能只改变一个条件？什么变化意味着原先的解释不够？", "可控制环境光和测量位置，再改变电源；单次不同不能证明电池问题。其他可验证解释也成立。")
    )
    // These held-outs are NEVER selectable in free practice. Keep the legacy bank to display
    // old records without silently changing a question the participant already answered.
    val studyBank = listOf(
        Set("prule-a","模拟寄件：标签破损且人工二读失败→复核；仅外盒划痕且标签完整→通过。为入口写可执行分支和反例。",
            "换场景·借阅：读者编号一致且借期未结束→续借；预约占位且借期将满→人工核对。两种同时符合时怎样判断？写下分支、反例和区分检查。",
            "什么记录可以分清预约优先还是普通续借？","先辨明预约的有效起始时刻，再检查旧借期；冲突可以保留人工核对。"),
        Set("prule-b","模拟验收：箱重异常且抽检缺件→复核；仅标签更新且物料一致→收货。写可执行判断并指出可能误判的一项。",
            "换场景·会议室：预约结束且无人签到→释放；签到记录延迟且门禁有进出→核对。把这写成可检查的分支；哪项证据可能推翻你的判断？",
            "系统之间的时间差也许解释异常；可以用什么证据区分？","核对签到、预约与进入的顺序；同一时刻的数据冲突可以保持未知。"),
        Set("pcounter-a","模拟电表：更换接线后示数变高。提出两种原因、一项对照检查，以及会让你修改首选原因的结果。",
            "换场景·车间温度图：更换记录器后白天峰值上移。请给出可执行分支、两种竞争解释和一个能改变判断的检查。",
            "新记录器与旧记录器同时测量相同样本会怎样？","环境真的升温或设备校准不同都可能；可安排同地点同步测量再交换位置。"),
        Set("pcounter-b","模拟时间记录：同一任务在两台计时器上时长不同。提出两种解释、一次区分试验及不能定论的情形。",
            "换场景·库存标签：两个仓库登记同批货的箱数不一致。请写可执行分支、合理反例和有区分度的核对方法。",
            "如果记录单位不同，而不是货物短缺，会留下怎样的记录？","可先检查登记的箱/件单位、拆箱记录与同一批次号，再在同一计量口径复核。")
    )
    enum class Mode { CHECKLIST, CHALLENGE }
    enum class Phase { PRACTICE, WAIT, REFLECT, CLOSED }
    enum class Help { UNKNOWN, NONE, ASSISTED, SEEN }
    data class S(
        val id: String, val rev: Int, val set: String, val mode: Mode, val days: Int,
        val started: Long, val phase: Phase = Phase.PRACTICE,
        val practice: String? = null, val due: Long? = null, val answer: String? = null,
        val usedHint: Boolean = false, val help: Help = Help.UNKNOWN,
        val correction: String = "", val choice: String = ""
    )
    fun start(set: String, mode: Mode, days: Int, now: Long) =
        S(UUID.randomUUID().toString(), 0, set, mode, days, now).also(::validate)

    // Null explicitly means private/not recorded, never a zero score.
    private fun note(raw: String?): String? = raw?.trim()?.also { require(it.length <= 1200) }?.ifEmpty { null }
    private fun save(s: S, n: S) = n.copy(rev = Math.addExact(s.rev, 1)).also(::validate)
    fun practice(s: S, raw: String?, now: Long): S {
        validate(s); require(s.phase == Phase.PRACTICE && now >= s.started)
        return save(s, s.copy(practice = note(raw), due = Math.addExact(now, DAY * s.days), phase = Phase.WAIT))
    }
    fun hint(s: S, now: Long): S {
        validate(s); require(s.phase == Phase.WAIT && now >= s.due!! && s.mode == Mode.CHALLENGE)
        return if (s.usedHint) s else save(s, s.copy(usedHint = true))
    }
    fun submit(s: S, raw: String?, help: Help, now: Long): S {
        validate(s); require(s.phase == Phase.WAIT && now >= s.due!!)
        val effective = if (s.usedHint && help == Help.NONE) Help.ASSISTED else help
        return save(s, s.copy(phase = Phase.REFLECT, answer = note(raw), help = effective))
    }
    fun correct(s: S, raw: String): S {
        validate(s); require(s.phase == Phase.REFLECT || s.phase == Phase.CLOSED)
        return save(s, s.copy(correction = note(raw) ?: ""))
    }
    fun close(s: S, choice: String): S {
        validate(s); require(s.phase != Phase.CLOSED)
        require(choice == "stop" || choice == "change" || (choice in listOf("continue","filed") && s.phase == Phase.REFLECT))
        return save(s, s.copy(phase = Phase.CLOSED, choice = choice))
    }
    fun question(s: S) = (bank+studyBank).single { it.id == s.set }
    fun label(s: S): String = when {
        s.phase != Phase.REFLECT && s.phase != Phase.CLOSED -> "尚无复测结论"
        s.answer == null -> "未记录可审材料 · 不可判，不计失败"
        s.usedHint || s.help == Help.ASSISTED -> "有帮助的作答 · 不作独立证据"
        s.help == Help.SEEN -> "已见题或示例 · 不作未见迁移证据"
        s.help == Help.NONE -> "自述未用帮助 · 首答已封存，未独立核查"
        else -> "帮助条件未知 · 不可判"
    }
    fun validate(s: S) {
        require(runCatching { UUID.fromString(s.id).toString() == s.id }.getOrDefault(false))
        require(s.rev >= 0 && (bank+studyBank).any { it.id == s.set } && s.days in listOf(2, 3, 7) && s.started > 0)
        require(listOf(s.practice, s.answer, s.correction).all { (it?.length ?: 0) <= 1200 })
        require(s.due == null || s.due >= Math.addExact(s.started, DAY * s.days))
        require(!s.usedHint || (s.due != null && s.mode == Mode.CHALLENGE))
        require(s.phase == Phase.CLOSED || s.choice.isEmpty())
        when(s.phase) {
            Phase.PRACTICE -> require(s.due == null && s.practice == null && s.answer == null && !s.usedHint && s.correction.isEmpty() && s.help == Help.UNKNOWN)
            Phase.WAIT -> require(s.due != null && s.answer == null && s.correction.isEmpty() && s.help == Help.UNKNOWN)
            Phase.REFLECT -> require(s.due != null)
            Phase.CLOSED -> require(s.choice in listOf("stop", "continue", "change","filed"))
        }
        if (s.due == null) require(s.answer == null && s.practice == null && !s.usedHint && s.help == Help.UNKNOWN)
        require(s.help != Help.NONE || !s.usedHint)
    }
}