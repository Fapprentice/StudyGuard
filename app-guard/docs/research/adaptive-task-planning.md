# StudyGuard 自适应任务：历史调研记录

> 历史记录：学习路线功能已于 2026-11-26 移除。每日任务规则于 2026-11-27 改为本机固定 30 分钟任务 + Agent 个性化随机任务；本记录中有关学习方向、路线规划和旧版 Agent 整份计划的内容仅作历史背景。当前随机任务依据可用学习记录和任务状态生成，自动有效分钟不重叠，且不接入手机/手表数据。

日期：2026-11-25

## 结论

复用 StudyGuard 已有的 Agent 作业队列、任务校验/发布、学习记录和路线数据结构，不新增模型客户端或调度依赖。路线从页面同步到现有 `study.json`；守护在 23:00 后把次日规划作业放入 `jobs_pending`，到设置的发布时间发布 Agent 已返回的计划。Agent 不会被守护主动唤醒，因此需要保持接入并轮询队列。

“更快达成”不能仅靠增加每日任务量。当前系统记录学习时长和任务结案，没有章节级测验正确率；可以可靠调整的是任务粒度、每日负荷、顺序和进度，不应把学习时长误当成掌握度。

## 现有实现与可复用部分

- 学习路线在页面 `S.curriculum` 中维护，并通过 `save()` 写入 `localStorage`；已有新建/删除路线、增删章节、标记章节完成功能。[学习计划系统.html](../../../learn-tracker/学习计划系统.html#L1137) [路线渲染与编辑](../../../learn-tracker/学习计划系统.html#L1497)
- 页面任务入口 `genTasks()` 调用 `/api/tasks/publish`，只把生成或调整请求交给守护上的 Agent 队列；页面不本地抽任务，也不调用云端模型。
- 页面编辑的路线章节以 `study.json` 为权威副本，Agent 规划作业会携带剩余章节、估时、任务进度和近期学习记录。
- 后端已有 Agent 队列、`setTaskPlan()`、`studyEvidence()` 和任务完成结案流程。次日计划最多 8 条、合计不超过 240 分钟；即时调整只替换未完成且未达标的任务，已结案任务由守护保留。
- `app-guard` 没有 npm 依赖清单；派发使用 Node 标准库定时和已有 Agent 队列。为本功能增加通用规划框架、云端任务生成或新的调度库没有必要。

## 一手研究与适用范围

1. **分散练习有效，但间隔应随目标保留时间变化。** Cepeda 等人对 317 项实验、839 组比较做了定量综合，发现练习间隔和最终测试间隔共同影响延迟回忆；不是所有内容都适用固定复习间隔。[Cepeda et al., 2006](https://pubmed.ncbi.nlm.nih.gov/16719566/)
2. **主动回忆比等时长重读更能支持延迟保持。** Roediger 与 Karpicke 的实验让学生学习科普短文后进行自由回忆或重读；即时测验可能让重读暂时占优，但两天和一周后的测试中，先前测试组保持更好。[Roediger & Karpicke, 2006](https://pubmed.ncbi.nlm.nih.gov/16507066/)
3. **个性化间隔模型依赖逐项目的作答历史。** HLR 用学习者对词条的历史回忆结果估计记忆半衰期；论文在 Duolingo 数据上报告了回忆预测误差改善和一次运营实验的参与度变化。[Settles & Meeder, ACL 2016](https://aclanthology.org/P16-1174/)
4. **复杂技能排程还需要技能标签、时间戳和表现结果。** DAS3H 用项目与技能的对应关系以及带时间的练习表现建模学习/遗忘，并在三个教育数据集上评估。[Choffin et al., 2019](https://arxiv.org/abs/1905.06873)

**对 StudyGuard 的推断：** 当前只有“分钟、备注、任务完成/未完成”，没有按章节的正确率或掌握度反馈。现在直接照搬 HLR/DAS3H 会假装拥有不存在的训练信号。可以先用规则调节可完成负荷，并将短回忆题/实践题作为后续章节证据；积累到逐章节的结果后，再评估是否需要成熟的间隔算法。

## 历史实现方案（已退役）

1. **让后端看见同一份路线。** 已在现有路线保存边界同步 `curriculum` 的路线名、章节顺序、预估时长和完成状态，不另建任务格式。
2. **基于真实目标生成路线草案。** 复用现有 Agent 队列与 JSON 校验。输入用户目标、当前基础、截止日期、可用学习时间及用户提供的教材目录/课程资料；输出路线、章节、先修顺序、估时和可验收的小练习。没有教材资料时，只生成明确标为“通用建议”的草案，不编造书名、课程或章节。生成后让用户确认再保存。
3. **只调整未完成任务。** 收到学习记录或学习证据变化后，经现有 Agent 队列按当前路线、时长预算、任务状态和近期学习记录重排。已结案项由守护保留；队列按日期去重，避免每次心跳反复创建同一作业。Agent 需在线轮询队列，守护不会启动外部 Agent。
4. **适应“能完成多少”，不伪造“掌握多少”。** 用近期实际完成时间校正章节估时；持续按计划完成时推进/适度提高下一段任务量；反复未完成时先拆小任务、减少当日负荷并提示可能延期。目标、截止日和每日上限不自动更改。若要优化长期保持，给已学章节安排分散的主动回忆/小练习；其效果必须通过完成情况和用户反馈评估。
5. **用结果判断是否更快。** 记录路线生成后用户修改/删除的比例、计划与实际耗时偏差、每周章节完成数、延期/未完成比例。与当前“最多两章顺序推进”的基线比较；仅任务数量增加不算目标达成更快。

## 历史实现记录（2026-11-25，已退役）

- 学习路线页把用户目标交给现有 Agent 队列生成可编辑草案；用户确认后才保存。没有目标输入时不会猜测用户想学什么，也不调用云端模型。
- 路线同步到现有 `study.json`，定时派发读取相同路线，并沿用现有任务发布与校验接口；没有引入新模型库或调度依赖。
- 修正手工章节时长读取字段。有效学习证据变化会把调整作业放入 Agent 队列；Agent 按剩余路线和任务容量补排后续章节，已完成章节才推进路线完成状态。
- Agent 派发同时读取路线、近期学时和任务完成/进度证据，避免重复章节并受 240 分钟和 8 条任务上限约束。
- 当前只有学习分钟与任务结案数据，因此“即时调整”采用容量与进度规则；没有把学时当成掌握度，也没有声称能验证学习速度已提升。要做有证据的掌握度/间隔优化，后续需增加章节级自测结果并观察一段时间。

## 参考资料

- 项目代码：`learn-tracker/学习计划系统.html` 的 `load/save`、`genTasks/nextChapters`、`syncTasks/pullTasks`；`app-guard/guard.mjs` 的 `studyEvidence`、`setTaskPlan`、`autoDispatchTasks`；`app-guard/pagebrain.mjs` 的现有模型调用。
- Cepeda, N. J., et al. (2006). *Distributed practice in verbal recall tasks: A review and quantitative synthesis.* Psychological Bulletin. https://pubmed.ncbi.nlm.nih.gov/16719566/
- Roediger, H. L., & Karpicke, J. D. (2006). *Test-enhanced learning: Taking memory tests improves long-term retention.* Psychological Science. https://pubmed.ncbi.nlm.nih.gov/16507066/
- Settles, B., & Meeder, B. (2016). *A Trainable Spaced Repetition Model for Language Learning.* ACL Anthology. https://aclanthology.org/P16-1174/
- Choffin, B., et al. (2019). *DAS3H: Modeling Student Learning and Forgetting for Optimally Scheduling Distributed Practice of Skills.* arXiv. https://arxiv.org/abs/1905.06873
