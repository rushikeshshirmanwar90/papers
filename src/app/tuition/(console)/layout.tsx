"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { ConsoleModeProvider } from "../../admin/console-mode";
import { Bubble, adminFetch } from "../../admin/ui";
import { OwnerProvider, useOwner } from "./owner";

const NAV = [
  { href: "/tuition", label: "Dashboard" },
  { href: "/tuition/requests", label: "Requests", badge: true },
  { href: "/tuition/batches", label: "Batches" },
  { href: "/tuition/students", label: "Students" },
  { href: "/tuition/teachers", label: "Teachers" },
  { href: "/tuition/timetable", label: "Timetable" },
  { href: "/tuition/tests", label: "Tests" },
  { href: "/tuition/announcements", label: "Announcements" },
  { href: "/tuition/settings", label: "Settings" },
];

const isOn = (href: string, pathname: string) => (href === "/tuition" ? pathname === "/tuition" : pathname.startsWith(href));

function Shell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { user, pending } = useOwner();
  const [menuOpen, setMenuOpen] = useState(false);
  const waiting = pending ? pending.students + pending.teachers : 0;

  const logOut = async () => {
    await adminFetch("/api/tuition/session", { method: "DELETE" }).catch(() => {});
    window.location.href = "/tuition/login";
  };

  const nav = (
    <nav aria-label="Tuition" className="flex flex-col gap-1">
      {NAV.map((item) => {
        const on = isOn(item.href, pathname);
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={on ? "page" : undefined}
            onClick={() => setMenuOpen(false)}
            className={`flex items-center gap-3 rounded-lg px-3 py-2 text-[15px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-omr-pink ${
              on ? "bg-omr-paper font-semibold text-omr-ink" : "text-omr-lead hover:text-omr-ink"
            }`}
          >
            <Bubble on={on} tone="pink" />
            <span className="flex-1">{item.label}</span>
            {item.badge && waiting ? (
              <span className="rounded-full bg-omr-pink px-2 py-0.5 text-xs font-semibold text-white" aria-label={`${waiting} waiting`}>
                {waiting}
              </span>
            ) : null}
          </Link>
        );
      })}
    </nav>
  );

  const title = user?.tuition.name || "Your tuition";

  return (
    <div className="flex min-h-screen w-full flex-col md:flex-row">
      {/* Phones: a top bar with a menu. */}
      <div className="flex items-center justify-between border-b border-omr-rule bg-omr-sheet px-4 py-3 md:hidden">
        <span className="truncate font-semibold">{title}</span>
        <button
          type="button"
          aria-expanded={menuOpen}
          aria-controls="tuition-menu"
          onClick={() => setMenuOpen((v) => !v)}
          className="rounded-md border border-omr-rule px-3 py-1.5 text-sm font-medium"
        >
          {menuOpen ? "Close" : waiting ? `Menu (${waiting})` : "Menu"}
        </button>
      </div>
      {menuOpen ? (
        <div id="tuition-menu" className="space-y-4 border-b border-omr-rule bg-omr-sheet p-4 md:hidden">
          {nav}
          <button type="button" onClick={logOut} className="px-3 text-sm font-medium text-omr-lead hover:text-omr-ink">
            Log out
          </button>
        </div>
      ) : null}

      {/* Wider screens: the sidebar. */}
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col justify-between overflow-y-auto border-r border-omr-rule bg-omr-sheet px-4 py-6 md:flex">
        <div className="space-y-8">
          <div className="px-3">
            <p className="text-[17px] font-bold leading-snug">{title}</p>
            <p className="text-sm text-omr-lead">Tuition console</p>
          </div>
          {nav}
        </div>
        <div className="space-y-1 px-3 pt-6">
          {user ? <p className="truncate text-sm text-omr-lead" title={user.email}>{user.name || user.email}</p> : null}
          <button type="button" onClick={logOut} className="rounded-lg py-1 text-left text-sm font-medium text-omr-lead hover:text-omr-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-omr-pink">
            Log out
          </button>
        </div>
      </aside>

      <main className="min-w-0 flex-1 px-4 py-8 md:px-10">
        <div className="mx-auto max-w-[1100px] space-y-8">{children}</div>
      </main>
    </div>
  );
}

/** The tuition console: the owner's own login, the same screens the admin console uses to manage a tuition. */
export default function TuitionConsoleLayout({ children }: { children: React.ReactNode }) {
  return (
    <ConsoleModeProvider value="tuition">
      <OwnerProvider>
        <Shell>{children}</Shell>
      </OwnerProvider>
    </ConsoleModeProvider>
  );
}
