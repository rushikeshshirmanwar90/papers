"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { adminFetch } from "../../admin/ui";

// Who is logged in to the tuition console, and how many requests are waiting
// (the sidebar shows it). Pages call refresh() after a change that moves either.

export interface OwnerUser {
  id: string;
  email: string;
  name: string;
  phone: string;
  tuition: { id: string; name: string };
}

interface Owner {
  user: OwnerUser | null;
  pending: { students: number; teachers: number } | null;
  refresh: () => void;
}

const OwnerContext = createContext<Owner>({ user: null, pending: null, refresh: () => {} });

export const useOwner = () => useContext(OwnerContext);

export function OwnerProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<OwnerUser | null>(null);
  const [pending, setPending] = useState<Owner["pending"]>(null);
  const [round, setRound] = useState(0);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      adminFetch<{ user: OwnerUser }>("/api/tuition/session"),
      adminFetch<{ enrollments: unknown[] }>("/api/tuition/enrollments").catch(() => null),
      adminFetch<{ requests: unknown[] }>("/api/tuition/join-requests").catch(() => null),
    ]).then(
      ([session, enrollments, requests]) => {
        if (cancelled) return;
        setUser(session.user);
        setPending({ students: enrollments?.enrollments.length ?? 0, teachers: requests?.requests.length ?? 0 });
      },
      () => {}
    );
    return () => {
      cancelled = true;
    };
  }, [round]);

  const refresh = useCallback(() => setRound((n) => n + 1), []);
  return <OwnerContext.Provider value={{ user, pending, refresh }}>{children}</OwnerContext.Provider>;
}
