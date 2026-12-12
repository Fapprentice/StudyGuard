// StudyGuard 4.0 · 副脑对话、费曼追问与 SSE 实时脉冲路由（从 guard.mjs 拆出）
import { writeFileSync } from 'node:fs';
import { sendJson } from './http-utils.mjs';

export async function handleCopilotRoutes(req, res, {
  url,
  port,
  cors,
  originOk,
  readBody,
  GROWTH,
  QUOTA2,
  VALIDT,
  WATCH,
  MIJIA,
  MOBILE,
  LEARNING_PATH,
  EVOLUTION,
  SSE_CLIENTS,
  MAX_SSE_CLIENTS,
  UNLOCK_PATH,
  PAGE,
  cfg,
  emitSystemPulse,
  getAttentionCoherence,
  resolveT2,
  modelCfgOf,
  chatText,
  quotaAudit,
  gradeFeynmanOffline,
  buildFullObsidianContext,
  isSubstantiveNote,
  log,
}) {
    // AI 系统教练：结合宿主属性与当前手表精力状态，将大目标拆解为 2-3 条今日可落地的小主线
    if (url === '/api/growth/ai/decompose' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      const goal = String(body.goal || '').trim();
      if (!goal) return sendJson(res, 400, { ok: false, error: '请输入你想推进的目标' }, cors);
      const profile = GROWTH.getProfile();
      const vital = (WATCH.status() || {}).hostVitalState || { code: 'unavailable', label: '未接入体征' };
      const lowMode = vital.code === 'low-energy' || vital.code === 'high-stress';
      const defaultEst = lowMode ? 15 : 25;
      const attrs = profile.attributes || [];
      const firstAttr = (attrs[0] && attrs[0].id) || 'craft';
      const secondAttr = (attrs[1] && attrs[1].id) || firstAttr;

      let suggestions = [
        {
          title: `拆解「${goal.slice(0, 18)}」的第一步核心材料并写 1 句要点`,
          attrId: firstAttr,
          estMin: defaultEst,
          rewardMin: lowMode ? 15 : 20,
          rewardExp: lowMode ? 30 : 40,
          why: lowMode ? '当前体征偏疲劳，先用低阻力启动建立惯性' : '明确最小切入点，避免面对大目标拖延',
        },
        {
          title: `针对「${goal.slice(0, 18)}」完成 1 组实战练习并记录 1 个卡点`,
          attrId: secondAttr,
          estMin: defaultEst,
          rewardMin: lowMode ? 15 : 20,
          rewardExp: lowMode ? 30 : 40,
          why: '带着输出和卡点推进，比单纯浏览更有效',
        },
      ];
      let woop = {
        obstacle: lowMode ? '精力偏低时容易先刷两分钟手机拖延启动' : '面对复杂目标时追求完美导致迟迟不动手',
        plan: `如果准备推进「${goal.slice(0, 12)}」却想分心，就立刻只做 5 分钟最小动作并写下 1 句进度`,
      };
      let usedAi = false;
      try {
        const mcfg = resolveT2(modelCfgOf(PAGE, (cfg && cfg.brain) || {}));
        if (mcfg && (mcfg.local || mcfg.apiKey) && mcfg.baseUrl && mcfg.model) {
          const attrListStr = attrs.map((a) => `${a.id}(${a.name})`).join(', ');
          const out = await chatText(mcfg, [
            {
              role: 'system',
              content: '你是个人成长系统的智能任务规划师（精通 WOOP 心理对比与执行意图）。把用户的大目标拆成 2-3 条今天就能动手、每条 10-30 分钟的小任务，并预判 1 个最可能的内生障碍及 If-Then 反制策略。严格输出 JSON 对象：{"suggestions":[{"title":"20字内具体动作","attrId":"从可选属性ID中选","estMin":15,"rewardMin":15,"rewardExp":35,"why":"15字内理由"}],"woop":{"obstacle":"25字内最大内生阻力","plan":"如果...就...反制动作"}}。只输出 JSON。',
            },
            {
              role: 'user',
              content: `大目标：${goal}\n宿主当前体征状态：${vital.label}（${vital.reason || '常规'}）\n可选属性ID：${attrListStr}\n${lowMode ? '注意：宿主当前精力偏低/压力偏高，请把单条任务控制在 10-15 分钟低阻力起步。' : ''}`,
            },
          ], {
            maxTokens: 480,
            temperature: 0.5,
            timeoutMs: Math.max(25000, Number(mcfg.timeoutMs) || 25000),
            priority: 'interactive',
            jsonSchema: {
              name: 'goal_decompose',
              schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  suggestions: {
                    type: 'array',
                    items: {
                      type: 'object',
                      additionalProperties: false,
                      properties: {
                        title: { type: 'string' },
                        attrId: { type: 'string' },
                        estMin: { type: 'number' },
                        rewardMin: { type: 'number' },
                        rewardExp: { type: 'number' },
                        why: { type: 'string' },
                      },
                      required: ['title', 'attrId', 'estMin', 'rewardMin', 'rewardExp', 'why'],
                    },
                  },
                  woop: {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                      obstacle: { type: 'string' },
                      plan: { type: 'string' },
                    },
                    required: ['obstacle', 'plan'],
                  },
                },
                required: ['suggestions', 'woop'],
              },
            },
          });
          const raw = String((out && out.text) || '').trim();
          const objMatch = raw.match(/\{[\s\S]*\}/);
          const arrMatch = raw.match(/\[[\s\S]*\]/);
          const parsed = objMatch ? JSON.parse(objMatch[0]) : (arrMatch ? { suggestions: JSON.parse(arrMatch[0]) } : null);
          const arr = parsed && Array.isArray(parsed.suggestions) ? parsed.suggestions : (Array.isArray(parsed) ? parsed : null);
          if (arr && arr.length) {
            const validIds = new Set(attrs.map((a) => a.id));
            suggestions = arr.slice(0, 3).map((x) => ({
              title: String(x.title || '').trim().slice(0, 48),
              attrId: validIds.has(x.attrId) ? x.attrId : firstAttr,
              estMin: Math.max(5, Math.min(60, Math.round(Number(x.estMin) || defaultEst))),
              rewardMin: Math.max(5, Math.min(40, Math.round(Number(x.rewardMin) || 15))),
              rewardExp: Math.max(10, Math.min(80, Math.round(Number(x.rewardExp) || 35))),
              why: String(x.why || '').trim().slice(0, 40),
            })).filter((x) => x.title);
            if (suggestions.length) usedAi = true;
          }
          if (parsed && parsed.woop && parsed.woop.obstacle && parsed.woop.plan) {
            woop = {
              obstacle: String(parsed.woop.obstacle).trim().slice(0, 80),
              plan: String(parsed.woop.plan).trim().slice(0, 100),
            };
          }
        }
      } catch (error) { log('COPILOT', '', error.message || String(error)); }
      return sendJson(res, 200, { ok: true, usedAi, vitalLabel: vital.label, suggestions, woop }, cors);
    }

    // 浏览器扩展轻量心声刹车上下文接口（避免每次命中娱乐页都触发全量 dashboard 重算）
    if (url === '/api/ext/brake-context' && req.method === 'GET') {
      const q = GROWTH.loadQuests();
      const qSum = QUOTA2.summary() || {};
      const wSt = WATCH.status() || {};
      const ac = getAttentionCoherence();
      const dash = GROWTH.getDashboard({ vitalState: wSt.hostVitalState, quotaSummary: qSum, attentionCoherence: ac });
      return sendJson(res, 200, {
        ok: true,
        activeSession: q.activeSession || null,
        quota: { remainMin: qSum.remainMin },
        protocols: q.protocols || [],
        relapseRadar: dash.relapseRadar || null,
        dopamineBaseline: dash.dopamineBaseline ? {
          score: dash.dopamineBaseline.score,
          label: dash.dopamineBaseline.label,
          insufficientData: dash.dopamineBaseline.insufficientData,
          calibrationNote: dash.dopamineBaseline.calibrationNote,
        } : null,
        flowChannel: dash.flowChannel ? { label: dash.flowChannel.label } : null,
      }, cors);
    }

    // 实时系统脉冲 SSE 通道（供桌面端零延迟接收跨端奖励/契约践行事件，带连接上限与共享心跳）
    if (url === '/api/growth/stream' && req.method === 'GET') {
      if (typeof req.setTimeout === 'function') req.setTimeout(0);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        ...cors,
      });
      res.write(`event: ready\ndata: ${JSON.stringify({ ok: true, ts: Date.now() })}\n\n`);
      if (SSE_CLIENTS.size >= MAX_SSE_CLIENTS) {
        const oldest = SSE_CLIENTS.values().next().value;
        if (oldest) {
          SSE_CLIENTS.delete(oldest);
          try { oldest.end(); } catch (error) { log('COPILOT', '', error.message || String(error)); }
        }
      }
      SSE_CLIENTS.add(res);
      req.on('close', () => {
        SSE_CLIENTS.delete(res);
      });
      return true;
    }

    // 本地 BM25 语义记忆检索接口（供知识库或外部 Agent 唤醒宿主历史经验）
    if (url.startsWith('/api/growth/memories/related') && req.method === 'GET') {
      const u = new URL(req.url, 'http://127.0.0.1');
      const qStr = u.searchParams.get('q') || '';
      const limit = Number(u.searchParams.get('limit') || 5);
      const items = GROWTH.retrieveRelatedMemories(qStr, { limit });
      return sendJson(res, 200, { ok: true, items }, cors);
    }

    // 专属可执行系统副脑（Agentic Copilot）：支持自然语言直接调度系统动作 + 本地 BM25 RAG 记忆 + 科学策略注入
    if (url === '/api/growth/chat' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      const message = String(body.message || '').trim();
      if (!message) return sendJson(res, 400, { ok: false, error: '请输入想对系统说的话' }, cors);
      // 4.0 副脑自然语言自动捕获生活事件记忆（如“感冒”“出差”“冲刺DDL”）
      const detectedLife = EVOLUTION.detectLifeContextFromText(message);
      if (detectedLife && detectedLife.ok && detectedLife.item) {
        emitSystemPulse('life_context', `🧠 副脑已自动记住阶段状态「${detectedLife.item.label}」（${detectedLife.item.ttlDays} 天 · ${detectedLife.item.mode === 'gentle_override' ? '已自动开启温柔保护' : '已切入冲刺语境'}）`, { priority: 'low' });
      }
      const dash = GROWTH.getDashboard({
        vitalState: WATCH.status().hostVitalState,
        quotaSummary: QUOTA2.summary(),
      });
      const relatedMemories = GROWTH.retrieveRelatedMemories(message, { limit: 3 });
      const p = dash.profile || {};
      const q = dash.quota || {};
      const v = dash.vitalState || {};
      const ins = dash.insights || {};
      const flow = dash.flowChannel || {};
      const chrono = dash.chronobiology || {};
      const strat = dash.strategy || {};
      const mainTop = ((dash.quests && dash.quests.main) || [])[0];
      const prefix = (p.persona && p.persona.style === 'sharp-coach')
        ? '【教练】'
        : (p.persona && p.persona.style === 'warm-partner' ? '【搭档】' : '【系统】');

      // 1. 确定性快速系统指令执行（零延迟、离线可用）
      let actionTaken = null;
      const protoMatch = message.match(/如果(.+?)[，,、\s]*(?:那就|就|则)(.+)/);
      if (protoMatch && /契约|协议|规则|如果/.test(message) && protoMatch[1].trim().length >= 2 && protoMatch[2].trim().length >= 2) {
        const pr = GROWTH.addProtocol({ ifTrigger: protoMatch[1].trim(), thenAction: protoMatch[2].trim(), attrId: 'focus' });
        if (pr.ok) {
          actionTaken = { type: 'add_protocol', label: `已铸造 If-Then 契约：如果${pr.protocol.ifTrigger}，就${pr.protocol.thenAction}` };
          emitSystemPulse('copilot_action', actionTaken.label, { fromCopilot: true });
        }
      } else if (/触发|开启|抽取|来个/.test(message) && /奇遇/.test(message)) {
        const er = GROWTH.rollEncounter({ vitalState: v });
        if (er.ok && er.event) {
          actionTaken = { type: 'roll_encounter', label: er.alreadyTriggered ? `今日奇遇已激活：「${er.event.title}」` : `已触发今日限定奇遇：「${er.event.title}」` };
          MOBILE.publishQuota().catch(() => {});
          emitSystemPulse('copilot_action', actionTaken.label, { fromCopilot: true });
        }
      } else if (/接取|开启|领取/.test(message) && /隐藏任务/.test(message)) {
        const hr = GROWTH.acceptHiddenQuest({ vitalState: v, attentionCoherence: getAttentionCoherence() });
        if (hr.ok && hr.event) {
          actionTaken = { type: 'accept_hidden_quest', label: `已接取隐藏任务：「${hr.event.title}」` };
          emitSystemPulse('hidden_quest', actionTaken.label, { fromCopilot: true });
        }
      } else if (/开始推进|启动专注|开始主线|开始计时/.test(message) && mainTop) {
        const validSec = (VALIDT.summary() || {}).validSec || 0;
        const sr = GROWTH.startSession(mainTop.id, { validSec });
        if (sr.ok) {
          actionTaken = {
            type: 'start_session',
            label: `已在本机启动主线倒计时：「${mainTop.title}」（仅本机生效；尚未派发到远端设备）`,
            delivery: { local: 'confirmed', remote: 'not_dispatched' },
          };
          MOBILE.publishQuota().catch(() => {});
          emitSystemPulse('copilot_action', actionTaken.label, { fromCopilot: true });
        }
      } else {
        const addQuestMatch = message.match(/(?:把|将)?[「“"'《]?([^「」“”"'《》\n]{2,36}?)[」”"'》]?(?:加入|添加到|设为|新建|创建)(?:今日)?(?:主线|任务)/)
          || message.match(/(?:加入|添加|新建|创建)(?:一条|个)?(?:今日)?(?:主线|任务)[：:\s]*[「“"'《]?([^「」“”"'《》\n]{2,36})[」”"'》]?/);
        if (addQuestMatch && addQuestMatch[1]) {
          const title = addQuestMatch[1].replace(/^(系统[，,\s]*|帮我|请)/, '').trim();
          if (title.length >= 2) {
            const item = GROWTH.createQuest({
              kind: 'main',
              title,
              attrId: 'auto',
              estMin: flow.recommendedMin || 25,
              rewardMin: 15,
              rewardExp: 35,
              lastNote: '由系统副脑语义路由自动立项',
            });
            actionTaken = { type: 'create_quest', label: `已加入今日主线：「${item.title}」（推荐 ${item.estMin} 分）` };
            MOBILE.publishQuota().catch(() => {});
            emitSystemPulse('copilot_action', actionTaken.label, { fromCopilot: true });
          }
        }
      }

      if (actionTaken) {
        return sendJson(res, 200, {
          ok: true,
          reply: `${prefix} 指令已执行：${actionTaken.label}。`,
          usedAi: false,
          relatedMemories,
          actionTaken,
        }, cors);
      }

      const memHint = relatedMemories.length
        ? `（记忆回响：${relatedMemories[0].date} 曾记录「${relatedMemories[0].title}」）`
        : '';
      let reply = `${prefix} 已收到。当前娱乐余量 ${q.remainMin ?? '--'} 分，心流通道「${flow.label || '常规'}」${mainTop ? `，主线「${mainTop.title}」已就绪` : ''}。${strat.mode === 'interleave' ? strat.advice : `先投入 ${flow.recommendedMin || 15} 分钟推进最小一步。`}${memHint}`;
      let usedAi = false;
      try {
        const mcfg = resolveT2(modelCfgOf(PAGE, (cfg && cfg.brain) || {}));
        if (mcfg && (mcfg.local || mcfg.apiKey) && mcfg.baseUrl && mcfg.model) {
          const memBlock = relatedMemories.length
            ? `\n检索到的宿主历史真实记忆：\n${relatedMemories.map((m, i) => `${i + 1}. [${m.date}] ${m.title}${m.note ? `：${m.note.slice(0, 60)}` : ''}`).join('\n')}`
            : '';
          const obsBlock = buildFullObsidianContext(GROWTH, { maxNotes: 5, maxChars: 1400 });
          const trialsBlock = (dash.trials || []).filter((t) => t && t.status !== 'done').slice(0, 3)
            .map((t) => `- 试炼「${t.title}」(${(t.steps || []).filter((s) => s.done).length}/${(t.steps || []).length})`)
            .join('\n');
          const mjRead = (MIJIA.status() || {}).lastReading;
          const radarTxt = mjRead && mjRead.present != null
            ? `${mjRead.present ? '在座' : '离座'}${mjRead.lux != null ? ` · 光照 ${mjRead.lux}lx` : ''}`
            : '未接入';
          const arch = dash.archetype || {};
          const dopa = dash.dopamineBaseline || {};
          const dopaSummary = dopa.insufficientData
            ? '行为节律估算：样本不足，暂不估分'
            : `行为节律估分 ${dopa.score}/100（非生理测量）`;
          const rad = dash.relapseRadar || {};
          const lawsText = (dash.cognitiveFingerprint && dash.cognitiveFingerprint.laws || []).map((l) => l.text).join('；');
          const out = await chatText(mcfg, [
            {
              role: 'system',
              content: `你是宿主的专属个人成长系统（风格：${(p.persona && p.persona.tone) || '冷静直接'}），已直读宿主的 Obsidian 知识库、试炼、手表体征与雷达状态。必须用 140 字以内中文回复，有「系统在场感」，若宿主提问或卡壳，优先引用其真实写过的 Obsidian 笔记内容给出精准破冰建议或 1 个 5 分钟最小行动，禁止空洞说教。`,
            },
            {
              role: 'user',
              content: `宿主：${p.hostName || '宿主'} Lv.${dash.hostLevel} ${dash.hostTitle ? dash.hostTitle.name : ''}｜天命流派：${arch.name || '稳健长跑者'}（T型指数 ${arch.tShapeIndex || 0}）\n体征：${v.label || '未接入'}（${v.reason || '常规'}）｜书桌雷达：${radarTxt}｜${dopaSummary}\n心魔风险：${rad.hazardScore || 12}%（${rad.label || '平稳'}）\n心流与节律：${flow.label || '常规'}（建议 ${flow.recommendedMin || 25} 分）；${chrono.ultradianAlert ? '超日节律已近90分疲劳阈值' : (chrono.isGoldenNow ? '当前为宿主黄金高产时段' : '常规时段')}\n个人法则：${lawsText}\n娱乐余量：${q.remainMin ?? '--'} 分钟｜成长币：${dash.coins ?? 0} 币｜近7日成果：${ins.activeDays7 || 0}/7 天（连击 ${ins.streak || 0} 天）\n当前主线：${mainTop ? mainTop.title : '暂无'}${trialsBlock ? `\n进行中试炼：\n${trialsBlock}` : ''}${obsBlock ? `\n${obsBlock}` : ''}${memBlock}\n宿主对你说：${message}`,
            },
          ], { maxTokens: 320, temperature: 0.55, timeoutMs: 35000, priority: 'interactive' });
          const clean = String((out && out.text) || '').trim();
          if (clean.length >= 4) {
            reply = clean.startsWith('【') ? clean : `${prefix} ${clean}`;
            usedAi = true;
          }
        }
      } catch (error) { log('COPILOT', '', error.message || String(error)); }
      return sendJson(res, 200, { ok: true, reply, usedAi, relatedMemories, actionTaken }, cors);
    }

    if (url === '/api/ledger/emergency' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      const minutes = Math.max(5, Math.min(30, Math.round(Number(body.minutes) || 15)));
      const reason = String(body.reason || '应急事务处理').trim();
      writeFileSync(UNLOCK_PATH, JSON.stringify({
        until: new Date(Date.now() + minutes * 60000).toISOString(),
        minutes,
        reason,
        emergency: true,
        at: new Date().toISOString(),
      }, null, 2));
      QUOTA2.startPause({ durationMin: minutes, scope: 'consume', reason: `emergency:${reason}` });
      quotaAudit('emergency_pause', 0, `应急放行 ${minutes} 分钟：${reason}`, { minutes, reason });
      log('EMERGENCY-EXIT', '', `${minutes} 分钟｜${reason}`);
      return sendJson(res, 200, { ok: true, minutes, reason, quota: QUOTA2.summary() }, cors);
    }

    // 30 秒 AI 费曼微追问：出题（复用本机已配置的 deepseek-flash，离线自动降级本地启发问题）
    if (url === '/api/growth/feynman/ask' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      const title = String(body.title || '').trim() || '当前学习任务';
      const note = String(body.note || '').trim();
      const fallbackQ = note
        ? `用一句大白话说说：你刚才提到的「${note.slice(0, 14)}」具体解决了什么问题，或者最容易踩的坑是什么？`
        : `用一句大白话说说：关于「${title}」，今天最核心的一个收获或最容易混淆的点是什么？`;

      let question = fallbackQ;
      let usedAi = false;
      try {
        const mcfg = resolveT2(modelCfgOf(PAGE, (cfg && cfg.brain) || {}));
        if (mcfg && (mcfg.local || mcfg.apiKey) && mcfg.baseUrl && mcfg.model) {
          const out = await chatText(mcfg, [
            { role: 'system', content: '你是个人成长系统的费曼微抽查官。只输出 1 个 30 字以内的简短具体追问，用来让学习者用大白话复述核心收获，禁止说教、禁止客套、禁止出多题。' },
            { role: 'user', content: `任务：${title}${note ? `\n用户已写进展：${note}` : ''}\n请给出 1 句简短追问：` },
          ], { maxTokens: 260, temperature: 0.5, timeoutMs: Math.max(20000, Number(mcfg.timeoutMs) || 20000), priority: 'interactive' });
          const clean = String((out && out.text) || '').trim().replace(/^["「]|["」]$/g, '');
          if (clean.length >= 6 && clean.length <= 80) {
            question = clean;
            usedAi = true;
          }
        }
      } catch (error) { log('COPILOT', '', error.message || String(error)); }
      return sendJson(res, 200, { ok: true, question, usedAi }, cors);
    }

    // 30 秒 AI 费曼微追问：轻量核验（只防敷衍胡扯，不搞变态考试）
    if (url === '/api/growth/feynman/verify' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      const title = String(body.title || '').trim();
      const question = String(body.question || '').trim();
      const answer = String(body.answer || '').trim();

      if (!isSubstantiveNote(answer, 10)) {
        return sendJson(res, 200, {
          ok: true,
          verdict: 'retry',
          feedback: '回答太短或过于笼统，请用自己的话再具体说一句（至少 10 个有效字）。',
        }, cors);
      }

      let verdict = 'uncertain';
      let feedback = '没有可用核验模型，未解锁额外奖励。';
      let offline = false;
      const mcfg = resolveT2(modelCfgOf(PAGE, (cfg && cfg.brain) || {}));
      if (mcfg && (mcfg.local || mcfg.apiKey) && mcfg.baseUrl && mcfg.model) {
        try {
          const out = await chatText(mcfg, [
            { role: 'system', content: '你是轻量学习核验员。只判断用户回答是否基本相关且言之有物（不是乱敲字、敷衍或明显没做）。严格输出 JSON：{"verdict":"pass"|"retry"|"uncertain","feedback":"20字以内简短点评"}。只要言之有物就给 pass，明显敷衍给 retry。' },
            { role: 'user', content: `任务：${title}\n追问：${question}\n回答：${answer}` },
          ], {
            maxTokens: 320,
            temperature: 0.2,
            timeoutMs: Math.max(20000, Number(mcfg.timeoutMs) || 20000),
            priority: 'interactive',
            jsonSchema: {
              name: 'feynman_verdict',
              schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  verdict: { type: 'string', enum: ['pass', 'retry', 'uncertain'] },
                  feedback: { type: 'string' },
                },
                required: ['verdict', 'feedback'],
              },
            },
          });
          const raw = String((out && out.text) || '').trim();
          const m = raw.match(/\{[\s\S]*\}/);
          if (!m) throw new SyntaxError('Feynman verifier returned no JSON object');
          const j = JSON.parse(m[0]);
          if (!['pass', 'retry', 'uncertain'].includes(j.verdict)) throw new TypeError('Feynman verifier returned an invalid verdict');
          verdict = j.verdict;
          feedback = typeof j.feedback === 'string' && j.feedback.trim()
            ? j.feedback.trim()
            : verdict === 'pass'
              ? '表述具体清晰，已通过费曼微抽查（解锁 120% 高成色奖励）。'
              : '核验未通过，未解锁额外奖励。';
        } catch (error) {
          console.error('[feynman] answer verification failed; using offline grader', error);
          const grade = gradeFeynmanOffline({ title, note: question, checkpoints: [question], userAnswer: answer });
          verdict = grade.ok ? (grade.passed ? 'pass' : 'retry') : 'uncertain';
          feedback = grade.ok ? grade.feedback : grade.error;
          offline = true;
        }
      } else {
        const grade = gradeFeynmanOffline({ title, note: question, checkpoints: [question], userAnswer: answer });
        verdict = grade.ok ? (grade.passed ? 'pass' : 'retry') : 'uncertain';
        feedback = grade.ok ? grade.feedback : grade.error;
        offline = true;
      }
      let feynmanToken = '';
      if (verdict === 'pass' && typeof body.questId === 'string' && body.questId.trim() && GROWTH && typeof GROWTH.recordFeynmanPass === 'function') {
        const rec = GROWTH.recordFeynmanPass(body.questId.trim());
        if (rec && rec.ok) feynmanToken = rec.token;
      }
      return sendJson(res, 200, { ok: true, verdict, feedback, offline, feynmanToken }, cors);
    }

    if (url === '/api/growth/quests/review' && req.method === 'POST') {
      if (!originOk(req, port)) return sendJson(res, 403, { ok: false, msg: '只接受本机调用' }, cors);
      const body = await readBody(req);
      const r = GROWTH.resolveReview(String(body.artifactId || ''), body || {});
      if (r.ok && body.accept && r.artifact && r.artifact.questId && LEARNING_PATH.get().tasks.some((task) => task.questId === r.artifact.questId)) {
        LEARNING_PATH.recordOutcome({ questId: r.artifact.questId, result: 'completed', difficulty: r.artifact.userNote || '' });
      }
      if (r.ok && r.rewardMin > 0) {
        const eventId = `quest_review:${body.artifactId}`;
        const got = QUOTA2.addEarned(r.rewardMin, { eventId, source: 'growth_review' });
        if (got > 0) quotaAudit('earn_quest', got, `待核对结算：${r.artifact.questTitle}`, { eventId });
      }
      return sendJson(res, r.ok ? 200 : 400, { ...r, quota: QUOTA2.summary() }, cors);
    }
  return false;
}

