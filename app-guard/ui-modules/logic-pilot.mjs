import { offerTrial, advanceTrial, logicProjectPlan, DELIVERY_VERSION, deliverySample, compareDelivery } from './potential-trials.mjs';
export { deliverySample, compareDelivery };

function renderBatchHistory(element, receipts) {
  element.textContent = '';
  const batches = receipts.filter(r => r.version === DELIVERY_VERSION);
  if (!batches.length) return;
  const [now, prior] = batches;
  const lines = ['系统校验样例结果 · 本阶段已保存的批次（每批 8 行）'];
  const describe = r => new Date(r.at).toLocaleDateString() + '：漏报 ' + r.missed + '，误报 ' + r.extra;
  lines.push('最近 ' + describe(now));
  if (prior && prior.batch !== now.batch) lines.push('上批 ' + describe(prior));
  else lines.push('目前只有一批。换批后可对照。');
  if (now.extra) lines.push('下一步：核对 15 和 30 是否被当成异常。');
  else if (now.missed) lines.push('下一步：保留时长相同的每一行，分别检查低于 15 和高于 30 的记录。');
  else lines.push('下一步：改变行序和重复值，用另一批独立核对。');
  lines.push('只比较提交结果，不能据此判断能力变化、解题方式或检查器版本。');
  element.textContent = lines.join('\n');
}

export function attachDeliveryRetest(container, savedBatches = [], saveReceipt = null) {
  container.innerHTML = '<p data-batch-history style="white-space:pre-wrap"></p><div data-current-batch></div>';
  const history = container.querySelector('[data-batch-history]');
  const slot = container.querySelector('[data-current-batch]');
  let receipts = savedBatches;
  renderBatchHistory(history, receipts);
  slot.innerHTML = '<button type="button" class="simple-btn-soft" data-retest>用陌生样例复测</button>';
  let seed;
  function generate() {
    const random = window.crypto.getRandomValues(new Uint32Array(1))[0];
    seed = random === seed ? (random + 1) >>> 0 : random;
    const sample = deliverySample(seed);
    let reviewed = false;
    slot.innerHTML = `
      <p><strong>配送时长 · 虚构 CSV</strong><br>在新副本里用自己的检查器跑这批数据。15 至 30 分钟含两端，低于 15 或高于 30 才异常。同一时长的不同记录要逐行检查。</p>
      <textarea data-csv rows="5" readonly aria-label="虚构配送样例 CSV" style="width:100%"></textarea>
      <button type="button" class="simple-btn-soft" data-copy>复制样例 CSV</button>
      <span data-copy-status role="status"></span>
      <p>仅填检查器输出的异常行编号，按逗号、空格或换行分隔；无输出填“无”。勿粘贴真实数据。</p>
      <textarea rows="2" data-output aria-label="本批异常行编号" autocomplete="off" spellcheck="false" style="width:100%"></textarea>
      <button type="button" class="simple-btn-soft" data-compare>校验编号</button>
      <button type="button" class="simple-link-btn" data-fresh>换一批并清空复测</button>
      <p data-result role="status" style="white-space:pre-wrap;overflow-wrap:anywhere"></p>
      <div data-receipt-consent hidden>
        <p>仅本批首次有效比对可保存。确认后，样例种子和合法编号只交给本机服务临时复算。最近两批的版本、批次标识、日期和漏报／误报数随项目备份，不存编号或 CSV。</p>
        <button type="button" class="simple-btn-soft" data-save-batch>保存本批摘要</button>
      </div>
      <p data-receipt-status role="status"></p>
      <p>默认仅本页比对。无法确认如何生成、是否借助外援或是否已独立掌握。保存自检或关闭会清空未保存的复测。</p>`;
    const csv = slot.querySelector('[data-csv]');
    const output = slot.querySelector('[data-output]');
    const result = slot.querySelector('[data-result]');
    const copied = slot.querySelector('[data-copy-status]');
    csv.value = sample.csv;
    slot.querySelector('[data-copy]').onclick = async () => {
      try {
        await navigator.clipboard.writeText(sample.csv);
        copied.textContent = '已复制虚构样例。';
      } catch {
        csv.select();
        copied.textContent = '请手动复制上方 CSV。';
      }
    };
    const consent = slot.querySelector('[data-receipt-consent]');
    const saveButton = slot.querySelector('[data-save-batch]');
    const receiptStatus = slot.querySelector('[data-receipt-status]');
    let candidate = '';
    saveButton.onclick = async () => {
      if (!candidate || output.value !== candidate || saveButton.disabled || !saveReceipt) return;
      const comparison = compareDelivery(sample, candidate);
      if (comparison.error) return;
      const canonical = candidate.trim() === '无' ? '无'
        : candidate.trim().toUpperCase().split(/[\s,，、;；]+/).filter(Boolean).join(',');
      const controls = [saveButton, output, slot.querySelector('[data-fresh]'), slot.querySelector('[data-compare]')];
      controls.forEach(el => { el.disabled = true; });
      receiptStatus.textContent = '本机正在重新核对…';
      try {
        const saved = await saveReceipt({ version: DELIVERY_VERSION, seed, output: canonical,
          previousBatch: receipts[0]?.batch || '' });
        if (saved?.ok) {
          receipts = saved.batches;
          renderBatchHistory(history, receipts);
          consent.hidden = true;
          candidate = '';
          receiptStatus.textContent = '摘要已保存。本批只记一次。';
        } else if (saved?.error === 'stale_review' || saved?.error === 'stage_changed') {
          candidate = '';
          consent.hidden = true;
          receiptStatus.textContent = '已有更新，本批未写入。请保留自检草稿，重新打开后换批。';
        } else receiptStatus.textContent = '未能确认结果，可重试。';
      } catch {
        receiptStatus.textContent = '未能确认结果，可安全重试。';
      } finally {
        controls.forEach(el => { el.disabled = false; });
      }
    };
    output.oninput = () => {
      candidate = '';
      consent.hidden = true;
      result.textContent = '';
      receiptStatus.textContent = '';
    };
    slot.querySelector('[data-fresh]').onclick = generate;
    slot.querySelector('[data-compare]').onclick = () => {
      candidate = '';
      consent.hidden = true;
      receiptStatus.textContent = '';
      const check = compareDelivery(sample, output.value);
      if (check.error) {
        result.textContent = check.error;
        return;
      }
      const lines = ['系统校验样例结果 · ' + (reviewed ? '同批修订' : '本批首次比对')];
      if (!reviewed && saveReceipt) {
        candidate = output.value;
        consent.hidden = false;
      } else if (reviewed) lines.push('同批改答不参与历史对照。请换一批复测。');
      reviewed = true;
      const describe = rows => rows.map(r => r.id + '（' + r.minutes + ' 分）').join('、');
      if (check.matches) lines.push('提交的编号与本批预期完全一致。换一批再跑，检查结果是否稳定。');
      if (check.missed.length) lines.push('漏报：' + describe(check.missed) + '。检查两侧条件是否用“或”连接、相同时长的记录是否被合并。');
      if (check.extra.length) lines.push('误报：' + describe(check.extra) + '。只标出严格小于 15 或严格大于 30 的行。');
      result.textContent = lines.join('\n');
    };
    csv.focus();
  }
  slot.querySelector('[data-retest]').onclick = generate;
}

// Only an explicit project confirmation can leave this exercise. No answers,
// artifact claims, files or rewards are sent.
const logicPair = {
  challenge: '库存表 · 找出库存量不在 10 至 20 件以内的货号。',
  transfer: '质检表 · 找出实测值不在 91 至 97 毫米以内的批号。',
  criterion: '上下限都算合格。选出所有越界项，不多选、不漏选。'
};
const logicTasks = {
  challenge: { label: '货号 / 件', lo: 10, hi: 20, rows: [['A',10],['B',9],['C',15],['D',20],['E',21]] },
  transfer: { label: '批号 / 毫米', lo: 91, hi: 97, rows: [['S',98],['T',97],['U',91],['V',90],['W',95]] }
};

const expressPair = {
  challenge: '模拟草稿：仅存本机。点“发布”后同伴可见，成功时显示“已发布”。',
  transfer: '模拟订单：离线时待发送。联网后点“重试”，出现订单号才算提交成功。',
  criterion: '给新手选三句话，按「现状 → 下一步 → 成功标志」依次点选。不要多作承诺；再点可撤销。'
};
const expressTasks = {
  challenge: {
    rows: [['A','看到“已发布”才算发布成功'], ['B','同伴现在已经能看到'],
      ['C','草稿现在只在这台电脑上'], ['D','点“发布”让同伴看到'], ['E','点“保存”就能分享']],
    ordered: ['C','D','A'], why: '保存在本机不等于已分享。'
  },
  transfer: {
    rows: [['U','点“重试”就一定成功'], ['V','看到订单号才算提交成功'],
      ['W','订单还没发出去'], ['X','商家已接单'], ['Y','联网后点“重试”']],
    ordered: ['W','Y','V'], why: '重试是动作，订单号是结果，不能据此断言商家已接单。'
  }
};

function button(action, label, selected = null, disabled = false) {
  const pressed = selected === null ? '' : ' aria-pressed="' + selected + '"';
  return '<button type="button" class="simple-btn-soft" data-pilot="' + action + '"' + pressed +
    (disabled ? ' disabled' : '') + '>' + (selected ? '✓ ' : '') + label + '</button>';
}
function row(...buttons) {
  return '<div style="display:flex;gap:6px;flex-wrap:wrap;margin:8px 0">' + buttons.join('') + '</div>';
}
const paragraph = text => '<p class="simple-card-sub">' + text + '</p>';
function expected(task) {
  if (task.ordered) return task.ordered;
  return task.rows.filter(([, n]) => n < task.lo || n > task.hi).map(([id]) => id);
}
function fresh() {
  return { selected: [], hint: false, help: '', novel: '' };
}

export function createLogicPilot() { return createPilot('logic'); }
export function createExpressionPilot() { return createPilot('express'); }

function createPilot(topic) {
  const express = topic === 'express';
  const pair = express ? expressPair : logicPair;
  const tasks = express ? expressTasks : logicTasks;
  const name = express ? '表达小试' : '逻辑小试';
  let current = null;
  let trial = null;
  let draft = fresh();
  let closed = false;
  let projectState = '';
  const track = () => (express ? 'express-' : '') + (trial.support === 'supported' ? 'transfer' : 'practice');

  function projectPreview() {
    const plan = logicProjectPlan(track());
    const intro = paragraph(trial.next) + '<strong>' + plan.title + '</strong>' +
      paragraph('第一步：' + plan.milestones[0]) +
      paragraph('交付：' + plan.milestones.at(-1));
    if (projectState === 'saving') return intro + paragraph('正在确认项目…');
    if (projectState === 'created' || projectState === 'reused') {
      return intro + paragraph(projectState === 'created'
        ? '已保存到「成长」，可从「今天」继续。没有启动计时。'
        : '已有同一小试项目，保留原进度和状态，没有重复创建。') +
        row(button('view-project', '查看成长项目'), button('done', '关闭'));
    }
    if (projectState === 'full') return intro + paragraph('项目已满，未创建或移除任何项目。') +
      row(button('done', '关闭'));
    return intro + paragraph('确认后保存本地项目和小试来源，不保存答案、不读取文件。新项目会成为当前项目；已有同一项目则沿用。不会创建任务或启动计时。') +
      (projectState === 'error' ? paragraph('没能确认保存结果，可安全重试。') : '') +
      row(button('create-project', projectState === 'error' ? '重试立项' : '确认立项'), button('done', '暂不立项'));
  }

  function projectResult(response) {
    if (closed || projectState !== 'saving') return;
    if (response?.ok && response.project?.id && response.project.logicTrialRef === logicProjectPlan(track()).ref) {
      projectState = response.reused ? 'reused' : 'created';
    } else {
      projectState = response?.error === 'project_limit' ? 'full' : 'error';
    }
  }

  function content() {
    if (!trial) return row(button('open', '查看' + name + ' · 约 2 分钟'));
    if (trial.phase === 'closed') return projectPreview();
    if (trial.phase === 'offer') return paragraph(trial.reason) +
      paragraph((express ? '只看你怎么选句和排序，不评写作或教学能力。' : '先查库存，再自由选择是否换一张质检表。') +
        '练习不计分，答案不进档案；结束后可自选立项。') +
      row(button('try', '试一试'), button('skip', '暂不尝试'));
    if (tasks[trial.phase]) {
      const task = tasks[trial.phase];
      const second = trial.phase === 'transfer';
      return '<strong>' + (second ? '2 / 2　' : '1 / 2　') + trial[trial.phase] + '</strong>' +
        paragraph(pair.criterion + (express ? '' : '　' + task.label)) +
        row(...task.rows.map(([id, n]) => button('pick-' + id, id + ' · ' + n, draft.selected.includes(id),
          express && draft.selected.length === 3 && !draft.selected.includes(id)))) +
        (express ? paragraph('当前顺序：' + (draft.selected.join(' → ') || '待选')) : '') +
        (draft.hint ? paragraph(express
          ? '已用提示：先看事情进展到了哪一步。按下按钮是动作，不是成功的证据。'
          : '已用提示：分别检查小于 ' + task.lo + ' 和大于 ' + task.hi + ' 的值。本题按有提示记录。')
          : row(button('hint', '看提示（会记录）'))) +
        paragraph('本题是否用过外部帮助？仅按自报，不监测其他应用。') +
        row(button('solo', '没有', draft.help === 'solo'), button('help', '用过', draft.help === 'help'),
          button('unknown', '不确定', draft.help === 'unknown')) +
        (second ? paragraph(express ? '此前做过这道具体的订单选句题吗？' : '此前做过这道具体的质检题吗？') +
          row(button('new', '第一次做', draft.novel === 'new'), button('seen', '做过或不确定', draft.novel === 'seen')) : '') +
        row(button('submit', '核对答案', null, !ready()), button('skip', '停止'));
    }
    const attempt = trial.attempts.at(-1);
    const task = tasks[trial.phase === 'review' || trial.attempts.length === 1 ? 'challenge' : 'transfer'];
    const answer = expected(task);
    const feedback = express
      ? (attempt.passed ? '三句事实与顺序都对。' : answer.every(id => draft.selected.includes(id))
        ? '三句事实都选对了，顺序还要调整。' : '有选项与原文不符。') +
        '你选了 ' + draft.selected.join(' → ') + '。参考顺序：' +
        answer.map(id => id + ' ' + task.rows.find(([key]) => key === id)[1]).join(' → ') + '。' + task.why
      : (attempt.passed ? '选对了。' : '这次没有完全选对。') + '你选了 ' +
        draft.selected.join('、') + '；越界项是 ' + answer.join('、') + '。等于边界不算越界。';
    const result = paragraph(feedback) +
      paragraph((draft.hint ? '已用页内提示。' : '未用页内提示。') +
        ({ solo: '自报无外援。', help: '自报有外援。', unknown: '外援情况未知。' })[draft.help]);
    if (trial.phase === 'review') return result + paragraph(express ? '换成订单提示，再给新手选一次说明吗？' : '想换成质检批次，再用一次相同的规则吗？') +
      row(button('try_transfer', '换题试试'), button('stop', '到此为止'));
    return result + paragraph(trial.support === 'supported'
      ? (express ? '按本次作答和自报，你在新场景中独立选对并排好了三句话。还没有检验独立写作或教学。'
        : '按本次作答和自报，你在新表上独立用对了这条规则。仅适用于这两题。')
      : '本轮还不能确认独立迁移，不代表能力不足。') +
      row(button('continue', '看下一步建议'), button('stop', '到此为止'));
  }

  function ready() {
    return (express ? draft.selected.length === 3 : draft.selected.length > 0) && draft.help && (trial.phase !== 'transfer' || draft.novel);
  }

  function render(h) {
    if (closed) return '';
    if (h?.id !== topic || !['exploring', 'active'].includes(h.status) ||
        h.userCorrection?.action === 'not_my_strength') {
      if (trial) closed = true;
      trial = current = null;
      draft = fresh();
      return '';
    }
    current = h;
    return '<section class="simple-card" data-pilot-panel aria-label="' + name + '">' +
      '<div aria-live="polite">' + content() + '</div></section>';
  }

  function click(action) {
    if (!current || closed) return;
    const ctx = { consent: true, hypothesis: current };
    if (!trial) {
      if (action === 'open') trial = offerTrial({ ...ctx, ...pair, reason: express
        ? '把行话讲给新手：哪些话能让对方知道现在怎么做、如何确认成功？'
        : '这里试的是逻辑判断：字段和数字变了，你还能用同一条规则识别异常吗？' });
      return;
    }
    if (trial.phase === 'closed' && action === 'create-project' && (!projectState || projectState === 'error')) {
      projectState = 'saving';
      return { logicTrial: { track: track(), ref: logicProjectPlan(track()).ref, confirmed: true } };
    }
    if (trial.phase === 'closed' && action === 'done' && projectState !== 'saving') {
      trial = current = null;
      closed = true;
      return;
    }
    const task = tasks[trial.phase];
    if (task && action !== 'skip') {
      if (action === 'hint') draft.hint = true;
      if (['solo', 'help', 'unknown'].includes(action)) draft.help = action;
      if (trial.phase === 'transfer' && ['seen', 'new'].includes(action)) draft.novel = action;
      const id = task.rows.find(([key]) => action === 'pick-' + key)?.[0];
      if (express && id && draft.selected.length === 3 && !draft.selected.includes(id)) return;
      if (id) draft.selected = draft.selected.includes(id)
        ? draft.selected.filter(key => key !== id) : [...draft.selected, id];
      if (action !== 'submit' || !ready()) return;
      const answer = expected(task);
      const passed = draft.selected.length === answer.length && answer.every((key, i) =>
        task.ordered ? draft.selected[i] === key : draft.selected.includes(key));
      // Adapter-only sample, not a verified app artifact. No AI assistance assumed.
      const artifactId = 'sandbox:' + topic + ':' + trial.phase;
      trial = advanceTrial(trial, { ...ctx, action: 'record',
        artifact: { id: artifactId, status: 'verified',
          assistanceLevel: draft.help === 'solo' && !draft.hint ? 'independent' : 'unknown' },
        check: { task: trial[trial.phase], artifactId, criterion: pair.criterion, passed,
          hintsUsed: draft.hint, comparable: true, unfamiliar: draft.novel === 'new' } });
      return;
    }
    if (!trial.choices.includes(action)) return;
    if (action === 'continue') {
      // Show the suggestion only after a request; never start or schedule work.
      const suggestion = express ? (trial.support === 'supported'
        ? '下一步，试试不看选项自己写。' : '先练习把现状、动作和成功标志分开。') : trial.suggestion;
      trial = advanceTrial(trial, { ...ctx, action });
      draft = fresh();
      trial = { ...trial, next: suggestion };
      return;
    }
    trial = advanceTrial(trial, { ...ctx, action });
    draft = fresh();
    if (!trial || trial.phase === 'closed') {
      trial = current = null;
      closed = true;
    }
  }
  function currentTrial() {
    return trial?.phase==='closed' && trial.wantsMore===true ? structuredClone(trial) : null;
  }
  return { render, click, projectResult, currentTrial };
}
