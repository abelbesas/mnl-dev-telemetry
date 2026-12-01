"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

/** 16px stroke icons, inline so the nav ships no icon dependency. */
function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      className="nav-icon"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

const LINKS: {
  href: string;
  label: string;
  icon: ReactNode;
  leadOnly?: boolean;
  /** Visually separates account/setup links from the daily-use ones. */
  secondary?: boolean;
}[] = [
  {
    href: "/timeline",
    label: "My timeline",
    icon: (
      <Icon>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v5l3 2" />
      </Icon>
    ),
  },
  {
    href: "/drafts",
    label: "Drafts",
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
  {
    href: "/settings",
    label: "Settings",
    secondary: true,
    icon: (
      <Icon>
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
      </Icon>
    ),
  },
  {
    href: "/activate",
    label: "Activate device",
    secondary: true,
    icon: (
      <Icon>
        <rect x="3" y="4" width="18" height="12" rx="2" />
        <path d="M8 20h8M12 16v4" />
      </Icon>
    ),
  },
];

export function Nav({ role }: { role: "dev" | "lead" }) {
  const pathname = usePathname();
  const visible = LINKS.filter((l) => !l.leadOnly || role === "lead");
  const render = (items: typeof LINKS) =>
    items.map((l) => {
      const active = pathname === l.href || pathname.startsWith(l.href + "/");
      return (
        <Link
          key={l.href}
          href={l.href}
          className={active ? "active" : ""}
          aria-current={active ? "page" : undefined}
        >
          {l.icon}
          <span>{l.label}</span>
        </Link>
      );
    });
  return (
    <nav className="nav" aria-label="Main">
      {render(visible.filter((l) => !l.secondary))}
      <div className="nav-sep" role="presentation" />
      {render(visible.filter((l) => l.secondary))}
    </nav>
  );
}
