"use client";

import { Suspense } from "react";
import { PeopleDirectory } from "../../people";

export default function StudentsPage() {
  return (
    <Suspense>
      <PeopleDirectory role="student" />
    </Suspense>
  );
}
