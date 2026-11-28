import { AttemptError } from './attempt-service.ts';
import { ATTEMPT_USER_HEADER } from './attempt-user-header.ts';

export { ATTEMPT_USER_HEADER } from './attempt-user-header.ts';

export class AttemptIdentityError extends AttemptError {
  readonly code = 'account_changed';

  constructor() {
    super(409, 'ログイン中のアカウントが切り替わった可能性があります。画面を再読み込みしてから操作してください。');
  }
}

export function assertAttemptUser(request: Request, authenticatedUserId: string): void {
  if (request.headers.get(ATTEMPT_USER_HEADER) !== authenticatedUserId) {
    throw new AttemptIdentityError();
  }
}
