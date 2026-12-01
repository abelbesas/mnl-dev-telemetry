import type { ReactNode } from "react";
import { signOut } from "@/auth";
import { Nav } from "@/components/Nav";
import { ThemeToggle } from "@/components/ThemeToggle";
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
    <div className="shell">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <aside className="sidebar">
        <div className="brand">
          <picture>
            <source srcSet="/logo.webp" type="image/webp" />
            <img
              className="brand-mark"
              src="/logo.png"
              width={32}
              height={32}
              alt=""
            />
          </picture>
          <span className="brand-name">
            MnlDev<span>Telemetry</span>
          </span>
        </div>
        <Nav role={user.role} />
        <div className="sidebar-foot">
          <div className="user-card">
            <span className="avatar" aria-hidden="true">
              {initials(user.name)}
            </span>
            <div className="user-meta">
              <div className="user-row">
                <span className="user-name" title={user.name}>
                  {user.name}
                </span>
                <span className="badge role">{user.role}</span>
              </div>
              {/* `name` falls back to the email for auto-provisioned users, so
                  only show the email line when it adds something. */}
              {user.email && user.email !== user.name ? (
                <div className="user-email" title={user.email}>
                  {user.email}
                </div>
              ) : null}
            </div>
          </div>
          <div className="foot-actions">
            <ThemeToggle />
            <form action={doSignOut}>
              <button className="btn ghost" type="submit">
                Sign out
              </button>
            </form>
          </div>
        </div>
      </aside>
      <main className="content" id="main">
        <div className="content-inner">{children}</div>
      </main>
      <Toaster />
    </div>
  );
}
