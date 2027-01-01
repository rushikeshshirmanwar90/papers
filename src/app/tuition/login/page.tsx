"use client";

import { Suspense, useState, type FormEvent } from "react";
import { useSearchParams } from "next/navigation";
import { Bubble, Button, ErrorNote, Field, adminFetch } from "../../admin/ui";

function LoginForm() {
  const params = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) return setError("Enter your email and password.");
    setBusy(true);
    setError(null);
    try {
      await adminFetch("/api/tuition/session", { method: "POST", body: { email: email.trim(), password } });
      const next = params.get("next");
      // Only go back to a page of this console.
      window.location.href = next && next.startsWith("/tuition") && !next.startsWith("//") && !next.startsWith("/tuition/login") ? next : "/tuition";
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't log in.");
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-5">
      <Field label="Email" type="email" value={email} onChange={setEmail} autoComplete="username" required />
      <Field label="Password" type="password" value={password} onChange={setPassword} autoComplete="current-password" hint="The same login as the tuition account in the app." required />
      <ErrorNote message={error} />
      <Button type="submit" busy={busy}>Log in</Button>
    </form>
  );
}

export default function TuitionLoginPage() {
  return (
    <main className="flex flex-1 items-center justify-center px-4 py-16">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex items-center gap-3">
          <span className="flex gap-1" aria-hidden>
            <Bubble on tone="pink" size={14} />
            <Bubble on={false} size={14} />
            <Bubble on={false} size={14} />
            <Bubble on={false} size={14} />
          </span>
          <span className="text-sm font-semibold text-omr-lead">Quest Tuition</span>
        </div>
        <h1 className="text-[28px] font-bold leading-tight">Log in to your tuition</h1>
        <p className="mb-8 mt-2 text-[15px] text-omr-lead">Create batches, approve students and teachers, and keep your classes running from a bigger screen.</p>
        <Suspense>
          <LoginForm />
        </Suspense>
        <p className="mt-8 text-sm text-omr-lead">Teachers and students: please use the Quest app.</p>
      </div>
    </main>
  );
}
