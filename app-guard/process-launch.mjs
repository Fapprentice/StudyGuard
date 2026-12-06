import { once } from 'node:events';

export async function launchDetachedProcess(spawnProcess, executable, args) {
  const child = spawnProcess(executable, args, { detached: true, stdio: 'ignore' });
  await once(child, 'spawn');
  child.unref();
}
