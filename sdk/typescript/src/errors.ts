/** Any failure of a ScrutifAI API call. `status` is undefined when no response came back. */
export class ScrutifAIError extends Error {
  readonly status: number | undefined;
  readonly body: unknown;

  constructor(message: string, status?: number, body?: unknown) {
    super(message);
    this.name = new.target.name;
    this.status = status;
    this.body = body;
  }
}

/** 401: the API key is missing, wrong or revoked. */
export class AuthenticationError extends ScrutifAIError {}
/** 404: no such computer or team (or not yours). */
export class NotFoundError extends ScrutifAIError {}
/** 409: the computer or team is not in a state for this call (still starting, stopped, ...). */
export class ConflictError extends ScrutifAIError {}
/** 429: too many calls a minute, or too many live computers. */
export class RateLimitError extends ScrutifAIError {}
/** 502: the computer did not answer or refused the call. */
export class ComputerError extends ScrutifAIError {}

const BY_STATUS: Record<number, typeof ScrutifAIError> = {
  401: AuthenticationError,
  404: NotFoundError,
  409: ConflictError,
  429: RateLimitError,
  502: ComputerError,
};

export function errorFor(status: number, body: unknown): ScrutifAIError {
  let detail: unknown = body && typeof body === "object" ? (body as { detail?: unknown }).detail : undefined;
  if (Array.isArray(detail)) {
    detail = detail.map((d) => (d && typeof d === "object" && "msg" in d ? String((d as { msg: unknown }).msg) : String(d))).join("; ");
  } else if (detail && typeof detail === "object") {
    detail = (detail as { message?: unknown }).message ?? JSON.stringify(detail);
  }
  const message = detail ? String(detail) : `HTTP ${status}`;
  const Kind = BY_STATUS[status] ?? ScrutifAIError;
  return new Kind(message, status, body);
}
