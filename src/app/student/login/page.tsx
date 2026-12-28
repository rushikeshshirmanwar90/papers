"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState, type FormEvent } from "react";
import { Notice, OwlButton } from "@/components/exam/ExamParts";
import { OwlImage } from "@/components/exam/Icon";
import { examApi, errorText } from "@/lib/exam-client/api";

const field = "min-h-[52px] w-full rounded-2xl border-[1.5px] border-owl-line bg-owl-surface px-4 font-nunito text-base font-semibold text-owl-ink outline-none placeholder:text-owl-muted focus:border-owl-navy";

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await examApi.login(email.trim(), password);
      const next = params.get("next");
      // Only a page of the student area, never another site.
      router.replace(next && /^\/student(\/|$)/.test(next) ? next : "/student");
      router.refresh();
    } catch (err) {
      setError(errorText(err, "Couldn't log in."));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="flex w-full flex-col gap-3">
      {error ? <Notice tone="danger" icon="alert" title={error} live /> : null}
      <label className="flex flex-col gap-1.5 text-sm font-bold text-owl-ink">
        Email
        <input className={field} type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>
      <label className="flex flex-col gap-1.5 text-sm font-bold text-owl-ink">
        Password
        <input className={field} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      <OwlButton type="submit" label="Log in" loading={busy} className="mt-2 w-full" />
    </form>
  );
}

export default function StudentLogin() {
  return (
    <main className="flex flex-1 items-center justify-center px-4 py-10">
      <div className="flex w-full max-w-sm flex-col items-center gap-5">
        <OwlImage mood="hello" width={140} />
        <div className="text-center">
          <h1 className="font-fredoka text-[28px] font-semibold text-owl-ink">Take your tests</h1>
          <p className="mt-1 text-[15px] text-owl-muted">Log in with the email and password you use in the Quest app.</p>
        </div>
        <div className="w-full rounded-[22px] border-[1.5px] border-owl-line bg-owl-surface p-5 shadow-owl">
          <Suspense>
            <LoginForm />
          </Suspense>
        </div>
        <p className="text-center text-xs font-semibold text-owl-muted">New here or forgot your password? Use the app first.</p>
      </div>
    </main>
  );
}
