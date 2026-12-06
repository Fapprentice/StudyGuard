export function buildTree(rows) {
  const byId = new Map();
  const children = new Map();
  for (const row of rows) {
    byId.set(row.id, row);
    if (!children.has(row.ppid)) children.set(row.ppid, []);
    children.get(row.ppid).push(row.id);
  }
  return { byId, children };
}

export function descendantsOf(tree, rootPid) {
  const out = [];
  const seen = new Set([rootPid]);
  const queue = [rootPid];
  let visited = 0;
  while (queue.length && visited++ < 5000) {
    const current = queue.shift();
    for (const child of tree.children.get(current) || []) {
      if (seen.has(child)) continue;
      seen.add(child);
      out.push(child);
      queue.push(child);
    }
  }
  return out;
}

export function blockedAncestor(tree, pid, match) {
  let current = pid;
  for (let depth = 0; depth < 10; depth++) {
    const node = tree.byId.get(current);
    if (!node || !node.ppid || node.ppid === current) return null;
    current = node.ppid;
    const ancestor = tree.byId.get(current);
    if (!ancestor) return null;
    const key = String(ancestor.name || '').toLowerCase().replace(/\.exe$/, '').trim();
    if (match.has(key)) return match.get(key);
  }
  return null;
}
