import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ConfirmRequest, GitAction, GitStatus, LocalRepo, RunOnCommit } from '../../../shared/git';
import { ApiError, messageOf, type Api } from '../api';
import { ConfirmDialog } from './Dialogs';

export interface Problem {
  message: string;
  detail?: { command: string; output: string };
}

export interface Session {
  id: string;
  repo: LocalRepo;
  api: Api['git'];
  status: GitStatus | undefined;
  statusError: string | undefined;
  /** Goes up whenever the repository changed, so a panel knows to load again. */
  tick: number;
  busy: boolean;
  problem: Problem | undefined;
  clearProblem: () => void;
  refresh: () => Promise<void>;
  /** Makes one change. When the server asks for a yes first, a dialog asks the person and the change is tried again with their answer. */
  act: (action: GitAction) => Promise<{ ok: boolean; result?: unknown }>;
  /** Asks the person to confirm something, in the same dialog. Null when they decline. */
  ask: (request: ConfirmRequest) => Promise<{ typed?: string } | null>;
  runs: Record<string, RunOnCommit[]>;
  reloadRepos: () => void;
}

const Context = createContext<Session | undefined>(undefined);

export function useSession(): Session {
  const value = useContext(Context);
  if (!value) throw new Error('useSession needs a SessionProvider');
  return value;
}

const POLL_MS = 2_000;
const RUNS_MS = 30_000;

/** Holds one open repository for every panel: its status, the runs of its commits, and the one way to change it. */
export function SessionProvider({ repo, api, poll = true, reloadRepos, children }: { repo: LocalRepo; api: Api; poll?: boolean; reloadRepos: () => void; children: ReactNode }) {
  const id = repo.id;
  const git = api.git;
  const [status, setStatus] = useState<GitStatus>();
  const [statusError, setStatusError] = useState<string>();
  const [tick, setTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const [runs, setRuns] = useState<Record<string, RunOnCommit[]>>({});
  const [pending, setPending] = useState<{ request: ConfirmRequest; resolve: (answer: { typed?: string } | null) => void }>();

  const refresh = useCallback(async () => {
    try {
      setStatus(await git.status(id));
      setStatusError(undefined);
    } catch (error) {
      setStatusError(messageOf(error));
    }
    setTick((t) => t + 1);
  }, [git, id]);

  const loadRuns = useCallback(async () => {
    try {
      setRuns(await git.runs(id));
    } catch {
      /* Runs are a bonus: the repository works without them. */
    }
  }, [git, id]);

  useEffect(() => {
    setStatus(undefined);
    setProblem(undefined);
    void refresh();
    void loadRuns();
  }, [refresh, loadRuns]);

  useEffect(() => {
    if (!poll) return;
    let last = -1;
    const check = async () => {
      if (document.hidden) return;
      try {
        const { version } = await git.version(id);
        if (last !== -1 && version !== last) await refresh();
        last = version;
      } catch {
        /* The next check tries again. */
      }
    };
    const timer = setInterval(check, POLL_MS);
    const runsTimer = setInterval(() => !document.hidden && void loadRuns(), RUNS_MS);
    const onVisible = () => !document.hidden && void check();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      clearInterval(runsTimer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [poll, git, id, refresh, loadRuns]);

  const ask = useCallback((request: ConfirmRequest) => new Promise<{ typed?: string } | null>((resolve) => setPending({ request, resolve })), []);

  const act = useCallback(
    async (first: GitAction) => {
      setBusy(true);
      setProblem(undefined);
      let action = first;
      try {
        for (;;) {
          try {
            const done = await git.act(id, action);
            await refresh();
            if (action.type === 'push') setTimeout(() => void loadRuns(), 3_000);
            return { ok: true, result: done.result };
          } catch (error) {
            if (error instanceof ApiError && error.confirm) {
              const answer = await ask(error.confirm);
              if (!answer) return { ok: false };
              action = { ...action, confirmed: true, ...(answer.typed === undefined ? {} : { typed: answer.typed }) };
              continue;
            }
            throw error;
          }
        }
      } catch (error) {
        setProblem({ message: messageOf(error), detail: error instanceof ApiError ? error.detail : undefined });
        await refresh();
        return { ok: false };
      } finally {
        setBusy(false);
      }
    },
    [git, id, refresh, ask, loadRuns],
  );

  const value = useMemo<Session>(
    () => ({ id, repo, api: git, status, statusError, tick, busy, problem, clearProblem: () => setProblem(undefined), refresh, act, ask, runs, reloadRepos }),
    [id, repo, git, status, statusError, tick, busy, problem, refresh, act, ask, runs, reloadRepos],
  );
  return (
    <Context.Provider value={value}>
      {children}
      {pending && (
        <ConfirmDialog
          request={pending.request}
          onAnswer={(answer) => {
            pending.resolve(answer);
            setPending(undefined);
          }}
        />
      )}
    </Context.Provider>
  );
}

/** Loads something about the open repository, and loads it again whenever the repository changes. The last answer stays on screen meanwhile. */
export function useGitData<T>(fetcher: (git: Api['git'], id: string) => Promise<T>, deps: readonly unknown[] = []) {
  const { api, id, tick } = useSession();
  const [state, setState] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: true });
  const sequence = useRef(0);
  const [manual, setManual] = useState(0);
  useEffect(() => {
    const mine = ++sequence.current;
    setState((s) => ({ ...s, loading: true }));
    fetcher(api, id).then(
      (data) => mine === sequence.current && setState({ data, loading: false }),
      (error) => mine === sequence.current && setState((s) => ({ data: s.data, error: messageOf(error), loading: false })),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, id, tick, manual, ...deps]);
  return { ...state, reload: () => setManual((n) => n + 1) };
}
