import { createContext, useContext, useEffect, useState, ReactNode } from 'react';
import { apiRequest, getAuthToken, setAuthToken } from '@/lib/api';
import { Profile } from '@/types';

export interface AuthUser {
  id: string;
  email: string;
  created_at?: string;
}

interface AuthResponse {
  token: string;
  user: AuthUser;
  profile: Profile | null;
}

interface AuthContextValue {
  user: AuthUser | null;
  profile: Profile | null;
  loading: boolean;
  needsOnboarding: boolean;
  signUp: (email: string, password: string, name: string) => Promise<{ error: string | null }>;
  signIn: (email: string, password: string) => Promise<{ error: string | null }>;
  signInWithGoogle: (credential: string) => Promise<{ error: string | null }>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  updateLocalProfile: (p: Profile) => void;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);

  async function refreshProfile() {
    const { data } = await apiRequest<{ data: Profile | null }>('/api/profile');
    if (data?.data) {
      setProfile(data.data);
    }
  }

  function updateLocalProfile(p: Profile) {
    setProfile(p);
  }

  useEffect(() => {
    let mounted = true;

    async function restoreSession() {
      const token = getAuthToken();
      if (!token) {
        if (mounted) setLoading(false);
        return;
      }

      const { data, error } = await apiRequest<{ user: AuthUser; profile: Profile | null }>('/api/auth/me');
      if (!mounted) return;

      if (error || !data?.user) {
        setAuthToken(null);
        setUser(null);
        setProfile(null);
      } else {
        setUser(data.user);
        setProfile(data.profile ?? null);
      }
      setLoading(false);
    }

    restoreSession();

    const handleUnauthorized = () => {
      if (!mounted) return;
      setUser(null);
      setProfile(null);
    };
    window.addEventListener('befit:unauthorized', handleUnauthorized);

    return () => {
      mounted = false;
      window.removeEventListener('befit:unauthorized', handleUnauthorized);
    };
  }, []);

  async function signUp(email: string, password: string, name: string) {
    const { data, error } = await apiRequest<AuthResponse>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email, password, name }),
    });

    if (error || !data) {
      return { error: error || 'Registration failed.' };
    }

    setAuthToken(data.token);
    setUser(data.user);
    setProfile(data.profile ?? null);
    return { error: null };
  }

  async function signIn(email: string, password: string) {
    const { data, error } = await apiRequest<AuthResponse>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });

    if (error || !data) {
      return { error: error || 'Sign in failed.' };
    }

    setAuthToken(data.token);
    setUser(data.user);
    setProfile(data.profile ?? null);
    return { error: null };
  }

  async function signInWithGoogle(credential: string) {
    const { data, error } = await apiRequest<AuthResponse>('/api/auth/google', {
      method: 'POST',
      body: JSON.stringify({ credential }),
    });

    if (error || !data) {
      return { error: error || 'Google sign-in failed.' };
    }

    setAuthToken(data.token);
    setUser(data.user);
    setProfile(data.profile ?? null);
    return { error: null };
  }

  async function signOut() {
    setAuthToken(null);
    setUser(null);
    setProfile(null);
  }

  const needsOnboarding =
    !loading &&
    !!user &&
    (!profile || (!profile.onboarding_completed && (!profile.weight_kg || !profile.height_cm || !profile.age)));

  return (
    <AuthContext.Provider
      value={{
        user,
        profile,
        loading,
        needsOnboarding,
        signUp,
        signIn,
        signInWithGoogle,
        signOut,
        refreshProfile,
        updateLocalProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
