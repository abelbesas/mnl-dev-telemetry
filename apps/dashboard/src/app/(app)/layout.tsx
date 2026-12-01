import type { ReactNode } from "react";
import { signOut } from "@/auth";
import { AppShell } from "@/components/AppShell";
import { Toaster } from "@/components/Toaster";
import { requireUser } from "@/lib/session";

export const runtime = "nodejs";

function initials(name: string): string {
  const parts = name.replace(/@.*/, "").split(/[\s._-]+/).filter(Boolean);
  const letters = (parts.length > 1
    ? [parts[0]![0], parts[parts.length - 1]![0]]
    : [(parts[0] ?? "?").slice(0, 2)]
  ).join("");
  return letters.toUpperCase();
}

export default async function AppLayout({ children }: { children: ReactNode }) {
  const user = await requireUser();

  async function doSignOut() {
    "use server";
    await signOut({ redirectTo: "/login" });
  }

  return (
    <>
      <AppShell
        role={user.role}
        user={{
          name: user.name,
          email: user.email && user.email !== user.name ? user.email : null,
          initials: initials(user.name),
        }}
        signOutAction={doSignOut}
      >
        {children}
      </AppShell>
      <Toaster />
    </>
  );
}
