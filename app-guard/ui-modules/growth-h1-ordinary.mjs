import {checkRecord,ordinaryCardTemplate} from './growth-lab-core.mjs';
export const WIN_PACK='win-rule-lab-v1',POCKET_PACK='pocket-local-1';
const ordinary=/^wr1_([rc])_([0-9a-f]{8})$/;
const pocket=Object.freeze({
 'rule-a':['模拟包装：封口松且二次检查仍松→复核；只换外盒且封口稳→放行。在纸上写出可执行的判断分支，再构造一个会推翻规则的样本。','换场景·档案归类：编号不符且复核仍不符→人工核对；重新编号且正文一致→放行。若两种情况同时出现怎么办？写判断、反例和进一步检查。'],
 'rule-b':['模拟零件：边缘缺口在两次转向观察后仍出现→复核；反光随角度消失→放行。写一条初筛规则，说明在哪种情况下规则不可靠。','换场景·书目匹配：作者与编号均不同→复核；仅封面更新且编号一致→放行。编号沿用但作者变了怎么办？说明可执行判断、替代解释和检查。'],
 'counter-a':['模拟计数器：连续读数突然多一格。提出两种原因，写一个能区分两者的小实验，并说明一种会让实验失效的情况。','换场景·预约日历：升级后同一时段偶有两个提醒。请提出两个可区分的解释，给出对照实验和推翻你首选判断的结果。'],
 'counter-b':['模拟分拣：同一批盒子在入口和出口计数不同。提出两种原因，一次低成本的对照检查，以及一种不能得出结论的结果。','换场景·灯光记录：换电池后两次亮度不一样。提出两个可区分的解释和一项对照，给出让你改判的结果及未排除因素。']
});
export const canAnswer=stage=>stage==='practice'||stage==='followup';
export function ordinaryValid(x){return x?.packVersion===WIN_PACK?ordinary.test(x.challengeId):x?.packVersion===POCKET_PACK&&Object.hasOwn(pocket,x.challengeId);}
export function ordinarySeed(record,now=Date.now()){
 const s=checkRecord(record);if(s.phase!=='practice'&&!(s.phase==='transfer'&&s.retest&&s.due<=now))return null;
 return {attemptId:s.id,packVersion:WIN_PACK,challengeId:'wr1_'+(s.route==='rule'?'r':'c')+'_'+s.seed.toString(16).padStart(8,'0'),stage:s.phase==='practice'?'practice':'followup',help:s.hinted?'hint':'unknown'};
}
export function ordinaryText(x){
 if(!ordinaryValid(x))return null;if(!canAnswer(x.stage))return x.stage==='waiting'?'仍在等待复测，本机不会提前出题。':'本次已到复盘，不能重新提交首次答案。';
 if(x.packVersion===POCKET_PACK)return pocket[x.challengeId][x.stage==='followup'?1:0];
 const m=ordinary.exec(x.challengeId);const c=ordinaryCardTemplate(parseInt(m[2],16),m[1]==='r'?'rule':'counter',x.stage==='followup'?'transfer':'practice');
 return [c.heading,c.columns.join(' · '),...[...c.rows,...c.probes].map(row=>row.join(' · ')),c.ask].join('\n');
}