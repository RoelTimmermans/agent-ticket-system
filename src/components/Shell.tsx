"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { createIssue } from "@/lib/issues/actions";
import type { LabelRef } from "@/lib/issues/queries";
import { activeNav, NAV_ITEMS } from "@/lib/nav";
import { EMPTY_ISSUE, IssueForm } from "./IssueForm";
import { NavIcon } from "./icons";

const NAV_ICON = {
  issues: "issues",
  mine: "mine",
  followup: "followup",
  backlog: "backlog",
  done: "done",
  releases: "releases",
  settings: "settings",
} as const;

/** Is de focus in een veld waar een letter getypt wordt? Dan is een sneltoets geen sneltoets. */
function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

/**
 * Zijbalk, bovenbalk, de modal voor een nieuw issue en de sneltoetsen (`c`, `/`, `Esc`).
 * Alleen weergave en bediening: elke wijziging loopt via een Server Action die zelf
 * requireMember() aanroept. Zonder JavaScript blijven de links werken (/issues/new is
 * een gewone pagina, het zoekveld een GET-formulier).
 */
export function Shell({
  displayName,
  labels,
  followUpCount,
  children,
}: {
  displayName: string;
  labels: LabelRef[];
  /** Wachtende issues waarvan de opvolgdatum vandaag of eerder is ("Opvolgen vandaag"). */
  followUpCount: number;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const params = Object.fromEntries(searchParams);
  const active = activeNav(pathname, params);

  const [navOpen, setNavOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);

  const openNewIssue = useCallback(() => {
    const element = dialog.current;
    if (!element || element.open) return;
    element.showModal();
    // Direct typen alleen met een muis of toetsenbord; op een telefoon zou het toetsenbord ongevraagd openklappen.
    if (window.matchMedia("(pointer: fine)").matches) element.querySelector<HTMLInputElement>('input[name="title"]')?.focus();
  }, []);

  // De schil blijft staan als een Server Action naar een andere pagina stuurt (een nieuw issue
  // opent zijn detail): dan hoort de modal dicht en het formulier leeg. Esc en Annuleren
  // houden het concept juist vast.
  useEffect(() => {
    const element = dialog.current;
    if (element?.open) {
      element.close();
      element.querySelector("form")?.reset();
    }
  }, [pathname]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;

      if (event.key === "Escape") {
        // Een open <dialog> sluit zichzelf (native); hier de rest.
        for (const popover of document.querySelectorAll<HTMLDetailsElement>("details.popover[open]")) popover.open = false;
        setNavOpen(false);
        if (document.activeElement === search.current) search.current?.blur();
        return;
      }
      if (isTyping(event.target) || dialog.current?.open) return;
      if (event.key === "c") {
        event.preventDefault();
        openNewIssue();
      } else if (event.key === "/") {
        event.preventDefault();
        search.current?.focus();
        search.current?.select();
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [openNewIssue]);

  return (
    <div className="shell">
      <a className="skip" href="#inhoud">
        Naar de inhoud
      </a>

      <aside id="zijbalk" className="sidebar" data-open={navOpen} aria-label="Hoofdmenu">
        <Link href="/" className="wordmark" translate="no" onClick={() => setNavOpen(false)}>
          ticket-system
        </Link>
        <nav aria-label="Weergaven">
          <ul>
            {NAV_ITEMS.map((item) => (
              <li key={item.id}>
                <Link
                  href={item.href}
                  className="nav-link"
                  aria-current={active === item.id ? "page" : undefined}
                  onClick={() => setNavOpen(false)}
                >
                  <NavIcon id={NAV_ICON[item.id]} />
                  {item.label}
                  {item.id === "followup" && followUpCount > 0 && (
                    <span className="nav-count" aria-label={`${followUpCount} te volgen`}>
                      {followUpCount}
                    </span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <form action="/auth/signout" method="post" className="sidebar-foot">
          <span className="who" title={displayName}>
            {displayName}
          </span>
          <button type="submit" className="btn btn-quiet">
            <NavIcon id="logout" />
            Uitloggen
          </button>
        </form>
      </aside>
      {navOpen && (
        <button type="button" className="scrim" aria-label="Menu sluiten" tabIndex={-1} onClick={() => setNavOpen(false)} />
      )}

      <div className="shell-main">
        <header className="topbar">
          <button
            type="button"
            className="btn btn-icon menu-button"
            aria-label="Menu"
            aria-expanded={navOpen}
            aria-controls="zijbalk"
            onClick={() => setNavOpen((open) => !open)}
          >
            <NavIcon id="menu" />
          </button>
          <form action="/" method="get" role="search" className="search">
            <NavIcon id="search" />
            <input type="hidden" name="status" value="all" />
            <input
              ref={search}
              type="search"
              name="q"
              aria-label="Zoeken in titel en beschrijving"
              aria-keyshortcuts="/"
              placeholder="Zoeken…"
              maxLength={200}
              autoComplete="off"
              defaultValue={params.q ?? ""}
              key={params.q ?? ""}
            />
            <kbd aria-hidden="true">/</kbd>
          </form>
          <Link
            href="/issues/new"
            className="btn btn-primary"
            aria-keyshortcuts="c"
            onClick={(event) => {
              // Met JavaScript een modal; zonder volgt de browser gewoon de link.
              event.preventDefault();
              openNewIssue();
            }}
          >
            <NavIcon id="plus" />
            <span>Nieuw issue</span>
            <kbd aria-hidden="true">c</kbd>
          </Link>
        </header>
        <main id="inhoud" tabIndex={-1}>
          {children}
        </main>
      </div>

      <dialog
        ref={dialog}
        className="modal"
        aria-labelledby="nieuw-issue-titel"
        onClick={(event) => {
          if (event.target === dialog.current) dialog.current?.close();
        }}
      >
        <div className="modal-head">
          <h2 id="nieuw-issue-titel">Nieuw issue</h2>
          <button type="button" className="btn btn-icon" aria-label="Sluiten" onClick={() => dialog.current?.close()}>
            <NavIcon id="close" />
          </button>
        </div>
        <IssueForm
          action={createIssue}
          defaults={EMPTY_ISSUE}
          labels={labels}
          submitLabel="Issue aanmaken"
          onCancel={() => dialog.current?.close()}
          autoFocusTitle={false}
          compact
        />
      </dialog>
    </div>
  );
}
