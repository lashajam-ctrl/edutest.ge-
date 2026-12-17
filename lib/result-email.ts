import { env } from "cloudflare:workers";
import type { users } from "@/db/schema";

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);
}

export async function sendAssessmentResultEmail(user: typeof users.$inferSelect, result: { title: string; subject: string; grade: number | null; correct: number; total: number; pct: number; earned: number; totalPts: number; gradedTotal: number; pending: number }) {
  const runtime = env as unknown as Record<string, string>;
  if (!runtime.RESEND_API_KEY || !user.emailVerified) return false;
  const recipients = new Set<string>([user.email]);
  if (user.guardianVerifiedAt && user.guardianEmail) recipients.add(user.guardianEmail);
  const gradeText = result.grade ? `${result.grade} კლასი` : "";
  const isPending = result.pending > 0;
  const lines = [
    ...(result.totalPts > 0 ? [`${isPending ? "შუალედური ქულა" : "ქულა"}: ${result.earned}/${result.totalPts} (${result.pct}%).`] : []),
    ...(result.gradedTotal > 0 ? [`${isPending ? "შეფასებულ კითხვებში სრულად სწორი პასუხები" : "სრულად სწორი პასუხები"}: ${result.correct}/${isPending ? result.gradedTotal : result.total}.`] : []),
    ...(isPending ? [`შეფასების მოლოდინშია ${result.pending}/${result.total} კითხვა.`] : []),
  ];
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    signal: AbortSignal.timeout(10000),
    headers: { Authorization: `Bearer ${runtime.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: "EduTest.ge <results@edutest.ge>",
      to: [...recipients],
      subject: isPending ? "EduTest.ge — შეფასება ჯერ არ დასრულებულა" : `EduTest.ge — ტესტის შედეგი: ${result.pct}%`,
      text: `${user.name}, დასრულდა ტესტი „${result.title}“ (${result.subject}${gradeText ? `, ${gradeText}` : ""}).\n${lines.join("\n")}\n\nდეტალური ახსნა ხელმისაწვდომია EduTest.ge-ზე, თქვენს ანგარიშში.`,
      html: `<p>გამარჯობა, ${escapeHtml(user.name)}.</p><p>დასრულდა ტესტი <strong>„${escapeHtml(result.title)}“</strong> (${escapeHtml(result.subject)}${gradeText ? `, ${escapeHtml(gradeText)}` : ""}).</p>${lines.map(line => `<p>${escapeHtml(line)}</p>`).join("")}<p>დეტალური ახსნა ხელმისაწვდომია EduTest.ge-ზე, თქვენს ანგარიშში.</p>`,
    }),
  });
  return response.ok;
}
