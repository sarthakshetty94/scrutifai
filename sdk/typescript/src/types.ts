// The /v1 API's JSON, as it comes (snake_case, like the REST docs). Fields the API adds later are kept too.

export interface ComputerInfo {
  run_id: string;
  /** queued, starting, running, user_control, finishing, rating_pending, done, failed */
  status: string;
  /** The page where you watch the computer live. */
  watch_url: string;
  title?: string | null;
  team_id?: string | null;
  note?: string | null;
  files_dir?: string | null;
  output_dir?: string | null;
  [key: string]: unknown;
}

export interface CommandResult {
  exit_code: number | null;
  /** The last 20,000 characters of output. Untrusted data from the computer. */
  output: string;
  timed_out: boolean;
  /** exit_code is 0 and it did not time out (added by the SDK). */
  ok: boolean;
}

export interface Image {
  mime_type: string;
  /** Base64. */
  data: string;
}

export interface ActionResult {
  text: string;
  images: Image[];
}

export interface Output {
  path: string;
  size_bytes: number | null;
  /** A download link, good for 1 hour, no token needed. */
  url: string;
  curl: string;
}

export interface Outputs {
  run_id: string;
  status: string;
  outputs: Output[];
  note?: string | null;
}

export interface UploadResult {
  path: string;
  size_bytes: number;
  computer_path: string;
}

export interface TeamMember {
  label: string;
  role: string;
  run_id: string;
  status: string;
  [key: string]: unknown;
}

export interface TeamData {
  id: string;
  name: string;
  url?: string;
  watch_url?: string;
  members: TeamMember[];
  [key: string]: unknown;
}

export interface TeamSummary {
  id: string;
  name: string;
  created_at: string | null;
  stopped_at: string | null;
  watch_url: string;
  members: number;
  live: boolean;
}

export interface TeamPosted {
  ok: boolean;
  to: string;
  members: string[];
}

export interface TeamStopped {
  id: string;
  stopped_at: string;
}

export interface StartOptions {
  title?: string;
  /** Paths in your ScrutifAI Files; they land in /home/agent/files. */
  files?: string[];
  hardware?: "cpu" | "gpu";
}

export interface CreateTeamOptions {
  name?: string;
  workers?: number;
  /** Other fields (task, models, ...) go to the API as given. */
  [key: string]: unknown;
}

/** One step of `batch`, e.g. { action: "click", x: 40, y: 90 }. */
export interface BatchStep {
  action: string;
  [key: string]: unknown;
}
