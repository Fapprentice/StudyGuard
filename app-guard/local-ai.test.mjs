import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFullObsidianContext,
  diagnoseKnowledgeBlindspots,
  draftStudyNoteFromContext,
  explainSelectionToNote,
  extractVisionNote,
  generateDynamicAdventure,
  generateEpiphanyQuest,
  generateFeynmanQuiz,
  generatePersonaBriefing,
  generateRelapseIcebreaker,
  gradeFeynmanAnswer,
  proposeAdaptiveTuning,
  suggestSemanticLinks,
  summarizeLocalChangeTrace,
  transcribeLocalAudio,
} from './local-ai.mjs';

test('generateFeynmanQuiz parses structured question and checkpoints', async () => {
  const res = await generateFeynmanQuiz(
    { baseUrl: 'http://127.0.0.1:8080/v1', model: 'inkling-2-mini-sq-10' },
    { title: '问题的分析方式', note: '一个问题需要从背景、相关方、限制条件去分析。' },
    {
      fetchPost: async () => JSON.stringify({
        question: '分析一个问题时必须从哪三个维度切入？',
        checkpoints: ['背景', '相关方', '限制条件'],
      }),
    },
  );
  assert.equal(res.ok, true);
  assert.match(res.question, /三个维度/);
  assert.equal(res.checkpoints.length, 3);
});

test('gradeFeynmanAnswer evaluates partial answer and flags missing checkpoints', async () => {
  const res = await gradeFeynmanAnswer(
    { baseUrl: 'http://127.0.0.1:8080/v1', model: 'inkling-2-mini-sq-10' },
    {
      title: '问题的分析方式',
      note: '一个问题需要从背景、相关方、限制条件去分析。',
      question: '分析问题需要从哪三个维度切入？',
      userAnswer: '需要看背景和相关方',
    },
    {
      fetchPost: async () => JSON.stringify({
        passed: false,
        score: 60,
        covered: ['背景', '相关方'],
        missing: ['限制条件'],
        feedback: '背景和相关方答对了，但漏掉了最关键的限制条件与边界。',
      }),
    },
  );
  assert.equal(res.ok, true);
  assert.equal(res.passed, false);
  assert.equal(res.score, 60);
  assert.ok(res.missing.includes('限制条件'));
});

test('extractVisionNote rejects invalid data URLs and parses multimodal JSON response', async () => {
  const bad = await extractVisionNote({}, { imageDataUrl: 'not-an-image' });
  assert.equal(bad.ok, false);

  const ok = await extractVisionNote(
    { baseUrl: 'http://127.0.0.1:8080/v1', model: 'inkling-2-mini-sq-10' },
    { imageDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', hint: '测试书页' },
    {
      fetchPost: async (_mcfg, messages) => {
        assert.equal(Array.isArray(messages[1].content), true);
        assert.equal(messages[1].content[1].type, 'image_url');
        return JSON.stringify({
          title: '第一性原理拆解',
          summary: '回归最基本公理重新推导方案。',
          markdown: '- 拆出不可再分的基本事实\n- 从底层重新组合',
          tags: ['思维模型', '拆解'],
          quizQuestion: '第一性原理与类比思维的本质区别是什么？',
        });
      },
    },
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.title, '第一性原理拆解');
  assert.match(ok.quizQuestion, /第一性原理/);
});

test('buildFullObsidianContext formats recent Obsidian notes within budget', () => {
  const fakeGrowth = {
    loadQuests: () => ({
      artifacts: [
        { id: '1', status: 'verified', evidenceType: 'obsidian', questTitle: '问题的分析方式', note: '背景、相关方、限制条件' },
      ],
    }),
  };
  const ctx = buildFullObsidianContext(fakeGrowth);
  assert.match(ctx, /Obsidian笔记/);
  assert.match(ctx, /问题的分析方式/);
});

test('local-ai v3.1 cognitive engines: epiphany, auto-draft, briefing, icebreaker, blindspots', async () => {
  const mcfg = { baseUrl: 'http://127.0.0.1:8080/v1', model: 'local-test' };

  const epi = await generateEpiphanyQuest(mcfg, {
    artifactA: { questTitle: '问题的分析方式', note: '背景、相关方、限制条件' },
    artifactB: { questTitle: '超日节律休息法', note: '每90分钟主动休整恢复注意力' },
  }, {
    fetchPost: async () => JSON.stringify({
      title: '把问题拆解三要素迁移到精力管理',
      prompt: '用背景/相关方/限制条件分析你今晚的休息安排。',
      bridgeInsight: '两者都依赖边界识别与约束管理',
    }),
  });
  assert.equal(epi.ok, true);
  assert.match(epi.title, /迁移/);

  const draft = await draftStudyNoteFromContext(mcfg, {
    mainTitle: '完成问题拆解学习',
    durationMin: 25,
  }, {
    fetchPost: async () => JSON.stringify({
      title: '问题拆解三维度沉淀',
      summary: '从背景、相关方、限制条件切入。',
      markdown: '- [[问题拆解]] 先定背景\n- 明确相关方诉求\n- 列出硬限制条件',
      tags: ['思维模型'],
      quizQuestion: '为什么必须先看限制条件？',
    }),
  });
  assert.equal(draft.ok, true);
  assert.match(draft.markdown, /\[\[问题拆解\]\]/);

  const brief = await generatePersonaBriefing(mcfg, {
    stage: 'evening',
    mainTitle: '完成问题拆解学习',
    sleepHours: 8,
    studyMinToday: 50,
    remainMin: 155,
  }, {
    fetchPost: async () => JSON.stringify({
      headline: '晚间稳健收官',
      briefing: '今日专注 50 分钟，节奏平稳。',
      chronicle: '今日深耕问题拆解方法论，留存高质量成果。',
    }),
  });
  assert.equal(brief.ok, true);
  assert.ok(brief.chronicle.length > 0);

  const ice = await generateRelapseIcebreaker(mcfg, {
    mainTitle: '完成问题拆解学习',
    siteName: 'B站',
  }, {
    fetchPost: async (_model, messages) => {
      assert.match(messages[0].content, /预先生成的可选提醒/);
      assert.match(messages[0].content, /不代表用户此刻正在访问或正在分心/);
      assert.match(messages[1].content, /可能相关的干扰类别（非当前状态）/);
      return JSON.stringify({
        nudge: '先停 10 秒，想想是否有小卡点。',
        microStep: '回来只写 1 行限制条件即可。',
      });
    },
  });
  assert.equal(ice.ok, true);
  assert.equal(ice.contextual, true);
  assert.match(ice.nudge, /^若你此刻确实正在访问B站且想回到主线：/);
  assert.ok(ice.microStep.length > 0);

  const blind = await diagnoseKnowledgeBlindspots(mcfg, {
    artifacts: [{ questTitle: '问题拆解', note: '背景、相关方、限制条件' }],
    missedCheckpoints: ['缺少反例验证'],
  }, {
    fetchPost: async () => JSON.stringify({
      summary: '框架清晰，反例演练偏少。',
      blindspots: [{ topic: '反例边界演练', reason: '回忆遗漏反例', suggestedQuest: '补充 2 个问题拆解失败反例' }],
    }),
  });
  assert.equal(blind.ok, true);
  assert.equal(blind.blindspots.length, 1);
});

test('local-ai v3.1 phase-2 engines: diff-trace, explain-selection, semantic-links, adventure, tuning', async () => {
  const mcfg = { baseUrl: 'http://127.0.0.1:8080/v1', model: 'local-test' };

  const diff = await summarizeLocalChangeTrace(mcfg, {
    targetPath: 'app-guard/guard.mjs',
    diffText: '+ if (!enabled) emitSystemPulse("camera_disabled")',
  }, {
    fetchPost: async () => JSON.stringify({
      trace: '补齐跨窗口摄像头广播强关，修复多端占用',
      pitfall: '记得清空 video.srcObject',
      tags: ['修复'],
    }),
  });
  assert.equal(diff.ok, true);
  assert.match(diff.trace, /摄像头/);

  const exp = await explainSelectionToNote(mcfg, {
    selectionText: '有限状态机通过有限状态集合与转移函数描述离散事件系统行为。',
    pageTitle: '自动机理论',
  }, {
    fetchPost: async () => JSON.stringify({
      title: '有限状态机大白话',
      plainExplain: '就是把系统画成几个格子和箭头，满足条件就跳到下一个格子。',
      markdown: '- 核心是 [[状态机]] 转移表',
      tags: ['计算机基础'],
      quizQuestion: '状态机为什么能减少 if-else 嵌套？',
    }),
  });
  assert.equal(exp.ok, true);
  assert.match(exp.markdown, /\[\[状态机\]\]/);

  const links = await suggestSemanticLinks(mcfg, {
    artifacts: [
      { id: 'a1', questTitle: '有限状态机', note: '通过离散状态集合与转移函数描述系统行为', obsidianRelPath: 'a.md' },
      { id: 'a2', questTitle: '游戏角色 FSM 设计', note: '用状态转移表实现待机、奔跑与跳跃切换', obsidianRelPath: 'b.md' },
    ],
  }, {
    fetchPost: async () => JSON.stringify({
      links: [{ fromIndex: 0, toIndex: 1, concept: '状态机', reason: '理论与工程实战互补' }],
    }),
  });
  assert.equal(links.ok, true);
  assert.equal(links.links.length, 1);

  const adv = await generateDynamicAdventure(mcfg, {
    mainTitle: '系统设计',
    weakAttr: '思考输出',
  }, {
    fetchPost: async () => JSON.stringify({
      title: '反例猎人试炼',
      story: '找一个你熟悉框架的失效边界。',
      criteria: '写出 1 个真实反例并入库 Obsidian',
      rewardExp: 40,
      rewardMin: 15,
    }),
  });
  assert.equal(adv.ok, true);
  assert.equal(adv.rewardExp, 40);

  const tune = await proposeAdaptiveTuning(mcfg, {
    currentFlowMin: 25,
    profile: { rules: { constraintLevel: 'balanced' } },
  }, {
    fetchPost: async () => JSON.stringify({
      headline: '将单轮心流微调至 30 分钟',
      rationale: '夜间连续专注稳定性高',
      recommendedFlowMin: 30,
      constraintLevel: 'balanced',
      goldenWindowHint: '把硬核主线固定排在 21:00 后',
    }),
  });
  assert.equal(tune.ok, true);
  assert.equal(tune.recommendedFlowMin, 30);
});

test('transcribeLocalAudio posts multipart form data to local OpenAI-compatible ASR endpoint', async () => {
  let seenUrl = '';
  let seenMethod = '';
  const audioB64 = `data:audio/webm;base64,${Buffer.from('fake-webm-audio').toString('base64')}`;
  const res = await transcribeLocalAudio(
    { asrBaseUrl: 'http://127.0.0.1:8000/v1', asrModel: 'sensevoice-small' },
    { audioBase64: audioB64, language: 'zh', prompt: '费曼复述' },
    {
      fetchFn: async (url, opts) => {
        seenUrl = url;
        seenMethod = opts.method;
        assert.ok(opts.body instanceof FormData);
        assert.equal(opts.body.get('model'), 'sensevoice-small');
        assert.equal(opts.body.get('language'), 'zh');
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ text: '  这周有点感冒，先开启温柔保护  ' }),
        };
      },
    },
  );
  assert.equal(seenUrl, 'http://127.0.0.1:8000/v1/audio/transcriptions');
  assert.equal(seenMethod, 'POST');
  assert.equal(res.ok, true);
  assert.equal(res.text, '这周有点感冒，先开启温柔保护');
  assert.equal(res.model, 'sensevoice-small');
});
