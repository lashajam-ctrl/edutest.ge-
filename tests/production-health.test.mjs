import test from 'node:test';
// Deployment-filter canary: tests-only commits run CI without deploying the Worker.
import assert from 'node:assert/strict';
import {assertTestTypeFilter,verifyProduction} from '../scripts/verify-production.mjs';
const select=`<select id="s-filter-testtype" aria-label="ტესტის ტიპი" onchange="renderStudentTests()"><option value="">ყველა სახეობა</option><option value="practice">სავარჯიშო</option><option value="sum">შემაჯამებელი</option></select>`;
test('real filter passes without obsolete helper copy',()=>assert.doesNotThrow(()=>assertTestTypeFilter(select)));
test('translated labels and attribute order do not change the filter contract',()=>{
  assert.doesNotThrow(()=>assertTestTypeFilter(`<SELECT onchange='renderStudentTests()' aria-label='Test type' id='s-filter-testtype'><OPTION value='sum'>Summary</OPTION><OPTION value=''>All</OPTION><OPTION value='practice'>Practice</OPTION></SELECT>`));
});
for(const[name,html]of[
  ['old helper text alone','ხელმისაწვდომი ტიპების ჩვენება'],
  ['id on a different element','<div id="s-filter-testtype">ხელმისაწვდომი ტიპების ჩვენება</div>'],
  ['commented-out control',`<!-- ${select} -->`],
  ['control inside script string',`<script>const unused=${JSON.stringify(select)}</script>`],
  ['duplicate controls',select+select],
  ['disabled select',select.replace('<select ','<select disabled ')],
  ['hidden select',select.replace('<select ','<select hidden ')],
  ['visually hidden select',select.replace('<select ','<select style="display: none" ')],
  ['missing accessible name',select.replace('aria-label="ტესტის ტიპი"','')],
  ['no change handler',select.replace('onchange="renderStudentTests()"','')],
  ['unrelated handler',select.replace('renderStudentTests()','void(0)')],
  ['missing practice option',select.replace('<option value="practice">სავარჯიშო</option>','')],
  ['wrong summative value',select.replace('value="sum"','value="summary"')],
  ['required option outside select',select.replace('<option value="sum">შემაჯამებელი</option>','')+'<option value="sum">შემაჯამებელი</option>'],
  ['disabled practice option',select.replace('value="practice"','disabled value="practice"')],
  ['hidden summative option',select.replace('value="sum"','hidden value="sum"')],
  ['empty option text',select.replace('სავარჯიშო</option>','</option>')],
  ['duplicate required option',select.replace('</select>','<option value="sum">Other summary</option></select>')],
])test('rejects '+name,()=>assert.throws(()=>assertTestTypeFilter(html)));

function mockSite({wrongStatusPath,badAsset=false,missingPractice=false}={}){
  const calls=[];
  const fetch=async(url,options={})=>{
    const path=new URL(url).pathname+new URL(url).search;calls.push({path,method:options.method??'GET',body:options.body});
    if(path==='/')return new Response(`<script src="/learning-hub.js"></script><link href="/app.css" rel="stylesheet">${select}`);
    if(path==='/learning-hub.js')return new Response('window.test=true',{headers:{'content-type':badAsset?'text/html':'text/javascript'}});
    if(path==='/app.css')return new Response('body{}',{headers:{'content-type':'text/css'}});
    if(path==='/privacy'||path==='/terms')return new Response('Public policy');
    if(path==='/api/assessments/catalog')return Response.json({tests:missingPractice?[]:[{id:'fixture-only',grade:3,subject:'ქართული',semester:2,testType:'mid',count:10}]});
    const status=path===wrongStatusPath?200:path.startsWith('/api/admin/')?403:401;
    return Response.json({error:'Synthetic access denial'},{status});
  };return{fetch,calls};
}
test('complete smoke continues through assets, policy, access guards and catalogue',async()=>{
  const site=mockSite(),r=await verifyProduction('https://fixture.invalid',site.fetch);assert.equal(r.checks,'passed');assert.equal(r.testTypeFilterChecked,true);assert.equal(r.assets,2);assert.equal(site.calls.length,16);
  assert.deepEqual(site.calls.filter(c=>c.method==='POST').map(c=>c.path),['/api/assessments/start','/api/assessments/submit','/api/learning/practice','/api/ai/feedback']);
  assert(site.calls.filter(c=>c.method==='POST').every(c=>c.body==='{}'));
});
test('anonymous access failures are not masked',async()=>{const site=mockSite({wrongStatusPath:'/api/assessments/draft'});await assert.rejects(verifyProduction('https://fixture.invalid',site.fetch),/\/api\/assessments\/draft/);});
test('bad asset MIME is still rejected',async()=>{const site=mockSite({badAsset:true});await assert.rejects(verifyProduction('https://fixture.invalid',site.fetch));});
test('missing grade3 practice is still rejected',async()=>{const site=mockSite({missingPractice:true});await assert.rejects(verifyProduction('https://fixture.invalid',site.fetch),/Grade 3 Georgian/);});
