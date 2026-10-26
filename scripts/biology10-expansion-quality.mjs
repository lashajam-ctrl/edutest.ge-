import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {validateExpansionQuestion,normalizedPrompt} from './bank-expansion-quality.mjs';
const families={naturalSelection:[121,131,141,161],adaptation:[122,142,152,162],producer:[123,133,153,163],resilience:[125,145,155,165],homeostasis:[126,136,146,166],ethics:[128,138,158,168],mutations:[129,169],research:[130,150,160,170],predator:[134,144,154]};
// Explicit IDs inspected with their answer options; never infer tags from keywords.
export const biology10Regroup=Object.freeze(Object.fromEntries([
 ...Object.entries(families).flatMap(([f,ids])=>ids.map(n=>[`v28-GE-G10-SC-S2-${n}`,`bio10s2-reviewed:${f}`])),
 ...[[1,'naturalSelection'],[2,'adaptation'],[5,'producer']].map(([n,f])=>[`v28-bio-g10-s2-${String(n).padStart(3,'0')}`,`bio10s2-reviewed:${f}`]),
 ...[[6,'naturalSelection'],[7,'predator'],[10,'enzyme']].map(([n,f])=>[`v28f-10-2-ბიოლოგია-${String(n).padStart(2,'0')}`,`bio10s2-reviewed:${f}`]),
 ...[39,59,69,79,89,99,109].map(n=>[`v28-GE2-G10-SC-S2-${String(n).padStart(3,'0')}`,'bio10s2-reviewed:enzyme'])
]));
export function repairBiology10Rows(rows){
 const byId=new Map(rows.map(q=>[q.id,q]));
 for(const id of Object.keys(biology10Regroup)){const q=byId.get(id);assert.ok(q,`Missing reviewed ID ${id}`);assert.equal(q.grade,10);assert.equal(q.semester,2);assert.equal(q.subject,'ბიოლოგია');assert.equal(q.active,1);}
 return rows.map(q=>Object.hasOwn(biology10Regroup,q.id)?{...q,semantic_group_id:biology10Regroup[q.id]}:{...q});
}
// These pins guard drift AFTER option-by-option editorial review; they do not
// constitute independent proof of scientific correctness or teacher approval.
const editorialPins=Object.freeze({
 'richness-evenness':'6fd31441d14d66b66b12767c64c0bc2f90b6e1280582d01594ab7651c95681be',
 'genetic-drift':'136ec30edc7f92645e2c412f49d9b8a9eeff5660bc06d57f4ec0d92678775081',
 'gene-flow':'def3f281f6898748651204df428252ad89c80e58adc21ae86dc4366f40cbb6de',
 'succession-contrast':'5f3fcd453d7430df058fb1b4efa69b4a919f7176beed3a30f2ed7bbf8000bb97',
 'biomagnification':'d8c958709c5755b0430b75e605f204b264f230aa17495d851a634aa0587fc2c5',
 'density-dependence':'dae71b4d074242adaab3289c752224abcdb080740a8c49a19b487bed4f1c3185',
 'competition-experiment':'04b2c15be43671ad42fc87ba841e9f82bbbec87f0aa0821aee3bd5a651dd7f86'
});
export function biology10ReviewFingerprint(q){return createHash('sha256').update(JSON.stringify([q.text,q.options,q.correct,q.optionReview,q.explanation])).digest('hex');}
const value=(text,label)=>{const m=text.match(new RegExp('(?:^|[ ;:])'+label+'\\s*=\\s*(\\d+)(?!\\d|[.,]\\d)','u'));assert.ok(m,`Missing integer ${label}`);return Number(m[1]);};
export function verifyBiology10Evidence(q){
 if(Object.hasOwn(editorialPins,q.family)){assert.equal(biology10ReviewFingerprint(q),editorialPins[q.family],'Conceptual task changed: renew content review');return 'assistant_option_by_option_review_only';}
 const v=label=>value(q.text,label);let expected;
 if(q.family==='allele-frequency'){
  assert.match(q.text,/დიპლოიდური/);assert.match(q.text,/აუტოსომური/);assert.match(q.text,/ორი ასლი/);const total=v('AA')+v('Aa')+v('aa');assert.ok(total>0);expected=`${(2*v('AA')+v('Aa'))/(2*total)*100}%`;
 }else if(q.family==='energy-transfer-efficiency'){
  assert.match(q.text,/პირველადი მომხმარებლების ენერგიის რა პროცენტი/);assert.match(q.text,/ერთი წლის განმავლობაში/);assert.match(q.text,/ერთსა და იმავე ფართობზე/);assert.ok(v('პირველადი მომხმარებლები')>0);assert.ok(v('მეორეული მომხმარებლები')<=v('პირველადი მომხმარებლები'));expected=`${v('მეორეული მომხმარებლები')/v('პირველადი მომხმარებლები')*100}%`;
 }else if(q.family==='quadrat-estimate'){
  assert.match(q.text,/ოთხი/);assert.match(q.text,/შემთხვევითად/);assert.match(q.text,/გადაუფარავი/);assert.match(q.text,/შევაფასებთ/);assert.ok(v('თითოეული მოედნის ფართობი')>0);const count=['პირველში','მეორეში','მესამეში','მეოთხეში'].reduce((s,k)=>s+v(k),0);expected=`დაახლოებით ${count/(4*v('თითოეული მოედნის ფართობი'))*v('მთელი მდელოს ფართობი')}`;
 }else assert.fail('Unreviewed biology family');
 assert.ok(expected&&!/NaN|Infinity/.test(expected));
 const options=q.options.map(x=>normalizedPrompt(x).replace(/\d+(?:[.,]\d+)?/gu,n=>String(Number(n.replace(',','.')))));
 assert.equal(new Set(options).size,4,'Equivalent answer options');assert.equal(q.options.filter(x=>x===expected).length,1);assert.equal(q.options[q.correct],expected,'Prompt/key mismatch');assert.ok(q.explanation.includes(expected),'Explanation/result mismatch');
 return 'prompt_evidence_recomputation';
}
export function validateBiology10Batch(questions){
 assert.ok(questions.length>0);
 for(const field of ['id','family'])assert.equal(new Set(questions.map(q=>q[field])).size,questions.length,`Duplicate ${field}`);
 return questions.map(q=>{validateExpansionQuestion(q);assert.equal(q.grade,10);assert.equal(q.semester,2);assert.equal(q.subject,'ბიოლოგია');assert.equal(q.prerequisiteMinGrade,10);assert.equal(q.evidenceKind,'explicit_teaching_scenario');assert.match(q.text,/პირობით/);assert.ok(q.curriculumTheme);assert.equal(q.optionReview.length,4);assert.ok(q.optionReview.every(x=>x.length>=30));assert.equal(new Set(q.optionReview.map(normalizedPrompt)).size,4);assert.equal(q.explanation,q.optionReview[q.correct]);assert.match(q.sourceUrl,/^https:\/\/openstax\.org\/books\/biology-2e\/pages\//);return {id:q.id,check:verifyBiology10Evidence(q)};});
}
