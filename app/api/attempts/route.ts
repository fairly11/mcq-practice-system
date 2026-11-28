import { env } from 'cloudflare:workers';
import { getChatGPTUser } from '../../chatgpt-auth';
import { assertAttemptUser, AttemptIdentityError } from '../../../lib/attempt-identity';
import { appendAttempt, appendRatingChange, AttemptError, readAttempts, validateAttemptSubmission, validateRatingChange } from '../../../lib/attempt-service';
import type { Question } from '../../../lib/model';
import questions from '../../../data/questions.json';

export const dynamic = 'force-dynamic';
const questionsById = new Map<string, Question>(questions.map(q => [q.id, q]));
const headers = { 'Cache-Control': 'private, no-store' };

function errorResponse(error: unknown) {
  if (error instanceof AttemptIdentityError) return Response.json({ error: error.message, code: error.code }, { status: error.status, headers });
  if (error instanceof AttemptError) return Response.json({ error: error.message }, { status: error.status, headers });
  console.error('Attempt storage unavailable', error instanceof Error ? error.message : 'unknown');
  return Response.json({ error: 'クラウドに接続できません。演習記録を保持したまま、あとで再送してください。' }, { status: 503, headers });
}

export async function GET(request: Request) {
  try {
    const user = await getChatGPTUser();
    if (!user) return Response.json({ error: 'ログインが必要です。' }, { status: 401, headers });
    assertAttemptUser(request, user.userId);
    if (!env.DB) throw new AttemptError(503, '保存先に接続できません。時間をおいて再読み込みしてください。');
    return Response.json({ attempts: await readAttempts(env.DB, user.userId) }, { headers });
  } catch (error) { return errorResponse(error); }
}

export async function POST(request: Request) {
  try {
    const user = await getChatGPTUser();
    if (!user) return Response.json({ error: 'ログインが必要です。' }, { status: 401, headers });
    assertAttemptUser(request, user.userId);
    const payload = await readMutationPayload(request);
    const attempt = validateAttemptSubmission(payload, questionsById);
    if (!env.DB) throw new AttemptError(503, '保存先に接続できません。時間をおいて再送してください。');
    return Response.json({ attempt: await appendAttempt(env.DB, user.userId, attempt) }, { status: 201, headers });
  } catch (error) { return errorResponse(error); }
}

export async function PATCH(request: Request) {
  try {
    const user = await getChatGPTUser();
    if (!user) return Response.json({ error: 'ログインが必要です。' }, { status: 401, headers });
    assertAttemptUser(request, user.userId);
    const change = validateRatingChange(await readMutationPayload(request));
    if (!env.DB) throw new AttemptError(503, '保存先に接続できません。時間をおいて再送してください。');
    return Response.json({ attempt: await appendRatingChange(env.DB, user.userId, change) }, { headers });
  } catch (error) { return errorResponse(error); }
}

async function readMutationPayload(request: Request): Promise<unknown> {
  const origin = request.headers.get('origin');
  if (!origin || origin !== new URL(request.url).origin || request.headers.get('sec-fetch-site') === 'cross-site') {
    throw new AttemptError(403, 'このアプリの画面から記録してください。');
  }
  if (!request.headers.get('content-type')?.includes('application/json')) throw new AttemptError(415, 'JSON形式の記録が必要です。');
  const text = await request.text();
  if (text.length > 4096) throw new AttemptError(413, '記録のサイズが大きすぎます。');
  try { return JSON.parse(text); } catch { throw new AttemptError(400, '記録を読み取れませんでした。'); }
}
