"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { ThemeToggle } from "@/components/ThemeToggle";
import { Logo } from "@/components/Logo";
import { BetaBadge } from "@/components/BetaBadge";

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

interface NavItem {
  href: string;
  label: string;
  icon: ReactNode;
  leadOnly?: boolean;
  beta?: boolean;
}

const WORK: NavItem[] = [
  {
    href: "/timeline",
    label: "Timeline",
    icon: (
      <Icon>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v5l3 2" />
      </Icon>
    ),
  },
  {
    href: "/timesheets",
    label: "Timesheets",
    beta: true,
    icon: (
      <Icon>
        <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
        <path d="M14 3v5h5M9 13h6M9 17h4" />
      </Icon>
    ),
  },
  {
    href: "/team",
    label: "Team",
    leadOnly: true,
    icon: (
      <Icon>
        <circle cx="9" cy="8" r="3.2" />
        <path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M16 5.2a3.2 3.2 0 0 1 0 5.6M18 14.4c1.8.8 3 2.6 3 5.6" />
      </Icon>
    ),
  },
];

const ACCOUNT: NavItem[] = [
  {
    href: "/settings",
    label: "Settings",
    icon: (
      <Icon>
        <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
        <circle cx="16" cy="7" r="2" />
        <circle cx="8" cy="17" r="2" />
      </Icon>
    ),
  },
  {
    href: "/activate",
    label: "Activate device",
    icon: (
      <Icon>
        <rect x="3" y="4" width="18" height="12" rx="2" />
        <path d="M8 20h8M12 16v4" />
      </Icon>
    ),
  },
];

/**
 * Responsive app frame. Desktop: full sidebar. Tablet: icon rail (CSS only).
 * Mobile: top bar + slide-over drawer, closed on navigation and Escape.
 */
export function AppShell({
  role,
  user,
  signOutAction,
  children,
}: {
  role: "dev" | "lead";
  user: { name: string; email: string | null; initials: string };
  signOutAction: () => Promise<void>;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);

  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const link = (l: NavItem) => {
    const active = pathname === l.href || pathname.startsWith(l.href + "/");
    return (
      <Link
        key={l.href}
        href={l.href}
        className="sb-link"
        aria-current={active ? "page" : undefined}
        title={l.label}
      >
        {l.icon}
        <span>{l.label}</span>
        {l.beta ? <BetaBadge className="sb-beta" /> : null}
      </Link>
    );
  };

  return (
    <div className="app">
      <a className="skip-link" href="#main">
        Skip to content
      </a>

      <div className="topbar">
        <button
          type="button"
          className="icon-btn"
          aria-label="Open menu"
          aria-expanded={open}
          onClick={() => setOpen(true)}
        >
          <Icon>
            <path d="M4 6h16M4 12h16M4 18h16" />
          </Icon>
        </button>
        <span className="grow">
          <Logo height={26} />
        </span>
      </div>

      <div className={`scrim ${open ? "open" : ""}`} onClick={() => setOpen(false)} />

      <aside className={`sidebar ${open ? "open" : ""}`} aria-label="Sidebar">
        <Link href="/timeline" className="sb-brand">
          <Logo height={40} mark />
        </Link>

        <nav aria-label="Main" style={{ display: "contents" }}>
          <div className="sb-label">Workspace</div>
          {WORK.filter((l) => !l.leadOnly || role === "lead").map(link)}
          <div className="sb-nav-rule" role="presentation" />
          <div className="sb-label">Account</div>
          {ACCOUNT.map(link)}
        </nav>

        <div className="sb-spacer" />
        <div className="sb-foot">
          <span className="avatar" aria-hidden="true" title={user.name}>
            {user.initials}
          </span>
          <div className="sb-user">
            <strong title={user.email ?? user.name}>{user.name}</strong>
            <span>{role}</span>
          </div>
          <ThemeToggle />
          <form action={signOutAction} style={{ display: "contents" }}>
            <button className="icon-btn" type="submit" aria-label="Sign out" title="Sign out">
              <Icon>
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />
              </Icon>
            </button>
          </form>
        </div>
      </aside>

      <div className="main" id="main">
        {children}
      </div>
    </div>
  );
}
