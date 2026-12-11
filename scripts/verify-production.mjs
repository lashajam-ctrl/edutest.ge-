// Read-only smoke check. No login credentials, real attempts, or user data are used.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';

// A narrow static HTML contract, not a browser interaction test. Do not pin
// translated marketing/helper copy: check the actual named, enabled control.
export function assertTestTypeFilter(html){
  const markup=String(html).replace(/<!--[\s\S]*?-->/g,'').replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,'');
  const attributes=source=>Object.fromEntries([...source.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)].map(m=>[m[1].toLowerCase(),m[2]??m[3]??m[4]??'']));
  const controls=[...markup.matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select\s*>/gi)].map(m=>({attrs:attributes(m[1]),body:m[2]})).filter(c=>c.attrs.id==='s-filter-testtype');
  assert.equal(controls.length,1,'Exactly one real test-type select is required');
  const {attrs,body}=controls[0];
  assert(!('disabled' in attrs)&&!('hidden' in attrs),'Test-type select must be enabled and not hidden');
  assert(!/(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(attrs.style??''),'Test-type select must not be visually hidden');
  assert((attrs['aria-label']??'').trim(),'Test-type select requires an accessible name');
  assert(/\brenderStudentTests\s*\(/.test(attrs.onchange??''),'Test-type select must be wired to catalogue rendering');
  const options=[...body.matchAll(/<option\b([^>]*)>([\s\S]*?)<\/option\s*>/gi)].map(m=>({attrs:attributes(m[1]),text:m[2].replace(/<[^>]*>/g,'').trim()}));
  for(const value of['','practice','sum']){
    const found=options.filter(o=>o.attrs.value===value);
    assert.equal(found.length,1,`Test-type select requires exactly one option value=${JSON.stringify(value)}`);
    assert(found[0].text,`Test-type option ${JSON.stringify(value)} needs visible text`);
    assert(!('disabled' in found[0].attrs)&&!('hidden' in found[0].attrs),`Test-type option ${JSON.stringify(value)} must be selectable`);
  }
}

export async function verifyProduction(originValue='https://edutest.ge',fetchImpl=fetch){
const origin=new URL(originValue).origin;
async function check(path,expected=200,options={}){const response=await fetchImpl(origin+path,{...options,signal:AbortSignal.timeout(20000)});assert.equal(response.status,expected,path);return response;}
const home=await check('/'),html=await home.text();
assert.match(html,/learning-hub\.js/);assertTestTypeFilter(html);
const assets=[...html.matchAll(/(?:src|href)=["'](\/[^"']+\.(?:js|css)(?:\?[^"']*)?)["']/g)].map(m=>m[1]);
for(const path of new Set(assets)){const response=await check(path),mime=response.headers.get('content-type')||'';assert.match(mime,path.split('?')[0].endsWith('.js')?/javascript/:/text\/css/);assert.doesNotMatch((await response.text()).slice(0,150),/<!doctype html/i);}
for(const path of ['/privacy','/terms'])await check(path);
for(const path of ['/api/auth/mfa','/api/learning/plan','/api/learning/weekly','/api/assessments/draft'])await check(path,401);
await check('/api/admin/question-bank-health?grade=3',403);
await check('/api/admin/question-reviews?grade=3',403);
for(const path of ['/api/assessments/start','/api/assessments/submit','/api/learning/practice','/api/ai/feedback'])await check(path,401,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
const catalog=await (await check('/api/assessments/catalog')).json();
const georgian=catalog.tests.filter(t=>t.grade===3&&t.subject==='ქართული'&&t.semester===2);
assert.ok(georgian.some(t=>t.testType==='practice'||t.testType==='mid'),'Grade 3 Georgian semester 2 practice');
return {origin,assets:new Set(assets).size,catalogTests:catalog.tests.length,grade3GeorgianSemester2:georgian.map(t=>({id:t.id,type:t.testType,count:t.count})),testTypeFilterChecked:true,anonymousAccessBlocked:true,checks:'passed'};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{console.log(JSON.stringify(await verifyProduction(process.argv[2]),null,2));}
  catch(error){console.error(error?.message??String(error));process.exitCode=1;}
}
