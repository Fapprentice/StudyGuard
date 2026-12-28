// 能力插件：Obsidian 双向知识库同步（obsidian-sync）
// 托管文件监听与定时同步生命周期，并门控 /api/obsidian/* 路由。

export function createObsidianPlugin({ obsidian, health = null, log = null, handleObsidianRoute = null, bootDelayMs = 3500 }) {
  if (!obsidian || typeof obsidian.status !== 'function' || typeof obsidian.syncNow !== 'function') {
    throw new TypeError('createObsidianPlugin requires a valid obsidian bridge');
  }
  if (!Number.isFinite(bootDelayMs) || bootDelayMs < 0) {
    throw new TypeError('createObsidianPlugin bootDelayMs must be a non-negative finite number');
  }

  let bootTimer = null;
  let periodicTimer = null;
  let epoch = 0;

  function clearTimers() {
    if (bootTimer) { clearTimeout(bootTimer); bootTimer = null; }
    if (periodicTimer) { clearInterval(periodicTimer); periodicTimer = null; }
  }

  function runSync(reason) {
    const myEpoch = epoch;
    return obsidian.syncNow({ reason }).then((r) => {
      if (myEpoch !== epoch) return r;
      const linked = (r && r.totalLinked != null) ? r.totalLinked : (obsidian.status()?.stats?.totalLinked || 0);
      if (health) {
        if (r && r.ok) health.recordOk('obsidian', `已关联 ${linked} 篇`, 'Obsidian 双向库');
        else if (r && r.error) health.recordError('obsidian', r.error, 'Obsidian 双向库');
      }
      return r;
    }).catch((e) => {
      if (myEpoch !== epoch) return;
      if (health) health.recordError('obsidian', e, 'Obsidian 双向库');
      if (typeof log === 'function') log('OBSIDIAN-PLUGIN-ERR', '', (e && e.message) || String(e));
      else console.error('[plugin-obsidian] syncNow failed:', e);
    });
  }

  return {
    id: 'obsidian-sync',
    name: 'Obsidian 双向知识库',
    description: '自动双向同步本地 Obsidian Markdown 笔记与成长成果，支持在知识库中直达原文。',
    category: 'integration',
    uiSlots: ['obsidianBar'],
    service: obsidian,

    getStatus(enabled) {
      if (!enabled) return { state: 'disabled', label: '插件已关闭' };
      const st = obsidian.status();
      if (st.lastError) return { state: 'warn', label: st.lastError };
      const linked = st.stats && Number.isFinite(Number(st.stats.totalLinked))
        ? Number(st.stats.totalLinked)
        : (Number(st.totalLinked) || 0);
      return {
        state: st.enabled && st.vaultPath ? 'active' : 'standby',
        label: st.enabled && st.vaultPath ? `已关联 ${linked} 篇` : '未绑定仓库',
      };
    },

    onEnable() {
      epoch += 1;
      clearTimers();
      if (typeof obsidian.startWatcher === 'function') obsidian.startWatcher();
      bootTimer = setTimeout(() => { bootTimer = null; runSync('boot'); }, bootDelayMs);
      bootTimer.unref();
      periodicTimer = setInterval(() => { runSync('periodic'); }, 60_000);
      periodicTimer.unref();
    },

    onDisable() {
      epoch += 1;
      clearTimers();
      if (typeof obsidian.stopWatcher === 'function') obsidian.stopWatcher();
      if (health) health.recordOk('obsidian', '插件已关闭', 'Obsidian 双向库');
    },

    dispose() {
      epoch += 1;
      clearTimers();
      if (typeof obsidian.stopWatcher === 'function') obsidian.stopWatcher();
    },

    matchesRoute(url) {
      return typeof url === 'string' && url.startsWith('/api/obsidian/');
    },

    async handleRoute(req, res, ctx) {
      if (typeof handleObsidianRoute === 'function') {
        return handleObsidianRoute(req, res, ctx);
      }
      return false;
    },
  };
}
