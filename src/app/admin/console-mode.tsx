"use client";

import Link from "next/link";
import { createContext, useContext, type ReactNode } from "react";

// The tuition screens (students, teachers, batches, requests, announcements)
// run in two places: the admin console, managing any tuition as its owner,
// and the tuition console, where the owner is logged in themselves. The few
// things that differ (admin-only pages and endpoints) are chosen here.

export type ConsoleMode = "admin" | "tuition";

const ModeContext = createContext<ConsoleMode>("admin");

export const ConsoleModeProvider = ModeContext.Provider;

export function useConsole() {
  const mode = useContext(ModeContext);
  const admin = mode === "admin";
  return {
    mode,
    /** A person's detail page, or null where there is none (the tuition console). */
    personHref: (id: string) => (admin ? `/admin/people/${id}` : null),
    /** Where to set a new password for one of the tuition's people. */
    passwordEndpoint: (role: "student" | "teacher", id: string) => (admin ? `/api/admin/users/${id}/password` : `/api/tuition/${role}s/${id}/password`),
    /** The CSV download of the tuition's students or teachers, with filters. */
    exportHref: (role: "student" | "teacher", tuitionId: string, filters: Record<string, string> = {}) => {
      const qs = new URLSearchParams({ role, ...(admin ? { tuitionId } : {}), ...filters });
      return `${admin ? "/api/admin/users/export" : "/api/tuition/people/export"}?${qs}`;
    },
  };
}

/** A person's name: a link to their page in the admin console, plain text in the tuition console. */
export function PersonLink({ id, children }: { id: string; children: ReactNode }) {
  const href = useConsole().personHref(id);
  return href ? (
    <Link href={href} className="font-semibold hover:text-omr-pink">
      {children}
    </Link>
  ) : (
    <span className="font-semibold">{children}</span>
  );
}
