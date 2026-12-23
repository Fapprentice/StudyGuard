// Advice only: milestones and receipts remain untouched.
export const directionExperimentId = 'direction-experiment-v1';

export function experimentNext(project, artifacts, nowMs = Date.now()) {
  if (!project || project.status !== 'active' || project.directionId !== directionExperimentId ||
      typeof project.id !== 'string' || !project.id) return null;
  const result=(kind,reason,step)=>({kind,reason,step,projectId:project.id});
  const resume=()=>result('resume','现有记录不足，不能判断进展。','继续原计划，或补一份与当前里程碑对应的产物记录。');
  const [first,second]=Array.isArray(project.milestones)?project.milestones:[];
  const created=Date.parse(project.createdAt);
  if (!Number.isSafeInteger(nowMs) || !(created>0 && created<=nowMs && nowMs-created<7*86400000) ||
      !first?.id || !second?.id || first.id===second.id || !Array.isArray(artifacts)) return resume();
  const confirmed=artifacts.filter(a=>a?.projectId===project.id && typeof a.id==='string' && a.id &&
    a.status==='verified' && a.receipt?.output?.confirmed===true &&
    Date.parse(a.ts)>=created && Date.parse(a.ts)<=nowMs);
  const initial=confirmed.filter(a=>a.milestoneId===first.id);
  const variant=confirmed.some(a=>a.milestoneId===second.id &&
    initial.some(b=>b.id!==a.id && Date.parse(b.ts)<Date.parse(a.ts)));
  if (variant) return result('review','两个阶段都有确认产物；尚不能据此认定独立迁移。','对照两个结果和同一判据，标注提示与独立部分；由你决定继续或回到主线。');
  if (initial.length && second.status==='active') return result('variant','已确认第一阶段产物，尚未找到匹配的后续产物。','保留同一验收标准，换一个陌生但相当的例子做一次，记录用了哪些帮助。');
  if (initial.length || first.status!=='active') return resume();
  return result('output','当前阶段还没有可确认的产物记录；这不代表没有完成。','沿原计划留一份可核对的小样，写下一条验收标准。');
}
