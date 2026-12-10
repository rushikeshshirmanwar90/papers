"use client";

import { Suspense } from "react";
import { PeopleDirectory } from "../../people";

export default function TeachersPage() {
  return (
    <Suspense>
      <PeopleDirectory role="teacher" />
    </Suspense>
  );
}
