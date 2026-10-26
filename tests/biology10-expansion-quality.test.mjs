import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyBiology10Evidence as check,validateBiology10Batch as batch,repairBiology10Rows as repair,biology10Regroup as groups,biology10ReviewFingerprint as fingerprint} from '../scripts/biology10-expansion-quality.mjs';
const q=(family,text,answer)=>({family,text,options:[answer,'wrong A','wrong B','wrong C'],correct:0,explanation:answer});
const fixtures=[
 q('allele-frequency','დიპლოიდური აუტოსომური გენი; ორი ასლი; AA = 10; Aa = 20; aa = 20.','40%'),
 q('energy-transfer-efficiency','ერთსა და იმავე ფართობზე, ერთი წლის განმავლობაში; პირველადი მომხმარებლები = 500; მეორეული მომხმარებლები = 100; პირველადი მომხმარებლების ენერგიის რა პროცენტი','20%'),
 q('quadrat-estimate','ოთხი შემთხვევითად შერჩეული გადაუფარავი მოედანი; თითოეული მოედნის ფართობი = 2; პირველში = 2; მეორეში = 4; მესამეში = 6; მეოთხეში = 8; მთელი მდელოს ფართობი = 100. რას შევაფასებთ?','დაახლოებით 250')
];
for(const f of fixtures)test(`${f.family}: visible data independently determines the key`,()=>{
 assert.equal(check(f),'prompt_evidence_recomputation');assert.throws(()=>check({...f,correct:1}));assert.throws(()=>check({...f,explanation:'wrong result'}));assert.throws(()=>check({...f,text:f.text.replace(/= \d+/,'= 999')}));
});
test('scope and positive denominators required; decimals cannot be silently truncated',()=>{
 for(const [i,term]of [[0,'დიპლოიდური'],[0,'აუტოსომური'],[0,'ორი ასლი'],[1,'ერთი წლის განმავლობაში'],[1,'პირველადი მომხმარებლების ენერგიის რა პროცენტი'],[2,'შემთხვევითად'],[2,'გადაუფარავი'],[2,'ოთხი']])assert.throws(()=>check({...fixtures[i],text:fixtures[i].text.replace(term,'')}));
 assert.throws(()=>check({...fixtures[1],text:fixtures[1].text.replace('= 500','= 0')}));assert.throws(()=>check({...fixtures[2],text:fixtures[2].text.replace('= 2','= 0')}));
 for(const decimal of ['10.5','10,5'])assert.throws(()=>check({...fixtures[0],text:fixtures[0].text.replace('AA = 10','AA = '+decimal)}));
 assert.throws(()=>check({...fixtures[0],options:['40%','040%','x','y']}));
});
test('review fingerprints cover prompt, all options, key, rationales and explanation',()=>{
 const item={text:'original',options:['a','b','c','d'],correct:0,optionReview:['ra','rb','rc','rd'],explanation:'ra'};
 const original=fingerprint(item);for(const diff of [{text:'changed'},{options:['a','b','C','d']},{correct:2},{optionReview:['ra','rb','changed','rd']},{explanation:'changed'}])assert.notEqual(fingerprint({...item,...diff}),original);
 for(const family of ['richness-evenness','genetic-drift','gene-flow','succession-contrast','biomagnification','density-dependence','competition-experiment','unknown'])assert.throws(()=>check({...item,family}));
});
test('batch rejects wrong grade/semester, missing review or duplicate families',()=>{
 const f=fixtures[0],explanation=f.options[0]+' — independently recomputed from the visible values.';
 const item={...f,id:'fixture',text:'პირობით '+f.text,grade:10,semester:2,subject:'ბიოლოგია',prerequisiteMinGrade:10,topic:'genetics',curriculumTheme:'genetics',evidenceKind:'explicit_teaching_scenario',review:'assistant_content_reviewed',sourceUrl:'https://openstax.org/books/biology-2e/pages/19-1-population-evolution',explanation,optionReview:[explanation,'This second option counts carriers instead of allele copies.','This third option counts only one genotype rather than alleles.','This fourth option uses counts without the correct denominator.']};
 assert.equal(batch([item]).length,1);
 for(const diff of [{grade:9},{semester:1},{prerequisiteMinGrade:8},{subject:'ისტორია'},{optionReview:['short','short','short','short']},{correct:1}])assert.throws(()=>batch([{...item,...diff}]));
 assert.throws(()=>batch([item,{...item,id:'other'}]));assert.throws(()=>batch([]));
});
test('explicit repair only changes selection groups and is idempotent',()=>{
 const rows=Object.keys(groups).map(id=>({id,grade:10,semester:2,subject:'ბიოლოგია',active:1,semantic_group_id:'old:'+id,public_payload_json:'unchanged',answer_key_json:'unchanged',explanation:'unchanged'}));rows.push({id:'unrelated',grade:1,active:1});
 const next=repair(rows);assert.equal(Object.keys(groups).length,46);assert.deepEqual(repair(next),next);
 for(let i=0;i<rows.length;i++)assert.deepEqual({...next[i],semantic_group_id:rows[i].semantic_group_id},{...rows[i],semantic_group_id:rows[i].semantic_group_id});
 assert.deepEqual(next.at(-1),rows.at(-1));assert.throws(()=>repair(rows.slice(1)));for(const diff of [{grade:9},{semester:1},{subject:'ფიზიკა'},{active:0}])assert.throws(()=>repair(rows.map((q,i)=>i===0?{...q,...diff}:q)));
});
