(function(){
  'use strict';

  let serverSessionId=null;
  let serverSubmitting=false;
  let pendingResume=null,draftRevision=0,draftOwner='',deadlineMs=0,clockOffset=0;
  let draftPromise=null,draftTimer=null,lastDraft='',draftConflict=false;
  const owner=()=>CUR_USER?String(CUR_USER.id||CUR_USER.email)+'|'+String(typeof EDUTEST_AUTH_GENERATION==='number'?EDUTEST_AUTH_GENERATION:0):'';
  function draftStatus(message,reload=false){
    let box=document.getElementById('assessment-save-status');
    if(!box){const host=document.getElementById('q-opts')?.parentElement;if(!host)return;box=document.createElement('div');box.id='assessment-save-status';box.setAttribute('role','status');box.style.cssText='padding:10px 0;font-size:14px;';host.append(box);}
    box.replaceChildren(document.createTextNode(message));
    if(reload){const b=document.createElement('button');b.className='btn btn-outline btn-sm';b.textContent='შენახული ვერსიის გახსნა';b.onclick=()=>resumeSavedAssessment(serverSessionId);box.append(b);}
  }
  function draftBody(){return {sessionId:serverSessionId,answers:qAnswers,questionIndex:qIdx,revision:draftRevision};}
  let pendingDraftSave=null;
  let draftView=0;
  const draftSignature=()=>JSON.stringify([qAnswers,qIdx]);
  const draftPaneActive=()=>Boolean(document.getElementById('p-take-test')?.classList.contains('active'));
  const draftScope=()=>({id:serverSessionId,identity:draftOwner,view:draftView,revision:draftRevision});
  const sameDraftScope=scope=>scope.id===serverSessionId&&scope.identity===owner()&&scope.view===draftView&&scope.revision===draftRevision&&draftPaneActive();
  async function saveDraft(){
    if(!deadlineMs)return false;
    if(draftPromise){await draftPromise;return saveDraft();}
    if(!serverSessionId||owner()!==draftOwner||draftConflict)return !draftConflict;
    const id=serverSessionId,identity=draftOwner;
    const data=draftBody(),signature=JSON.stringify([data.answers,data.questionIndex]);
    if(pendingDraftSave&&(pendingDraftSave.id!==id||pendingDraftSave.identity!==identity))pendingDraftSave=null;
    if(!pendingDraftSave&&signature===lastDraft)return true;
    const remaining=deadlineMs-performance.now()-clockOffset;
    if(remaining<0&&!pendingDraftSave){
      draftStatus('ტესტის დრო ამოიწურა. ბოლო ცვლილებები არ შენახულა. შეგიძლია გახსნა შენახული ვერსია.',true);
      return false;
    }
    // Retry the original serialized packet before sending changes typed
    // afterwards. Its receipt must not acknowledge those newer edits.
    const packet=pendingDraftSave||{id,identity,signature,revision:data.revision,body:JSON.stringify(data)};
    pendingDraftSave=packet;
    draftStatus('პასუხები ინახება…');
    draftPromise=(async()=>{try{
      // Beyond the deadline the same packet can only recover a prior receipt.
      const saveTimeout=remaining<0?3000:Math.max(250,Math.min(15000,Math.ceil(deadlineMs-performance.now()-clockOffset)));
      const response=await fetch('/api/assessments/draft',{method:'POST',credentials:'include',signal:AbortSignal.timeout(saveTimeout),headers:{'Content-Type':'application/json'},body:packet.body});
      const result=await response.json().catch(()=>({}));
      if(id!==serverSessionId||identity!==owner()||pendingDraftSave!==packet)return false;
      if(response.status===409){pendingDraftSave=null;draftConflict=true;draftStatus('ტესტი სხვა ჩანართში შეიცვალა. გახსენი შენახული ვერსია.',true);return false;}
      if(response.status===410){pendingDraftSave=null;draftStatus('ტესტის დრო ამოიწურა. ბოლო ცვლილებები არ შენახულა. შეგიძლია გახსნა შენახული ვერსია.',true);return false;}
      if(!response.ok||result.saved!==true||result.revision!==packet.revision+1){
        if(response.status>=400&&response.status<500&&response.status!==408&&response.status!==429)pendingDraftSave=null;
        throw new Error('save');
      }
      forgetInput(id);pendingDraftSave=null;draftRevision=result.revision;lastDraft=packet.signature;
      if(JSON.stringify([qAnswers,qIdx])===lastDraft)draftStatus('✓ პასუხები შენახულია');
      return true;
    }catch{if(id===serverSessionId&&identity===owner())draftStatus('პასუხების შენახვა ვერ დადასტურდა. არ დახურო გვერდი; კავშირის აღდგენისას კვლავ ვცდით.');return false;}
    finally{draftPromise=null;}})();
    const saved=await draftPromise;
    // A click or keystroke during the request is not covered by its ack.
    if(saved&&id===serverSessionId&&identity===owner()&&JSON.stringify([qAnswers,qIdx])!==lastDraft)return saveDraft();
    return saved;
  }
  // Keep only pending learner input in this tab, never the test payload.
  const recoveryKey='edutest.pending.v1';
  const changes=typeof BroadcastChannel==='function'?new BroadcastChannel('edutest.draft.cleanup'):null;
  function pendingInput(){
    try{return JSON.parse(sessionStorage.getItem(recoveryKey));}catch{return null;}
  }
  function forgetInput(id){
    try{if(!id||pendingInput()?.sessionId===id)sessionStorage.removeItem(recoveryKey);}catch{}
  }
  function clearEverywhere(id){
    forgetInput(id);changes?.postMessage({id});
  }
  window.clearPendingAssessmentInput=()=>{clearEverywhere(null);window.discardAssessmentDraftChanges();};
  let closedView=-1;
  changes?.addEventListener('message',({data})=>{
    forgetInput(data.id);
    if(!data.id)draftConflict=true;
    if(data.id===serverSessionId)closedView=draftView;
  });
  function recoverInput(fresh){
    const row=pendingInput();
    if(!row)return;
    if(row.user!==CUR_USER?.cloudId){forgetInput();return;}
    if(row.sessionId!==serverSessionId)return;
    if(row.revision!==fresh.revision||fresh.deadlineAt<=fresh.serverNow||
       row.test!==String(curTest.id)||!Number.isInteger(row.questionIndex)||
       row.questionIndex<0||row.questionIndex>=curTestQs.length||
       !row.answers||typeof row.answers!=='object'||draftSignature()!==lastDraft){
      forgetInput(serverSessionId);return;
    }
    qAnswers=row.answers;qIdx=row.questionIndex;
    renderQ();buildDots();
  }
  // The browser may cancel ordinary fetches on reload. Use the same
  // revision guard as autosave and never claim a receipt on unload.
  window.addEventListener('pagehide',event=>{
    if(event.persisted||closedView===draftView||!serverSessionId||owner()!==draftOwner||!draftPaneActive()||
       draftConflict||serverSubmitting||
       draftSignature()===lastDraft)return;
    if(CUR_USER?.cloudId)try{
      sessionStorage.setItem(recoveryKey,JSON.stringify({...draftBody(),user:CUR_USER.cloudId,test:String(curTest.id)}));
    }catch{}
    try{
      void fetch('/api/assessments/draft',{method:'POST',credentials:'include',
        keepalive:true,headers:{'Content-Type':'application/json'},
        body:JSON.stringify(draftBody())}).catch(()=>{});
    }catch{}
  });
  window.flushAssessmentDraft=saveDraft;
  window.discardAssessmentDraftChanges=function(){
    forgetInput(serverSessionId);
    clearTimeout(draftTimer);draftTimer=null;
    ++draftView;
    serverSessionId=null;pendingDraftSave=null;draftOwner='';lastDraft='';draftConflict=false;
  };
  document.addEventListener('input',()=>{clearTimeout(draftTimer);draftTimer=setTimeout(saveDraft,600);});
  document.addEventListener('change',()=>{clearTimeout(draftTimer);draftTimer=setTimeout(saveDraft,300);});
  document.addEventListener('click',event=>{if(event.target.closest?.('#p-take-test')){clearTimeout(draftTimer);draftTimer=setTimeout(saveDraft,300);}});
  setInterval(()=>{if(document.getElementById('p-take-test')?.classList.contains('active')&&!serverSubmitting)saveDraft();},10000);
  window.addEventListener('online',saveDraft);
  window.addEventListener('beforeunload',event=>{if(serverSessionId&&owner()===draftOwner&&JSON.stringify([qAnswers,qIdx])!==lastDraft){event.preventDefault();event.returnValue='';}});
  window.resumeSavedAssessment=async function(id){
    const identity=owner();
    try{const r=await fetch('/api/assessments/draft?sessionId='+encodeURIComponent(id),{credentials:'include',cache:'no-store'});const data=await r.json();if(identity!==owner())return;
      if(!r.ok)throw new Error(data.error);pendingResume=data;curTest=data.test;go('take-test');
    }catch(error){announce(error.message||'ტესტი ვერ აღდგა.');}
  };
  window.refreshSavedAssessments=async function(){
    if(CUR_USER?.cloudId&&pendingInput()?.user!==CUR_USER.cloudId)forgetInput();
    const identity=owner(),home=document.getElementById('s-home');if(!identity||!home||CUR_USER.role!=='student')return;
    let box=document.getElementById('saved-assessments');if(!box){box=document.createElement('section');box.id='saved-assessments';box.className='card learning-panel';box.setAttribute('aria-live','polite');home.prepend(box);}
    try{const r=await fetch('/api/assessments/draft',{credentials:'include',cache:'no-store'}),data=await r.json();if(identity!==owner())return;if(!r.ok)throw new Error('load');box.replaceChildren();
      window.EDUTEST_SAVED_ASSESSMENTS=Array.isArray(data.sessions)?data.sessions:[];window.dispatchEvent(new CustomEvent('edutest-saved-assessments',{detail:window.EDUTEST_SAVED_ASSESSMENTS}));
      for(const item of window.EDUTEST_SAVED_ASSESSMENTS){const title=document.createElement('h3');title.textContent='გააგრძელე: '+item.test.title;const text=document.createElement('p');text.textContent='კითხვები და შენახული პასუხები შენარჩუნებულია. დრო გვერდის დახურვით არ ჩერდება.';const b=document.createElement('button');b.className='btn btn-primary';b.textContent=Date.now()>item.deadlineAt?'შენახული პასუხების გაგზავნა':'ტესტის გაგრძელება';b.onclick=()=>resumeSavedAssessment(item.sessionId);box.append(title,text,b);}
      box.hidden=!(data.sessions||[]).length;
    }catch{if(identity===owner()){box.hidden=false;box.textContent='დაწყებული ტესტების შემოწმება ვერ მოხერხდა. ';const b=document.createElement('button');b.className='btn btn-outline';b.textContent='ხელახლა ცდა';b.onclick=refreshSavedAssessments;box.append(b);}}
  };
  let catalogUserKey='';
  let catalogReady=false;
  let catalogLoading=null;
  function currentCatalogUserKey(){return CUR_USER?String(CUR_USER.email)+'|'+String(CUR_USER.role):'public';}
  window.EDUTEST_CATALOG_STATE='loading';

  function announce(message,tone='error'){
    const node=document.createElement('div');node.setAttribute('role',tone==='error'?'alert':'status');node.textContent=String(message||'');
    node.style.cssText='position:fixed;left:50%;top:18px;transform:translateX(-50%);z-index:100100;max-width:min(520px,calc(100vw - 24px));padding:12px 16px;border-radius:14px;color:#fff;font-weight:700;text-align:center;box-shadow:0 14px 34px rgba(35,22,36,.25);background:'+(tone==='success'?'#237c68':'#9f3f4c');
    document.body.appendChild(node);setTimeout(()=>node.remove(),5000);
  }

  function catalogErrorMessage(error){
    const message=String(error&&error.message||error||'');
    if(message.includes('ავტორიზაცია აუცილებელია'))return 'სესია დასრულდა — გთხოვთ, თავიდან შეხვიდეთ.';
    if(message.includes('ტესტის ახალი განსხვავებული კითხვები ამოიწურა'))return 'დღევანდელი განსხვავებული კითხვები უკვე გაიარეთ. ახალი ნაკრები ხვალ განახლდება.';
    return message||'ტესტი დროებით ვერ გაიხსნა. სცადეთ ხელახლა.';
  }

  function setCatalogMessage(message){
    const list=document.getElementById('s-test-list');
    if(!list)return;
    list.replaceChildren();
    const node=document.createElement('div');
    node.style.cssText='padding:28px;text-align:center;color:var(--gray)';
    node.textContent=message;
    list.appendChild(node);
  }

  function installCatalog(tests,replaceExisting){
    const incoming=Array.isArray(tests)?tests:[];
    const byId=new Map(incoming.map(test=>[String(test.id),Object.assign({},test,{serverBacked:true})]));
    if(replaceExisting){
      ALL_TESTS.splice(0,ALL_TESTS.length,...byId.values());
      catalogReady=true;
      window.EDUTEST_CATALOG_STATE='ready';
    }else{
      for(const test of byId.values()){
        const index=ALL_TESTS.findIndex(existing=>String(existing&&existing.id||'')===String(test.id));
        if(index>=0)ALL_TESTS[index]=Object.assign({},ALL_TESTS[index],test);
        else ALL_TESTS.push(test);
      }
    }
    if(typeof populateSubjectDropdown==='function')populateSubjectDropdown('s-filter-subject');
    if(typeof renderStudentTests==='function'&&document.getElementById('p-student')?.classList.contains('active'))renderStudentTests();
    if(typeof renderTeacherTests==='function'&&document.getElementById('p-teacher')?.classList.contains('active'))renderTeacherTests();
    if(typeof renderAssignPanel==='function')renderAssignPanel();
  }

  async function loadServerCatalog(force){
    const userKey=currentCatalogUserKey();
    if(!force&&catalogReady&&catalogUserKey===userKey)return true;
    if(catalogLoading){
      if(catalogUserKey===userKey)return catalogLoading;
      await catalogLoading;
      return loadServerCatalog(force);
    }
    catalogUserKey=userKey;
    window.EDUTEST_CATALOG_STATE='loading';
    catalogLoading=(async()=>{try{
      const response=await fetch('/api/assessments/catalog',{credentials:'include',cache:'no-store',headers:{Accept:'application/json'}});
      const data=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(data.error||'ტესტების კატალოგი ვერ ჩაიტვირთა');
      if(userKey!==currentCatalogUserKey())return false;
      installCatalog(data.tests||[],true);
      return true;
    }catch(error){
      if(userKey!==currentCatalogUserKey())return false;
      catalogReady=false;
      window.EDUTEST_CATALOG_STATE='error';
      setCatalogMessage(catalogErrorMessage(error));
      return false;
    }finally{catalogLoading=null;}})();
    return catalogLoading;
  }
  globalThis.refreshAssessmentCatalog=loadServerCatalog;

  function adaptQuestion(question){
    const q=Object.assign({},question,{_kaText:question.text,_kaOpts:Array.isArray(question.opts)?question.opts.slice():[]});
    if(q.type==='match'){
      q.pairs=(q.leftItems||[]).map(left=>[left,'']);
      q.correct=(q.rightOptions||[]).slice();
    }
    return q;
  }

  function adaptReviewed(question){
    const q=adaptQuestion(question);
    const answer=question.correctDisplay;
    if(q.type==='multiple_choice'||q.type==='true_false'||q.type==='mcq'||q.type==='tf'){
      q.correct=Math.max(0,(q.opts||[]).findIndex(option=>String(option)===String(answer)));
    }else if(q.type==='calc')q.correct=answer;
    else if(q.type==='order')q.correct=Array.isArray(answer)?answer:[];
    else if(q.type==='match'){
      const pairs=Array.isArray(answer)?answer:[];
      q.pairs=pairs;
      q.correct=pairs.map(pair=>pair[1]);
    }else if(q.type==='fill')q.blanks=Array.isArray(answer)?answer:[];
    delete q.correctDisplay;
    return q;
  }

  function resultBadge(pct){
    if(pct>=90)return {badge:'🏆 შესანიშნავი',bc:'b-blue'};
    if(pct>=70)return {badge:'✅ კარგი',bc:'b-green'};
    if(pct>=50)return {badge:'📘 ჩაბარებული',bc:'b-amber'};
    return {badge:'❌ გასაუმჯობესებელი',bc:'b-red'};
  }

  let opening=0;
  startTest=async function(){
    const token=++opening;
    const heading=document.getElementById('tt-title'),timer=document.getElementById('timer');
    const loading=on=>{
      for(const id of ['q-counter','q-dots','tt-progress-bar']){const n=document.getElementById(id);if(n)n.hidden=on;}
      if(on)timer.style.display='none';
    };
    clearInterval(timerInt);deadlineMs=0;loading(true);
    document.getElementById('q-card').inert=true;
    document.getElementById('q-card').style.visibility='hidden';
    heading.textContent='დაწყების დრო მოწმდება…';

    if(!CUR_USER){go('login');return;}
    let requestedId=curTest&&curTest.id;
    if(!requestedId){announce('ტესტი ვერ მოიძებნა.');go(curRole==='teacher'?'teacher':'student');return;}
    if(!curTest.serverBacked){
      const loaded=await loadServerCatalog(true);
      curTest=ALL_TESTS.find(test=>test&&test.serverBacked&&String(test.id)===String(requestedId))||null;
      if(!loaded||!curTest){
        announce('ტესტების კატალოგი განახლდა. გთხოვთ, აირჩიოთ ტესტი ხელახლა.');
        go(curRole==='teacher'?'teacher':'student');
        return;
      }
      requestedId=curTest.id;
    }
    if(typeof applyTestAgeMode==='function')applyTestAgeMode(curTest);
    if(typeof resetQuestionSpeech==='function')resetQuestionSpeech();
    const previousRotationNote=document.getElementById('q-rotation-note');
    if(previousRotationNote){previousRotationNote.classList.add('hidden');previousRotationNote.textContent='';}
    setTestLoading('ტესტი იტვირთება…');
    const identity=owner(),resumed=pendingResume;pendingResume=null;
    try{
      const response=resumed?null:await fetch('/api/assessments/start',{
        method:'POST',credentials:'include',headers:{'Content-Type':'application/json',Accept:'application/json'},
        body:JSON.stringify({phase:"prepare",testId:String(requestedId)}),signal:AbortSignal.timeout(30000)
      });
      const data=resumed||await response.json().catch(()=>({}));
      if(token!==opening||identity!==owner()||!draftPaneActive())return;
      if(response&&!response.ok){
        if(response.status===404){
          await loadServerCatalog(true);
          throw new Error('ტესტების კატალოგი განახლდა. გთხოვთ, აირჩიოთ ტესტი ხელახლა.');
        }
        throw new Error(data.error||'ტესტი ვერ დაიწყო');
      }
      ++draftView;
      serverSessionId=data.sessionId;pendingDraftSave=null;
      draftOwner=identity;draftRevision=data.revision||0;draftConflict=false;
      deadlineMs=0;
      curTestQs=(data.questions||[]).map(adaptQuestion);
      qIdx=Number(data.questionIndex||0);qAnswers=data.answers||{};_tabSwitchCount=0;
      lastDraft=JSON.stringify([qAnswers,qIdx]);draftStatus(data.resumed?'✓ ტესტი აღდგენილია':'✓ პასუხები ავტომატურად შეინახება');
      if(!curTestQs.length)throw new Error('ტესტისთვის კითხვები ვერ მოიძებნა');
      if(data.test){
        curTest.count=Number(data.test.count||curTestQs.length);
        if(data.test.componentCounts)curTest.componentCounts=data.test.componentCounts;
      }
      const rotationNote=document.getElementById('q-rotation-note');
      if(rotationNote){
        const reused=Number(data.rotation&&data.rotation.reusedGroups||0);
        rotationNote.classList.toggle('hidden',reused===0);
        rotationNote.textContent=reused
          ? '🔄 ახალი საკითხების ამოწურვის გამო '+reused+' ყველაზე დიდი ხნის უნახავი საკითხი დაბრუნდა; ერთ ტესტში ერთი და იგივე შინაარსი არ მეორდება.'
          : '';
      }
      if(timerInt)clearInterval(timerInt);
      if(heading)heading.textContent='დაწყების დრო მოწმდება…';
      const card=document.getElementById('q-card');
      const lock=on=>{card.inert=on;card.style.visibility=on?'hidden':'';loading(on);};
      lock(true);

      const scope=draftScope();
      const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
      const limit=performance.now()+14000;
      let retryAt=0;
      draftStatus('ტესტის დაწყების დრო მოწმდება…');
      // Never render the prompt on a guessed clock. A delayed ready response
      // need not block the independent, owned draft receipt.
      while((token===opening&&sameDraftScope(scope))&&performance.now()<limit){
        if(data.prepared&&performance.now()>=retryAt){
          retryAt=performance.now()+5000;
          void fetch('/api/assessments/start',{method:'POST',credentials:'include',
            headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(5000),
            body:JSON.stringify({phase:'ready',testId:String(requestedId),sessionId:scope.id})}).catch(()=>{});
          await wait(150);
        }
        const sent=performance.now();
        let fresh;
        try{
          const r=await fetch('/api/assessments/draft?sessionId='+encodeURIComponent(scope.id),{cache:'no-store',signal:AbortSignal.timeout(2200)});
          if(r.ok)fresh=await r.json();
        }catch{}
        const received=performance.now();
        if(!(token===opening&&sameDraftScope(scope)))return;
        if(received-sent>1000||fresh?.sessionId!==scope.id||![fresh.startedAt,fresh.serverNow,fresh.deadlineAt].every(Number.isSafeInteger)||
           fresh.deadlineAt<=fresh.startedAt||fresh.startedAt-fresh.serverNow>2000){
          await wait(450);continue;
        }
        if(fresh.revision!==scope.revision){draftConflict=true;throw Error('პასუხები შეიცვალა. განაახლე გვერდი.');}
        // Receipt time yields a lower bound on server time, never an early reveal.
        const release=received+fresh.startedAt-fresh.serverNow+3;
        while(performance.now()<release)await wait(Math.ceil(release-performance.now()));
        if(!(token===opening&&sameDraftScope(scope)))return;
        clockOffset=fresh.serverNow-received;deadlineMs=fresh.deadlineAt;
        if(heading)heading.textContent=curTest.title||txTitle(curTest);
        renderQ();buildDots();recoverInput(fresh);lock(false);
        break;
      }
      if(!(token===opening&&sameDraftScope(scope)))return;
      if(!deadlineMs)throw Error('დაწყების დრო ვერ დადასტურდა. სცადე ხელახლა.');
      draftStatus(data.resumed?'✓ ტესტი აღდგენილია':'✓ პასუხები ავტომატურად შეინახება');
      if(draftSignature()!==lastDraft)setTimeout(saveDraft,0);
      timerSec=Math.max(0,Math.ceil((deadlineMs-performance.now()-clockOffset)/1000));
      timer.style.display='';updateTimer();
      timerInt=setInterval(()=>{timerSec=Math.max(0,Math.ceil((deadlineMs-performance.now()-clockOffset)/1000));updateTimer();if(timerSec<=0){clearInterval(timerInt);finishTest();}},250);
      if(timerSec<=0){clearInterval(timerInt);finishTest();}
    }catch(error){
      if(token!==opening||identity!==owner())return;
      serverSessionId=null;
      announce(catalogErrorMessage(error));
      go(curRole==='teacher'?'teacher':'student');
    }
  };

  const previousStartTestById=startTestById;
  startTestById=async function(id,practice=false){
    let target=ALL_TESTS.find(test=>test&&test.serverBacked&&String(test.id)===String(id));
    if(!target){
      const loaded=await loadServerCatalog(true);
      target=ALL_TESTS.find(test=>test&&test.serverBacked&&String(test.id)===String(id));
      if(!loaded||!target){
        announce('ტესტების კატალოგი განახლდა. გთხოვთ, აირჩიოთ ტესტი ხელახლა.');
        go(curRole==='teacher'?'teacher':'student');
        return;
      }
    }
    return previousStartTestById(target.id,practice);
  };

  const hasVerifiedResult=data=>data?.result?.verified===true&&Array.isArray(data.result.reviewed)&&Number.isFinite(data.result.pct);
  globalThis.attachPendingStatus=function(summary,result,history=false){
    const id=result._serverAttemptId,identity=owner();
    if(!id||!identity||result._historyReadOnly||!Array.isArray(result.reviewed)||result.verified!==true||!assessmentScorePending(result))return;
    const label=(ka,en,ru)=>LANG==='en'?en:LANG==='ru'?ru:ka;
    const reasons={
      unavailable:label('შეფასების სერვისიდან პასუხი ვერ მივიღეთ.','The grading service did not return a usable response.','Не удалось получить ответ сервиса оценки.'),
      invalid_result:label('შემფასებლის პასუხის ფორმატი შეუსაბამოა.','The grading response had an invalid format.','Неверный формат ответа сервиса оценки.'),
      uncertain:label('ავტომატურმა შემფასებელმა ქულა საკმარისი სანდოობით ვერ დაადგინა.','The grader could not determine a score confidently.','Не удалось уверенно определить оценку.'),
      length_limit:label('ტექსტის სიგრძემ ავტომატური შეფასების ზღვარს გადააჭარბა.','The text exceeded the grading length limit.','Текст превышает ограничение длины для оценки.'),
      not_graded:label('ავტომატური შეფასება ვერ შესრულდა.','Automatic grading could not be completed.','Автоматическая оценка не выполнена.')
    };
    const categories=new Set(result.reviewed.filter(q=>q?.gradingStatus==='pending').map(q=>q.pendingReason));
    const retry=result.reviewed.find(q=>q.gradingStatus==='pending'&&q.pendingReason==='service_503_v1')?.id;
    const guide=document.createElement('p');
    const later=categories.size===1&&categories.has('unavailable');
    guide.textContent=[...Array.from(categories,c=>Object.hasOwn(reasons,c)?reasons[c]:''),
      later?label('სტატუსი მოგვიანებით შეამოწმე. თუ არ შეიცვალა, მიმართე მასწავლებელს.','Check later. If unchanged, ask your teacher.','Проверьте позже. Если изменений нет, обратитесь к учителю.'):
      label('პასუხის განხილვისთვის მიმართე მასწავლებელს.','Ask your teacher to review the answer.','Обратитесь к учителю для разбора ответа.'),
      label('ღილაკი მხოლოდ შენახულ შედეგს ამოწმებს.','This button only checks the saved result.','Кнопка только проверяет сохранённый результат.')
    ].filter(Boolean).join(' ');
    if(retry)guide.textContent=label('სერვისი დროებით მიუწვდომელი იყო. შეგიძლია ხელახლა შეაფასებინო ერთი შენახული პასუხი.','The service was unavailable. Retry grading one saved answer.','Сервис был недоступен. Можно повторить оценку одного сохранённого ответа.');
    summary.append(guide);
    const button=document.createElement('button'),note=document.createElement('p');
    button.type='button';button.className='btn btn-outline';
    button.textContent=retry?label('შეფასების ხელახლა ცდა','Retry grading','Повторить оценку'):label('სტატუსის შემოწმება','Check status','Проверить статус');
    note.setAttribute('role','status');
    button.onclick=async()=>{
      if(button.disabled||owner()!==identity)return;
      button.disabled=true;
      note.textContent=label('ვამოწმებთ…','Checking…','Проверяем…');
      let receipt;
      if(retry){
        try{
          const r=await fetch('/api/assessments/submit',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({sessionId:id,questionId:retry,action:'retry503'}),signal:AbortSignal.timeout(18000)});
          const data=r.ok?await r.json():null;
          if(hasVerifiedResult(data))receipt={state:'confirmed',data};
        }catch{}
      }
      receipt??=await lookupVerifiedSubmission(id);
      button.disabled=false;
      if(!button.isConnected||owner()!==identity||!document.querySelector(history?'#p-student.active #s-results:not(.hidden)':'#p-results.active'))return;
      const next=receipt.data?.result;
      if(receipt.state!=='confirmed'||next.testId!==result.testId||next.total!==result.total||
         next.reviewed.length!==result.reviewed.length||next.reviewed.some((q,i)=>q?.id!==result.reviewed[i]?.id)||
         (!assessmentScorePending(next)&&(next.scoreStatus!=='final'||!Number.isFinite(next.earned)||!(next.totalPts>0)))){
        note.textContent=label('სტატუსი ვერ შემოწმდა. სცადე ხელახლა.','Unable to check. Try again.','Не удалось проверить. Повторите попытку.');
        return;
      }
      if(assessmentScorePending(next)&&next.pending===result.pending&&next.reviewed.every((q,i)=>q.pendingReason===result.reviewed[i].pendingReason)){
        note.textContent=label('შეფასება ჯერ არ დასრულებულა. პასუხის ხელახლა გაგზავნა საჭირო არ არის.','Still awaiting grading. No need to resubmit.','Оценка ещё не готова. Повторная отправка не нужна.');
        return;
      }
      const updated={...result,...next,reviewed:history?next.reviewed:next.reviewed.map(adaptReviewed),_serverAttemptId:id};
      if(!assessmentScorePending(updated))Object.assign(updated,resultBadge(updated.pct));
      const index=SESSION_RESULTS.findIndex(item=>item._serverAttemptId===id);
      if(index>=0)SESSION_RESULTS.splice(index,1,updated);
      if(history){renderStudentResults();return;}
      _lastResult=updated;
      renderResultsPage(updated);
    };
    summary.append(button,note);
  };
  async function lookupVerifiedSubmission(sessionId){
    try{
      const response=await fetch('/api/assessments/submit?sessionId='+encodeURIComponent(sessionId),{
        method:'GET',credentials:'include',cache:'no-store',signal:AbortSignal.timeout(8000),headers:{Accept:'application/json'}
      });
      if(response.status===404)return {state:'missing'};
      const data=response.ok?await response.json().catch(()=>null):null;
      return hasVerifiedResult(data)?{state:'confirmed',data}:{state:'unknown'};
    }catch{return {state:'unknown'};}
  }
  function resultSideEffect(task){
    try{Promise.resolve(task()).catch(()=>console.warn('assessment_result_optional_step_failed'));}
    catch{console.warn('assessment_result_optional_step_failed');}
  }

  function showVerifiedResult(result){
    try{renderResultsPage(result);}
    catch{
      // A presentation error must not hide an already verified, saved result.
      console.warn('assessment_result_display_fallback');
      const summary=document.getElementById('res-summary'),review=document.getElementById('res-review');
      if(!summary||!review)throw new Error('შედეგის ეკრანი ვერ ჩაიტვირთა');
      summary.replaceChildren();review.replaceChildren();
      const title=document.createElement('h2');title.textContent=String(result.title||'ტესტის შედეგი');summary.append(title);
      const score=document.createElement('p');
      score.textContent=result.pending>0?'შედეგი შენახულია. შეფასების მოლოდინში: '+result.pending+' კითხვა.':String(result.pct)+'% — '+result.correct+'/'+result.total+' სწორი პასუხი';
      summary.append(score);
      const notice=document.createElement('p');notice.textContent='შედეგი შენახულია. ნაჩვენებია გამარტივებული ვერსია.';summary.append(notice);
      result.reviewed.forEach((q,i)=>{
        const item=document.createElement('section');item.style.cssText='padding:12px;margin:8px 0;border:1px solid var(--border);border-radius:12px';
        const text=document.createElement('p');text.textContent=(i+1)+'. '+String(q.text||'');item.append(text);
        const answerText=value=>{
          if(value===undefined||value===null||value==='')return 'პასუხი არ არის მონიშნული';
          if(Array.isArray(value))return value.join(' → ');
          if(typeof value==='object')return Object.values(value).join(' | ');
          if(['mcq','tf','multiple_choice','true_false'].includes(q.type)&&Array.isArray(q.opts))return String(q.opts[Number(value)]??value);
          return String(value);
        };
        const userAnswer=document.createElement('p');userAnswer.textContent='შენი პასუხი: '+answerText(q.ua);item.append(userAnswer);
        const status=document.createElement('p');status.textContent=q.gradingStatus==='pending'?'შეფასების მოლოდინში':(q.ok?'სწორია':'ქულა: '+Number(q.awardedPoints||0)+'/'+Number(q.pts||0));item.append(status);
        if(q.reveal!==false&&q.gradingStatus!=='pending'&&q.type!=='short_answer'){
          const correct=document.createElement('p');correct.textContent='სწორი პასუხი: '+answerText(q.type==='fill'?q.blanks:q.correct);item.append(correct);
        }
        if(q.explain&&q.reveal!==false){const explanation=document.createElement('p');explanation.textContent=String(q.explain);item.append(explanation);}
        review.append(item);
      });
    }
    go('results');
  }

  finishTest=async function(){
    hideSubmitModal();
    if(serverSubmitting)return;
    if(!deadlineMs)return;
    if(!serverSessionId){
      if(document.getElementById('p-results')?.classList.contains('active'))return;
      announce('უსაფრთხო ტესტის სესია ვერ მოიძებნა.');return;
    }
    serverSubmitting=true;
    const submittingOwner=owner(),submittingSession=serverSessionId;
    try{
      if(draftConflict){draftStatus('ჯერ გახსენი სხვა ჩანართში შენახული ვერსია.',true);return;}
      const saved=await saveDraft();
      if(!saved&&pendingDraftSave)return;
      if(owner()!==submittingOwner||serverSessionId!==submittingSession)return;
      if(draftConflict)return;
      setTestLoading('პასუხები სერვერზე მოწმდება…');
      const response=await fetch('/api/assessments/submit',{
        method:'POST',credentials:'include',signal:AbortSignal.timeout(60000),headers:{'Content-Type':'application/json',Accept:'application/json'},
        body:JSON.stringify({sessionId:serverSessionId,answers:qAnswers,draftRevision})
      });
      const data=await response.json().catch(()=>({}));
      if(owner()!==submittingOwner||serverSessionId!==submittingSession)return;
      if(data.code==='DRAFT_CONFLICT'){draftConflict=true;draftStatus('ტესტი სხვა ჩანართში შეიცვალა. გახსენი შენახული ვერსია.',true);return;}
      if(data.code==='DRAFT_EXPIRED_UNSAVED'){
        if(timerInt)clearInterval(timerInt);
        draftStatus('დრო ამოიწურა, მაგრამ ბოლო ცვლილებები სერვერზე არ შენახულა. შედეგი არ დაფიქსირებულა. შენახული ვერსიის გახსნით მხოლოდ დროულად შენახული პასუხები გაიგზავნება.',true);
        return;
      }
      if(!response.ok)throw new Error(data.error||'პასუხები ვერ ჩაიბარა სერვერმა');
      if(!data.result||data.result.verified!==true||!Array.isArray(data.result.reviewed)||!Number.isFinite(data.result.pct))throw new Error('შედეგი სრულად ვერ ჩაიტვირთა. სცადეთ ხელახლა');
      if(timerInt)clearInterval(timerInt);
      const result=Object.assign({},data.result||{});
      result.reviewed=(result.reviewed||[]).map(adaptReviewed);
      result.userId=CUR_USER&&CUR_USER.email||'guest';
      result.userGrade=Number(CUR_USER&&CUR_USER.grade||result.grade||1);
      result._serverAttemptId=submittingSession;
      Object.assign(result,resultBadge(Number(result.pct||0)));
      const grade=parseInt(CUR_USER&&CUR_USER.grade)||parseInt(result.grade)||1;
      let xpEarned=0;
      resultSideEffect(()=>{if(typeof calcXP==='function')xpEarned=calcXP(Number(result.pct||0),grade);});
      if(typeof _isDailyBonus!=='undefined'&&_isDailyBonus){xpEarned*=2;if(typeof markDailyDone==='function')resultSideEffect(()=>markDailyDone(CUR_USER.email));_isDailyBonus=false;}
      result.xpEarned=xpEarned;
      const previous=SESSION_RESULTS.findIndex(item=>item._serverAttemptId===submittingSession);
      if(previous>=0)SESSION_RESULTS.splice(previous,1,result);else SESSION_RESULTS.unshift(result);
      _lastResult=result;resultSideEffect(()=>saveResults());
      resultSideEffect(()=>clearEverywhere(submittingSession));
      showVerifiedResult(result);
      serverSessionId=null;
      draftOwner='';lastDraft='';
      if(typeof syncUserLearningState==='function')resultSideEffect(()=>syncUserLearningState());
      if(typeof showXpToast==='function'&&xpEarned)resultSideEffect(()=>showXpToast(xpEarned,null));
      if(typeof logAuditEvent==='function')resultSideEffect(()=>logAuditEvent('TEST_DONE_VERIFIED',(CUR_USER&&CUR_USER.email||'')+' | '+result.testId+' | '+result.pct+'%'));
      if(typeof refreshLearningPlan==='function')resultSideEffect(()=>refreshLearningPlan(true));
      if(typeof maybeAutoSpeakResult==='function')setTimeout(()=>{if(owner()===submittingOwner)resultSideEffect(()=>maybeAutoSpeakResult(result));},120);
    }catch(error){
      if(owner()!==submittingOwner||serverSessionId!==submittingSession)return;
      if(globalThis.performance&&performance.now()+clockOffset<deadlineMs){renderQ();buildDots();}
      const box=document.getElementById('q-opts');
      if(box){const retry=document.createElement('button');retry.className='btn btn-primary';retry.textContent='პასუხების ხელახლა გაგზავნა';retry.onclick=()=>finishTest();box.append(retry);}
      announce(catalogErrorMessage(error)+' პასუხები შენარჩუნებულია და შეგიძლიათ ხელახლა გაგზავნოთ.');
    }finally{serverSubmitting=false;}
  };

  loadBuilderCatalog=async function(){
    const box=document.getElementById('q-picker');if(!box)return;
    box.replaceChildren();const loading=document.createElement('div');loading.style.cssText='padding:16px;color:var(--gray)';loading.textContent='კითხვები იტვირთება…';box.appendChild(loading);
    try{
      const grade=Number(document.getElementById('b-grade')?.value||1),subject=document.getElementById('b-subj')?.value||'';
      const response=await fetch('/api/assessments/questions?grade='+encodeURIComponent(grade)+'&subject='+encodeURIComponent(subject)+'&limit=100',{credentials:'include',cache:'no-store'});
      const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||'კითხვები ვერ ჩაიტვირთა');
      _builderCatalog=data.questions||[];box.replaceChildren();
      if(!_builderCatalog.length){const empty=document.createElement('div');empty.style.cssText='padding:16px;color:var(--gray)';empty.textContent='ამ კლასისა და საგნისთვის კითხვები ვერ მოიძებნა.';box.appendChild(empty);return;}
      _builderCatalog.forEach((q,index)=>{
        const label=document.createElement('label');label.style.cssText='display:flex;gap:8px;align-items:flex-start;padding:8px;border-bottom:1px solid var(--border);font-size:12px;cursor:pointer';
        const input=document.createElement('input');input.type='checkbox';input.style.width='auto';input.checked=selQs.has(q.id);input.addEventListener('change',()=>toggleBuilderQ(q.id,input.checked));
        const text=document.createElement('span');text.textContent=(index+1)+'. '+String(q.text||'');label.append(input,text);box.appendChild(label);
      });updateBuilderCount();
    }catch(error){box.replaceChildren();const failed=document.createElement('div');failed.style.cssText='padding:16px;color:#b91c1c';failed.textContent=catalogErrorMessage(error);box.appendChild(failed);}
  };

  saveBuilderTest=async function(){
    try{
      const payload={title:(document.getElementById('b-title')?.value||'').trim(),subject:document.getElementById('b-subj')?.value||'',grade:Number(document.getElementById('b-grade')?.value||1),durationMinutes:Number(document.getElementById('b-time')?.value||20),attemptsAllowed:Number(document.getElementById('b-att')?.value||2),published:!!document.getElementById('b-pub')?.checked,questionIds:[...selQs]};
      const response=await fetch('/api/assessments/builder',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify(payload)});
      const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||'ტესტი ვერ შეიქმნა');
      if(data.test)installCatalog([data.test]);hideBuilder();if(typeof renderTeacherTests==='function')renderTeacherTests();announce('ტესტი შეიქმნა და უსაფრთხოდ შეინახა.','success');
    }catch(error){announce(catalogErrorMessage(error));}
  };

  async function loadPublicStats(){
    const status=document.getElementById('lp-live-status');if(status){status.textContent='რეალური მონაცემები იტვირთება…';status.setAttribute('aria-busy','true');}
    try{
      const response=await fetch('/api/public/stats',{cache:'no-store',headers:{Accept:'application/json'}}),data=await response.json();if(!response.ok)throw new Error();
      const values={'lp-question-count':data.questions,'lp-test-count':data.tests,'lp-subject-count':data.subjects,'lp-today-tests':data.todayTests,'lp-excellent':data.excellentBadges,'lp-average-score':data.averageScore};
      Object.entries(values).forEach(([id,raw])=>{const value=Math.max(0,Number(raw)||0),el=document.getElementById(id);if(el)el.textContent=value.toLocaleString('ka-GE');});
      if(status){status.textContent=Number(data.todayTests||0)?'მონაცემები განახლებულია რეალური აქტივობიდან.':'დღეს ჯერ დასრულებული ტესტი არ დაფიქსირებულა.';status.removeAttribute('aria-busy');}
    }catch{
      ['lp-question-count','lp-test-count','lp-subject-count','lp-today-tests','lp-excellent','lp-average-score'].forEach(id=>{const el=document.getElementById(id);if(el)el.textContent='—';});
      if(status){status.textContent='რეალური მაჩვენებლები დროებით მიუწვდომელია.';status.removeAttribute('aria-busy');}
    }
  }

  const previousGo=go;
  go=function(page){const result=previousGo(page);if(page==='student'||page==='teacher'||page==='admin')loadServerCatalog(false);return result;};
  document.addEventListener('DOMContentLoaded',()=>{loadServerCatalog(true);loadPublicStats();});
})();
