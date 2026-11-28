import { env } from 'cloudflare:workers';
import { getChatGPTUser } from '../../../chatgpt-auth';
import { assertAttemptUser, AttemptIdentityError } from '../../../../lib/attempt-identity';
import { AttemptError } from '../../../../lib/attempt-service';
import { appendAttemptBatch, validateAttemptBatchSubmission } from '../../../../lib/attempt-batch-service';
import type { Question } from '../../../../lib/model';
import questions from '../../../../data/questions.json';

export const dynamic = 'force-dynamic';
const questionsById = new Map<string, Question>(questions.map(question => [question.id, question]));
const headers = { 'Cache-Control': 'private, no-store' };

export async function POST(request: Request) {
  try {
    const user = await getChatGPTUser();
    if (!user) return Response.json({ error: 'ログインが必要です。' }, { status: 401, headers });
    assertAttemptUser(request, user.userId);
    const origin = request.headers.get('origin');
    if (!origin || origin !== new URL(request.url).origin || request.headers.get('sec-fetch-site') === 'cross-site') {
      throw new AttemptError(403, 'このアプリの画面から記録してください。');
    }
    if (!request.headers.get('content-type')?.includes('application/json')) throw new AttemptError(415, 'JSON形式の記録が必要です。');
    const text = await request.text();
    if (text.length > 8192) throw new AttemptError(413, '記録のサイズが大きすぎます。');
    let payload: unknown;
    try { payload = JSON.parse(text); } catch { throw new AttemptError(400, '記録を読み取れませんでした。'); }
    const attempts = validateAttemptBatchSubmission(payload, questionsById);
    if (!env.DB) throw new AttemptError(503, '保存先に接続できません。時間をおいて再送してください。');
    return Response.json({ attempts: await appendAttemptBatch(env.DB, user.userId, attempts) }, { status: 201, headers });
  } catch (error) {
    if (error instanceof AttemptIdentityError) return Response.json({ error: error.message, code: error.code }, { status: error.status, headers });
    if (error instanceof AttemptError) return Response.json({ error: error.message }, { status: error.status, headers });
    console.error('Linked attempt storage unavailable', error instanceof Error ? error.message : 'unknown');
    return Response.json({ error: 'クラウドに接続できません。連問の記録を保持したまま、あとでまとめて再送してください。' }, { status: 503, headers });
  }
}
