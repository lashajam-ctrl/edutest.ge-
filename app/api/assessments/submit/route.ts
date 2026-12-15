import { env } from "cloudflare:workers";
import { after } from "next/server";
import { ensureSchema } from "@/db";
import { canonicalAssessmentSubject, gradeAssessmentAnswer, parsePublicPayload, Presentation, StoredAssessmentQuestion } from "@/lib/assessment";
import { correctKnownAnswerKey, correctKnownQuestionExplanation } from "@/lib/assessment-selection";
import { getSessionUser } from "@/lib/auth";
import { consumeRateLimit } from "@/lib/rate-limit";
import { sendAssessmentResultEmail } from "@/lib/result-email";
import { gradeOpenResponseWithAi } from "@/lib/ai-grading";

type SessionRow = { started_at:number; id: string; user_id: string; test_id: string; question_ids_json: string; presentation_json: string; status: string; expires_at: number };
type QuestionWithKey = StoredAssessmentQuestion & { answer_key_json: string; explanation: string };

// A dropped response does not say whether the write committed. This receipt
// is read-only, specific to one owned submitted session, and never grades.
export async function GET(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  const current = await getSessionUser(request);
  if (!current) return Response.json({ error: "ავტორიზაცია აუცილებელია" }, { status: 401, headers });
  if (!["student", "teacher", "admin"].includes(current.user.role)) {
    return Response.json({ error: "ამ ფუნქციაზე წვდომა არ გაქვთ." }, { status: 403, headers });
  }
  const sessionId = new URL(request.url).searchParams.get("sessionId");
  if (!sessionId || sessionId.length > 100) {
    return Response.json({ error: "ტესტის სესია არასწორია." }, { status: 400, headers });
  }
  const saved = await env.DB.prepare(`SELECT a.answers_json FROM attempts a
    INNER JOIN assessment_sessions s ON s.id = a.id AND s.user_id = a.user_id AND s.test_id = a.test_id
    WHERE a.id = ? AND a.user_id = ? AND s.status = 'submitted'`)
    .bind(sessionId, current.user.id).first<{ answers_json: string }>();
  if (!saved) return Response.json({ error: "დაფიქსირებული შედეგი ჯერ არ მოიძებნა." }, { status: 404, headers });
  return Response.json({ result: JSON.parse(saved.answers_json), replayed: true }, { headers });
}

const runtime=()=>env as unknown as Record<string,string|undefined>;
const enabled=()=>runtime().ASSESSMENT_RETRY_503_V1==="true";
const model=()=>runtime().OPENAI_MODEL||"gpt-5.6-sol";

async function reviewOne(id:string,presentation:Record<string,Presentation>,answers:Record<string,unknown>,userId:string,question:QuestionWithKey){
    const publicPayload = parsePublicPayload(question);
    const answerKey = correctKnownAnswerKey(question.id, JSON.parse(question.answer_key_json) as Record<string, unknown>);
    const deterministic = gradeAssessmentAnswer({ question, answerKey, userAnswer: answers[id], presentation: presentation[id], publicPayload });
    let gradingStatus: "graded" | "pending" = "graded";
    let pendingReason:string|undefined;
    let correct = deterministic.correct;
    let correctDisplay = deterministic.correctDisplay;
    let awardedPoints = correct ? Number(question.points) : 0;
    let gradingFeedback = "";
    let gradingConfidence: number | null = null;
    if (question.question_type === "short_answer" && answerKey.mode === "ai") {
      const aiGrade = await gradeOpenResponseWithAi({
        runtime: env as unknown as Record<string, string | undefined>,
        userId,
        grade: Number(question.grade),
        subject: question.subject,
        questionText: String(publicPayload.text ?? ""),
        userAnswer: answers[id],
        referenceAnswer: String(answerKey.referenceAnswer ?? ""),
        rationale: String(answerKey.rubric ?? question.explanation ?? ""),
        points: Number(question.points),
      });
      gradingStatus = aiGrade.status;
      if(gradingStatus==='pending')pendingReason=aiGrade.reasonCode==='AI_GRADING_503'&&enabled()?'service_503_v1':
        aiGrade.reasonCode==='AI_GRADING_LOW_CONFIDENCE'?'uncertain':'not_graded';
      correct = aiGrade.correct;
      correctDisplay = null;
      awardedPoints = aiGrade.awardedPoints;
      gradingFeedback = aiGrade.feedback;
      gradingConfidence = aiGrade.confidence;
    }
    let submittedAnswer = answers[id] ?? null;
    if (question.question_type === "multiple_choice" && Number.isInteger(Number(submittedAnswer)) && presentation[id]?.optionOrder) {
      submittedAnswer = presentation[id].optionOrder?.[Number(submittedAnswer)] ?? submittedAnswer;
    }
    const explain = gradingFeedback || (answerKey.mode === "ai" ? "" : correctKnownQuestionExplanation(question.id, question.explanation));
    return { ...publicPayload, id: question.id, pts: Number(question.points), ua: submittedAnswer, ok: correct, correctDisplay, explain, gradingStatus, pendingReason, awardedPoints, gradingConfidence, reveal: answerKey.mode === "ai" ? false : undefined };
}
function totals(reviewed:Reviewed[]){
  const graded = reviewed.filter(row => row.gradingStatus === "graded");
  const score = graded.reduce((sum, row) => sum + Number(row.awardedPoints || 0), 0);
  const maxScore = graded.reduce((sum, row) => sum + Number(row.pts || 0), 0);
  const correctCount = graded.filter(row => row.ok).length;
  const pendingCount = reviewed.length - graded.length;
  const scoreStatus = pendingCount === 0 ? "final" : graded.length === 0 ? "pending" : "provisional";
  const percentage = maxScore ? Math.round(score / maxScore * 100) : 0;
  return {graded,score,maxScore,correctCount,pendingCount,scoreStatus,percentage};
}
type Reviewed = Awaited<ReturnType<typeof reviewOne>>;
async function retryUnavailable(session:SessionRow,userId:string,questionId:unknown) {
  const headers={"Cache-Control":"private, no-store"};
  const conflict=()=>Response.json({error:"შეფასების განახლება ვერ დადასტურდა."},{status:409,headers});
  if(session.status!=="submitted")return conflict();
  const read=()=>env.DB.prepare("SELECT answers_json,submitted_at FROM attempts WHERE id=? AND user_id=? AND test_id=?")
    .bind(session.id,userId,session.test_id).first<{answers_json:string;submitted_at:number}>();
  const saved=await read();
  if(!saved)return conflict();
  const result=JSON.parse(saved.answers_json);
  const unchanged=()=>Response.json({result,replayed:true},{headers});
  if(!enabled()||result.scoreStatus==="final"||!["pending","provisional"].includes(result.scoreStatus)||
     !result.verified||result.testId!==session.test_id||!Array.isArray(result.reviewed))return unchanged();
  const rows:Reviewed[]=result.reviewed;
  const index=rows.findIndex(item=>item.id===questionId&&item.gradingStatus==="pending"&&item.pendingReason==="service_503_v1");
  if(index<0)return unchanged();
  const row=rows[index],id=row.id;
  const presentation=JSON.parse(session.presentation_json) as Record<string, Presentation>;
  const witness=await env.DB.prepare('SELECT snapshot FROM assessment_retry_503 WHERE attempt_id=? AND model=?')
    .bind(session.id,model()).first<{snapshot:string}>();
  if(!witness)return unchanged();
  const question:QuestionWithKey|undefined=JSON.parse(witness.snapshot).find((q:QuestionWithKey)=>q.id===id);
  if(!question||question.question_type!=='short_answer'||row.pts!==Number(question.points)||!JSON.parse(session.question_ids_json).includes(id))return unchanged();
  const lease=crypto.randomUUID(),now=Date.now();
  const claim=await env.DB.prepare(`UPDATE assessment_retry_503 SET lease=?,lease_until=?
    WHERE attempt_id=? AND model=? AND lease_until<=? AND EXISTS
    (SELECT 1 FROM attempts WHERE id=? AND user_id=? AND answers_json=?)`)
    .bind(lease,now+60000,session.id,model(),now,session.id,userId,saved.answers_json).run();
  if(!claim.meta.changes)return conflict();
  try{
    const item=await reviewOne(id,presentation,{[id]:row.ua},userId,question);
    if(item.pendingReason==="service_503_v1")return unchanged();
    rows[index]=item;
    const {score,maxScore,correctCount,pendingCount,scoreStatus,percentage,graded}=totals(rows);
    Object.assign(result,{earned:score,totalPts:maxScore,correct:correctCount,gradedTotal:graded.length,
      pending:pendingCount,scoreStatus,pct:percentage});
    const changes=[env.DB.prepare(`UPDATE attempts SET score=?,max_score=?,percentage=?,answers_json=?
      WHERE id=? AND user_id=? AND answers_json=? AND EXISTS
      (SELECT 1 FROM assessment_retry_503 WHERE attempt_id=? AND lease=?)`)
      .bind(score,maxScore,percentage,JSON.stringify(result),session.id,userId,saved.answers_json,session.id,lease)];
    if(item.gradingStatus==="graded"){
      const at=saved.submitted_at,correct=item.ok?1:0;
      // main already counted this answer. Only adjust the recorded outcome.
      changes.push(env.DB.prepare(`UPDATE assessment_question_history SET correct_count=correct_count+?,
        last_correct=CASE WHEN last_answered_at=? THEN ? ELSE last_correct END,
        next_review_at=CASE WHEN last_answered_at=? THEN ? ELSE next_review_at END
        WHERE user_id=? AND question_id=? AND changes()=1`).bind(correct,at,correct,at,at+(correct?7:1)*86400000,userId,id));
    }
    const writes=await env.DB.batch(changes);
    if(!writes[0].meta.changes)return conflict();
    return Response.json({result},{headers});
  }finally{
    await env.DB.prepare("UPDATE assessment_retry_503 SET lease=NULL,lease_until=0 WHERE attempt_id=? AND lease=?").bind(session.id,lease).run();
  }
}

export async function POST(request: Request) {
  const current = await getSessionUser(request);
  if (!current) return Response.json({ error: "ავტორიზაცია აუცილებელია" }, { status: 401 });
  if (!['student','teacher','admin'].includes(current.user.role)) return Response.json({error:'ამ ფუნქციაზე წვდომა არ გაქვთ.'},{status:403});
  await ensureSchema();
  const rate = await consumeRateLimit(`assessment-submit:${current.user.id}`, 30, 60_000);
  if (!rate.allowed) return Response.json({ error: "ძალიან ბევრი მოთხოვნაა. სცადეთ ცოტა ხანში." }, { status: 429, headers: { "Retry-After": String(rate.retryAfter) } });
  const body = await request.json().catch(() => ({})) as { sessionId?: unknown; answers?: unknown; draftRevision?: unknown; action?:string; questionId?:string };
  const sessionId = typeof body.sessionId === "string" ? body.sessionId.slice(0, 100) : "";
  let answers = body.answers && typeof body.answers === "object" && !Array.isArray(body.answers) ? body.answers as Record<string, unknown> : {};
  if (!sessionId || JSON.stringify(answers).length > 100_000) return Response.json({ error: "არასწორი პასუხების პაკეტი" }, { status: 400 });
  const session = await env.DB.prepare("SELECT * FROM assessment_sessions WHERE id = ? AND user_id = ?").bind(sessionId, current.user.id).first<SessionRow>();
  if (!session) return Response.json({ error: "ტესტის სესია ვერ მოიძებნა" }, { status: 404 });
  if(body.action==="retry503")return retryUnavailable(session,current.user.id,body.questionId);
  if(session.started_at>Date.now())return Response.json({},{status:409});
  if (session.status !== "started") {
    const saved=await env.DB.prepare("SELECT answers_json FROM attempts WHERE id=? AND user_id=?").bind(session.id,current.user.id).first<{answers_json:string}>();
    if(saved)return Response.json({result:JSON.parse(saved.answers_json),replayed:true},{headers:{"Cache-Control":"no-store"}});
    return Response.json({ error: "ტესტი უკვე ჩაბარებულია" }, { status: 409 });
  }
  if (Number(session.expires_at) < Date.now()) return Response.json({ error: "ტესტის დრო ამოიწურა" }, { status: 410 });
  const draft=await env.DB.prepare('SELECT answers_json,deadline_at,revision FROM assessment_session_drafts WHERE session_id=?').bind(session.id).first<{answers_json:string;deadline_at:number;revision:number}>();
  // Older clients may finish a newly-created, never-edited draft. Once saved,
  // a revision is mandatory so a stale tab cannot replace another tab's work.
  const expectedRevision=body.draftRevision===undefined?0:body.draftRevision;
  if(draft&&(!Number.isSafeInteger(expectedRevision)||expectedRevision!==draft.revision))return Response.json({error:'ტესტი სხვა ჩანართში შეიცვალა. გახსენით შენახული ვერსია.',code:'DRAFT_CONFLICT'},{status:409});
  // A short transport allowance is not a new test timer. Resuming an expired
  // test submits only the answers already saved before its server deadline.
  const questionIds = JSON.parse(session.question_ids_json) as string[];
  if (!questionIds.length || questionIds.length > 100) return Response.json({ error: "სესიის კითხვები არასწორია" }, { status: 409 });
  if(draft&&Date.now()>Number(draft.deadline_at)+5000){
    const savedAnswers=JSON.parse(draft.answers_json) as Record<string,unknown>;
    // Do not silently grade an older draft if a delayed final save lost changes.
    // The learner must deliberately reopen the saved version before submitting it.
    if(questionIds.some(id=>JSON.stringify(answers[id]??null)!==JSON.stringify(savedAnswers[id]??null)))return Response.json({error:'ბოლო ცვლილებები დროულად არ შენახულა. შედეგი არ დაფიქსირებულა; გახსენით შენახული ვერსია.',code:'DRAFT_EXPIRED_UNSAVED'},{status:409,headers:{'Cache-Control':'no-store'}});
    answers=savedAnswers;
  }
  const placeholders = questionIds.map(() => "?").join(",");
  const rows = (await env.DB.prepare(`SELECT q.*, k.answer_key_json, k.explanation FROM assessment_questions q
    INNER JOIN assessment_answer_keys k ON k.question_id = q.id WHERE q.id IN (${placeholders})`).bind(...questionIds).all<QuestionWithKey>()).results ?? [];
  const byId = new Map(rows.map(row => [row.id, row]));
  if (byId.size !== questionIds.length) return Response.json({ error: "სერვერის პასუხების გასაღები არასრულია" }, { status: 500 });
  const presentation = JSON.parse(session.presentation_json) as Record<string, Presentation>;
  const reviewed=await Promise.all(questionIds.map(id=>reviewOne(id,presentation,answers,current.user.id,byId.get(id)!)));
  const {graded,score,maxScore,correctCount,pendingCount,scoreStatus,percentage}=totals(reviewed),now=Date.now();
  const test = await env.DB.prepare("SELECT title,subject,grade FROM assessment_tests WHERE id = ?").bind(session.test_id).first<{ title: string; subject: string; grade: number }>();
  const resultSubject = canonicalAssessmentSubject(test?.subject ?? "", test?.grade ?? null);
  const resultTitle = resultSubject === "მათემატიკა" && Number(test?.grade) >= 7
    ? String(test?.title ?? "ტესტი").replace(/^(?:ალგებრა|გეომეტრია|მათემატიკა)/u, "მათემატიკა")
    : test?.title ?? "ტესტი";
  const result = { testId: session.test_id, title: resultTitle, subject: resultSubject, grade: test?.grade ?? null, earned: score, totalPts: maxScore, correct: correctCount, total: questionIds.length, gradedTotal: graded.length, pending: pendingCount, scoreStatus, pct: percentage, reviewed, assessmentMode: "verified", verified: true, date: new Date(now).toLocaleDateString("ka-GE") };
  const statements = [
    env.DB.prepare(`UPDATE assessment_sessions SET status = 'submitted', submitted_at = ? WHERE id = ? AND user_id = ? AND status = 'started' AND expires_at >= ?
      AND NOT EXISTS (SELECT 1 FROM assessment_session_drafts d WHERE d.session_id=assessment_sessions.id AND d.revision<>?)`).bind(now, session.id,current.user.id,now,expectedRevision),
    env.DB.prepare("INSERT INTO attempts (id,user_id,test_id,score,max_score,percentage,answers_json,submitted_at) SELECT ?,?,?,?,?,?,?,? WHERE changes()=1")
      .bind(session.id, current.user.id, session.test_id, score, maxScore, percentage, JSON.stringify(result), now),
  ];
  for (const id of questionIds) {
    const question = byId.get(id)!, item = reviewed.find(row => row.id === id)!;
    const pending = item.gradingStatus === "pending";
    const nextReviewAt = now + (pending || item.ok ? 7 : 1) * 86_400_000;
    statements.push(env.DB.prepare(`INSERT INTO assessment_question_history
      (user_id,question_id,semantic_group_id,answered_count,correct_count,last_correct,last_answered_at,next_review_at)
      SELECT ?,?,?,1,?,?,?,? WHERE changes()=1 ON CONFLICT(user_id,question_id) DO UPDATE SET
      semantic_group_id=excluded.semantic_group_id, answered_count=answered_count+1, correct_count=correct_count+excluded.correct_count,
      last_correct=excluded.last_correct, last_answered_at=excluded.last_answered_at, next_review_at=excluded.next_review_at`)
      .bind(current.user.id, id, question.semantic_group_id, item.ok ? 1 : 0, pending || item.ok ? 1 : 0, now, nextReviewAt));
    statements.push(env.DB.prepare("INSERT INTO question_history (id,user_id,question_id,pool_key,answered_at) SELECT ?,?,?,?,? WHERE changes()=1 ON CONFLICT(user_id,question_id) DO UPDATE SET answered_at=excluded.answered_at,pool_key=excluded.pool_key")
      .bind(crypto.randomUUID(), current.user.id, id, `server:${resultSubject}:${test?.grade ?? ""}`, now));
  }
  const retryQuestions=reviewed.filter(r=>r.pendingReason==='service_503_v1').map(r=>byId.get(r.id));
  if(retryQuestions.length)statements.push(env.DB.prepare('INSERT INTO assessment_retry_503(attempt_id,model,snapshot) SELECT ?,?,? WHERE changes()=1')
    .bind(session.id,model(),JSON.stringify(retryQuestions)));
  const writes=await env.DB.batch(statements);
  if(Number(writes[0]?.meta?.changes)!==1){
    const saved=await env.DB.prepare("SELECT answers_json FROM attempts WHERE id=? AND user_id=?").bind(session.id,current.user.id).first<{answers_json:string}>();
    if(saved)return Response.json({result:JSON.parse(saved.answers_json),replayed:true},{headers:{"Cache-Control":"no-store"}});
    return Response.json({error:"ტესტის დრო ამოიწურა ან სესია შეიცვალა."},{status:409});
  }
  // The persisted assessment is authoritative; optional mail must never delay it.
  let resultEmailQueued = false;
  try {
    after(async () => {
      try { await sendAssessmentResultEmail(current.user, result); }
      catch { console.warn("assessment_result_email_failed"); }
    });
    resultEmailQueued = true;
  } catch { console.warn("assessment_result_email_not_scheduled"); }
  return Response.json({ result, resultEmailSent: false, resultEmailQueued }, { status: 201, headers: { "Cache-Control": "no-store" } });
}
