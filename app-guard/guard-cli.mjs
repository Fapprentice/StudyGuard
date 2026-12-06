export function cliArgs(args) {
  const idx = (flag) => args.indexOf(flag);
  const val = (flag, fallback) => {
    const index = idx(flag);
    if (index < 0) return fallback;
    const value = Number(args[index + 1]);
    return Number.isFinite(value) ? value : fallback;
  };
  return { idx, val };
}
