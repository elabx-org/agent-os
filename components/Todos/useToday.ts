"use client";

import { useEffect, useState } from "react";
import { dayOf } from "@/lib/todos/view";

/** The owner's calendar day ("YYYY-MM-DD"), turning over at midnight */
export function useToday(): string {
  const [today, setToday] = useState(() => dayOf(Date.now()));
  useEffect(() => {
    const id = setInterval(() => {
      const now = dayOf(Date.now());
      setToday((was) => (was === now ? was : now));
    }, 60_000);
    return () => clearInterval(id);
  }, []);
  return today;
}
