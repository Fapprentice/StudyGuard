// StudyGuard 3.0 统一子系统健康诊断中心（终结静默 catch {} 黑盒）
// 记录每个后台节点（账本、手机 Relay、手表、米家雷达、Obsidian、无感巡检、传感器网格）的最后心跳、耗时与错误。

export function createHealthMonitor({ maxRecentErrors = 30 } = {}) {
  const nodes = new Map();
  const recentErrors = [];

  function ensure(name, label = name) {
    if (!nodes.has(name)) {
      nodes.set(name, {
        name,
        label,
        status: 'idle', // ok | warn | error | idle
        okCount: 0,
        errorCount: 0,
        consecutiveErrors: 0,
        lastOkAt: '',
        lastErrorAt: '',
        lastError: '',
        detail: '',
      });
    } else if (label && nodes.get(name).label === name) {
      nodes.get(name).label = label;
    }
    return nodes.get(name);
  }

  function register(name, label) {
    ensure(name, label);
  }

  function recordOk(name, detail = '', label = '') {
    const n = ensure(name, label || name);
    n.okCount += 1;
    n.consecutiveErrors = 0;
    n.lastOkAt = new Date().toISOString();
    n.lastError = '';
    n.status = 'ok';
    if (detail) n.detail = String(detail).slice(0, 200);
    return n;
  }

  function recordWarn(name, detail = '', label = '') {
    const n = ensure(name, label || name);
    n.status = 'warn';
    if (detail) n.detail = String(detail).slice(0, 200);
    return n;
  }

  function recordError(name, err, label = '') {
    const n = ensure(name, label || name);
    const msg = (err && typeof err === 'object' && err.message) ? String(err.message) : String(err || 'unknown error');
    const nowIso = new Date().toISOString();
    n.errorCount += 1;
    n.consecutiveErrors += 1;
    n.lastErrorAt = nowIso;
    n.lastError = msg.slice(0, 240);
    n.status = n.consecutiveErrors >= 2 ? 'error' : 'warn';
    recentErrors.unshift({
      ts: nowIso,
      node: name,
      label: n.label,
      message: n.lastError,
    });
    if (recentErrors.length > maxRecentErrors) recentErrors.length = maxRecentErrors;
    return n;
  }

  function snapshot() {
    const list = [...nodes.values()].map((n) => ({ ...n }));
    const errorNodes = list.filter((n) => n.status === 'error').length;
    const warnNodes = list.filter((n) => n.status === 'warn').length;
    const overall = errorNodes > 0 ? 'error' : (warnNodes > 0 ? 'warn' : 'ok');
    return {
      ok: true,
      overall,
      errorNodes,
      warnNodes,
      nodes: list,
      recentErrors: recentErrors.slice(0, 15),
      checkedAt: new Date().toISOString(),
    };
  }

  return {
    register,
    recordOk,
    recordWarn,
    recordError,
    snapshot,
  };
}
