// Thin wrapper over the `herdr` CLI (the terminal multiplexer the owner's Claude agents run in).
// We shell out rather than speak the socket protocol directly: the CLI is the stable surface,
// and it already resolves the socket (HERDR_SOCKET_PATH or ~/.config/herdr/herdr.sock).
// Every call passes argv as an array — no shell — so agent/owner text is never interpreted.
import { execFile } from 'node:child_process';

export type AgentStatus = 'idle' | 'working' | 'blocked' | 'done' | 'unknown';

export interface HerdrAgent {
  paneId: string;
  workspaceId: string;
  tabId: string;
  agent: string;
  status: AgentStatus;
  /** Claude session id, when herdr knows it — changes on /clear or a fresh `claude`. */
  session: string | null;
  name: string | null;
  title: string;
  cwd: string | null;
  focused: boolean;
}

export interface HerdrWorkspace {
  workspaceId: string;
  label: string;
  number: number;
}

export interface HerdrTab {
  tabId: string;
  workspaceId: string;
  label: string;
}

/** Everything needed to name an agent the way the owner sees it in herdr. */
export interface HerdrDirectory {
  workspaces: HerdrWorkspace[];
  tabs: HerdrTab[];
  agents: HerdrAgent[];
}

export class HerdrError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = 'HerdrError';
  }
}

export interface Herdr {
  listAgents(): Promise<HerdrAgent[]>;
  getAgent(paneId: string): Promise<HerdrAgent | null>;
  listWorkspaces(): Promise<HerdrWorkspace[]>;
  listTabs(): Promise<HerdrTab[]>;
  readAgent(paneId: string, lines: number): Promise<string>;
  promptAgent(paneId: string, text: string): Promise<void>;
}

function herdrBin(): string {
  return process.env.HERDR_BIN_PATH ?? 'herdr';
}

function run(args: string[], timeoutMs = 15_000): Promise<{ stdout: string; code: number }> {
  return new Promise((resolve, reject) => {
    execFile(herdrBin(), args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (err && (err as NodeJS.ErrnoException).code === 'ENOENT') {
        reject(new HerdrError('herdr CLI not found on PATH', 'herdr_missing'));
        return;
      }
      if (err && err.killed) {
        reject(new HerdrError(`herdr ${args[0]} ${args[1]} timed out`, 'timeout'));
        return;
      }
      const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
      resolve({ stdout: String(stdout), code });
    });
  });
}

interface Envelope {
  result?: Record<string, unknown>;
  error?: { code?: string; message?: string };
}

async function runJson(args: string[], timeoutMs?: number): Promise<Record<string, unknown>> {
  const { stdout } = await run(args, timeoutMs);
  let parsed: Envelope;
  try {
    parsed = JSON.parse(stdout) as Envelope;
  } catch {
    throw new HerdrError(`herdr ${args.join(' ')}: unparseable output: ${stdout.slice(0, 200)}`, 'bad_output');
  }
  if (parsed.error) {
    throw new HerdrError(parsed.error.message ?? 'herdr error', parsed.error.code ?? 'error');
  }
  return parsed.result ?? {};
}

interface RawAgent {
  agent?: string;
  agent_status?: string;
  agent_session?: { value?: string } | null;
  name?: string;
  terminal_title_stripped?: string;
  cwd?: string;
  foreground_cwd?: string;
  pane_id?: string;
  tab_id?: string;
  workspace_id?: string;
  focused?: boolean;
}

const STATUSES: AgentStatus[] = ['idle', 'working', 'blocked', 'done', 'unknown'];

export function toAgent(a: RawAgent): HerdrAgent {
  const status = STATUSES.includes(a.agent_status as AgentStatus)
    ? (a.agent_status as AgentStatus)
    : 'unknown';
  return {
    paneId: a.pane_id ?? '',
    workspaceId: a.workspace_id ?? '',
    tabId: a.tab_id ?? '',
    agent: a.agent ?? 'unknown',
    status,
    session: a.agent_session?.value ?? null,
    name: a.name ?? null,
    title: a.terminal_title_stripped ?? '',
    cwd: a.foreground_cwd ?? a.cwd ?? null,
    focused: a.focused === true,
  };
}

export const herdr: Herdr = {
  async listAgents() {
    const r = await runJson(['agent', 'list']);
    return ((r.agents as RawAgent[] | undefined) ?? []).map(toAgent);
  },

  async getAgent(paneId) {
    try {
      const r = await runJson(['agent', 'get', paneId]);
      return r.agent ? toAgent(r.agent as RawAgent) : null;
    } catch (err) {
      if (err instanceof HerdrError && err.code === 'agent_not_found') return null;
      throw err;
    }
  },

  async listWorkspaces() {
    const r = await runJson(['workspace', 'list']);
    const ws = (r.workspaces as { workspace_id?: string; label?: string; number?: number }[]) ?? [];
    return ws.map((w) => ({ workspaceId: w.workspace_id ?? '', label: w.label ?? '', number: w.number ?? 0 }));
  },

  async listTabs() {
    const r = await runJson(['tab', 'list']);
    const tabs = (r.tabs as { tab_id?: string; workspace_id?: string; label?: string }[]) ?? [];
    return tabs.map((t) => ({ tabId: t.tab_id ?? '', workspaceId: t.workspace_id ?? '', label: t.label ?? '' }));
  },

  async readAgent(paneId, lines) {
    const { stdout, code } = await run([
      'agent',
      'read',
      paneId,
      '--source',
      'recent',
      '--lines',
      String(lines),
      '--format',
      'text',
    ]);
    if (code !== 0) {
      // Errors come back as a JSON envelope on stdout.
      try {
        const e = (JSON.parse(stdout) as Envelope).error;
        throw new HerdrError(e?.message ?? 'read failed', e?.code ?? 'error');
      } catch (err) {
        if (err instanceof HerdrError) throw err;
        throw new HerdrError(`read failed: ${stdout.slice(0, 200)}`, 'error');
      }
    }
    return stdout;
  },

  async promptAgent(paneId, text) {
    await runJson(['agent', 'prompt', paneId, text], 20_000);
  },
};

/** Fetch workspaces, tabs and agents in one go (for labelling / matching agents). */
export async function loadDirectory(hd: Herdr): Promise<HerdrDirectory> {
  const [workspaces, tabs, agents] = await Promise.all([hd.listWorkspaces(), hd.listTabs(), hd.listAgents()]);
  return { workspaces, tabs, agents };
}
