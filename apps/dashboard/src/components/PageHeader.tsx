import Link from "next/link";
import type { ReactNode } from "react";

/** Sticky page header: title (+ optional breadcrumb parent), one-line description, right-aligned actions. */
export function PageHeader({
  title,
  badge,
  description,
  parent,
  actions,
}: {
  title: string;
  badge?: ReactNode;
  description?: ReactNode;
  parent?: { href: string; label: string };
  actions?: ReactNode;
}) {
  return (
    <header className="page-header">
      <div className="page-title">
        {parent ? (
          <>
            <Link className="crumb" href={parent.href}>
              {parent.label}
            </Link>
            <span className="crumb" aria-hidden="true">
              /
            </span>
          </>
        ) : null}
        <h1>{title}</h1>
        {badge}
        {description ? <p>{description}</p> : null}
      </div>
      {actions ? <div className="page-actions">{actions}</div> : null}
    </header>
  );
}
