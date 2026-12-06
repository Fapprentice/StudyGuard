// StudyGuard 3.1 系统人格预设与系统剧本库（从 growth.mjs 独立拆出）

export const PERSONA_PRESETS = {
  'calm-copilot': {
    id: 'calm-copilot',
    name: '冷静副脑',
    tone: '冷静、直接、客观，必要时给清晰建议，不羞辱',
    prefix: '【系统】',
  },
  'sharp-coach': {
    id: 'sharp-coach',
    name: '毒舌教练',
    tone: '一针见血、节奏紧凑、高标准但讲道理',
    prefix: '【教练】',
  },
  'warm-partner': {
    id: 'warm-partner',
    name: '温和搭档',
    tone: '温和、稳定、重视可持续节奏与低状态恢复',
    prefix: '【搭档】',
  },
};

export const SYSTEM_TEMPLATES = {
  general: {
    id: 'general',
    name: '全方位成长系统',
    badge: '均衡推荐',
    desc: '均衡提升专注、专业技能、精力作息与思考输出',
    recommendedConstraint: 'balanced',
    personaStyle: 'calm-copilot',
    attributes: [
      { id: 'focus', name: '专注力', icon: '◈' },
      { id: 'craft', name: '专业技能', icon: '◆' },
      { id: 'vitality', name: '精力作息', icon: '☀' },
      { id: 'output', name: '思考输出', icon: '✦' },
    ],
    mainTitle: '推进今天最重要的一件核心事项',
    daily: [
      { id: 'daily_sleep', title: '按约定时间休整 / 保证睡眠', attrId: 'vitality', estMin: 10, rewardMin: 10, rewardExp: 25 },
      { id: 'daily_review', title: '整理 1–2 条关键概念或复盘笔记', attrId: 'output', estMin: 15, rewardMin: 15, rewardExp: 30 },
    ],
    defaultContracts: [
      { trigger: '打开短视频或信息流准备摸鱼时', action: '先做 2 次生理叹息，然后回到主线只推进 5 分钟' },
    ],
  },
  exam: {
    id: 'exam',
    name: '考试 / 自学突破系统',
    badge: '考研 · 考公',
    desc: '围绕教材推进、刷题错题复盘与考前作息稳定',
    recommendedConstraint: 'strict',
    personaStyle: 'sharp-coach',
    attributes: [
      { id: 'mastery', name: '知识掌握', icon: '◆' },
      { id: 'drill', name: '做题手感', icon: '◈' },
      { id: 'recall', name: '错题复盘', icon: '✦' },
      { id: 'vitality', name: '精力作息', icon: '☀' },
    ],
    mainTitle: '攻克当前章节核心概念并留一句自己的解释',
    daily: [
      { id: 'daily_mistakes', title: '复盘 2 道错题并写清原因', attrId: 'recall', estMin: 15, rewardMin: 15, rewardExp: 30 },
      { id: 'daily_sleep', title: '23:30 前放下手机进入休息', attrId: 'vitality', estMin: 10, rewardMin: 10, rewardExp: 25 },
    ],
    defaultContracts: [
      { trigger: '做题卡壳想切屏刷视频时', action: '立刻标记卡点，先做 1 道旧错题的费曼回忆' },
    ],
  },
  builder: {
    id: 'builder',
    name: '独立开发 / 创作系统',
    badge: '研发 · 创作',
    desc: '聚焦深度编码与创作产出、防切屏分心与体能续航',
    recommendedConstraint: 'balanced',
    personaStyle: 'calm-copilot',
    attributes: [
      { id: 'shipping', name: '工程交付', icon: '◆' },
      { id: 'focus', name: '深度专注', icon: '◈' },
      { id: 'writing', name: '表达输出', icon: '✦' },
      { id: 'vitality', name: '体能续航', icon: '☀' },
    ],
    mainTitle: '完成当前项目的一个可验证最小里程碑',
    daily: [
      { id: 'daily_log', title: '写下 3 行今日开发/创作进展记录', attrId: 'writing', estMin: 10, rewardMin: 10, rewardExp: 25 },
      { id: 'daily_move', title: '离开屏幕活动/散步 15 分钟', attrId: 'vitality', estMin: 15, rewardMin: 15, rewardExp: 30 },
    ],
    defaultContracts: [
      { trigger: '等待编译或测试时顺手点开资讯/社区', action: '站起来拉伸 60 秒，不打开新的娱乐标签页' },
    ],
  },
  language: {
    id: 'language',
    name: '语言精进 / 听说读写系统',
    badge: '英语 · 外语',
    desc: '围绕可理解输入、主动回忆复述与每日沉浸式输出构建长期语感',
    recommendedConstraint: 'balanced',
    personaStyle: 'warm-partner',
    attributes: [
      { id: 'input', name: '精听精读', icon: '◈' },
      { id: 'speaking', name: '口语输出', icon: '✦' },
      { id: 'vocab', name: '语块记忆', icon: '◆' },
      { id: 'vitality', name: '精力作息', icon: '☀' },
    ],
    mainTitle: '精读/精听 1 段原生材料并用目标语复述 3 句核心观点',
    daily: [
      { id: 'daily_shadow', title: '跟读或影子练习 15 分钟', attrId: 'speaking', estMin: 15, rewardMin: 15, rewardExp: 30 },
      { id: 'daily_fsrs', title: '完成今日 3 张语块间隔回忆抽查', attrId: 'vocab', estMin: 10, rewardMin: 10, rewardExp: 25 },
    ],
    defaultContracts: [
      { trigger: '晚上想刷娱乐视频时', action: '先完成 1 条 30 秒外语费曼口述抽查再切换' },
    ],
  },
  reset: {
    id: 'reset',
    name: '作息与精力重塑系统',
    badge: '低耗重启',
    desc: '适合倦怠期与熬夜恢复，先稳住睡眠节律、轻度运动与最小微行动',
    recommendedConstraint: 'gentle',
    personaStyle: 'warm-partner',
    attributes: [
      { id: 'sleep', name: '睡眠节律', icon: '☀' },
      { id: 'energy', name: '体能恢复', icon: '◆' },
      { id: 'focus', name: '微步专注', icon: '◈' },
      { id: 'calm', name: '情绪秩序', icon: '✦' },
    ],
    mainTitle: '完成 15 分钟无干扰微步推进（不求完美，先启动）',
    daily: [
      { id: 'daily_winddown', title: '23:00 放下手机进入睡前降噪', attrId: 'sleep', estMin: 10, rewardMin: 15, rewardExp: 30 },
      { id: 'daily_walk', title: '户外步行或拉伸 15 分钟', attrId: 'energy', estMin: 15, rewardMin: 15, rewardExp: 30 },
    ],
    defaultContracts: [
      { trigger: '22:30 后还想继续刷手机熬夜时', action: '启动 60 秒生理叹息重置舱，把手机放到床外充电' },
    ],
  },
};
