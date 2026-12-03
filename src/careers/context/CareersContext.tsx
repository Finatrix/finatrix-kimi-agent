/**
 * Careers data context — loads the signed-in user's career profile and
 * resume library once per session, exposes refresh() for after mutations,
 * and centralizes module settings (AI model, OCR, analytics).
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useAuth } from '../../context/AuthContext';
import { DEFAULT_SETTINGS } from '../constants';
import { getOrCreateProfile, resolveSettings, updateProfileMeta } from '../services/careerProfile';
import { listResumes } from '../services/resumes';
import { setAnalyticsEnabled } from '../services/analytics';
import type { CareerProfileRow, CareersSettings, ResumeWithVersions } from '../types';
import { CareersError, toCareersError } from '../utils/errors';

interface CareersContextValue {
  loading: boolean;
  /** Load-time failure (e.g. schema not installed) — pages render a setup card. */
  error: CareersError | null;
  profile: CareerProfileRow | null;
  resumes: ResumeWithVersions[];
  settings: CareersSettings;
  refresh: () => Promise<void>;
  setProfile: (profile: CareerProfileRow) => void;
  updateSettings: (patch: Partial<CareersSettings>) => Promise<void>;
}

const Ctx = createContext<CareersContextValue | undefined>(undefined);

export function CareersProvider({ children }: { children: ReactNode }) {
  const { user, loading: authLoading } = useAuth();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<CareersError | null>(null);
  const [profile, setProfile] = useState<CareerProfileRow | null>(null);
  const [resumes, setResumes] = useState<ResumeWithVersions[]>([]);
  // The account whose data is on screen. Only the first load for an account blocks the page:
  // pages swap themselves for a loading state while `loading` is true, so a refresh after a
  // save would otherwise tear down open panels and in-progress results.
  const loadedFor = useRef<string | null>(null);
  // Which account `profile` and `resumes` belong to. State, not just the ref, so the render
  // right after a sign-in switch can already tell the held data is someone else's.
  const [dataFor, setDataFor] = useState<string | null>(null);
  // The account the latest load was started for: a slower load for the previous account must
  // not overwrite the new one's data when it finally lands.
  const activeUser = useRef<string | null>(null);

  const load = useCallback(async () => {
    activeUser.current = user?.id ?? null;
    if (!user) {
      loadedFor.current = null;
      setDataFor(null);
      setProfile(null);
      setResumes([]);
      setError(null);
      setLoading(false);
      return;
    }
    if (loadedFor.current !== user.id) {
      // A different account: drop the previous one's data before anything renders it.
      setProfile(null);
      setResumes([]);
      setDataFor(null);
      setError(null);
      setLoading(true);
    }
    try {
      const [p, r] = await Promise.all([getOrCreateProfile(user.id), listResumes(user.id)]);
      if (activeUser.current !== user.id) return;
      setProfile(p);
      setResumes(r);
      setError(null);
      loadedFor.current = user.id;
      setDataFor(user.id);
    } catch (e) {
      if (activeUser.current !== user.id) return;
      setError(toCareersError(e));
    } finally {
      if (activeUser.current === user.id) setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (!authLoading) void load();
  }, [authLoading, load]);

  // For the one render between "the account changed" and "its load started", the state still
  // holds the previous account's data. Mask it instead of letting a page paint it.
  const stale = !!user && dataFor !== user.id;
  const settings = useMemo(() => resolveSettings(stale ? null : profile), [profile, stale]);

  useEffect(() => {
    setAnalyticsEnabled(settings.analyticsEnabled);
  }, [settings.analyticsEnabled]);

  const updateSettings = useCallback(
    async (patch: Partial<CareersSettings>) => {
      if (!user || !profile || stale) return;
      const next = { ...DEFAULT_SETTINGS, ...profile.settings, ...patch };
      const updated = await updateProfileMeta(user.id, { settings: next });
      setProfile(updated);
    },
    [user, profile, stale]
  );

  const value = useMemo(
    () => ({
      loading: loading || (stale && !error),
      error,
      profile: stale ? null : profile,
      resumes: stale ? [] : resumes,
      settings,
      refresh: load,
      setProfile,
      updateSettings,
    }),
    [loading, stale, error, profile, resumes, settings, load, updateSettings]
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useCareers(): CareersContextValue {
  const c = useContext(Ctx);
  if (!c) throw new Error('useCareers must be used within CareersProvider');
  return c;
}
