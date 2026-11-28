"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Menu, X } from "lucide-react";
import "./navigation.css";

export default function AppNavigation({ children }: { children: ReactNode }) {
  const dialogId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const startedOutside = useRef(false);
  const [isOpen, setIsOpen] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = previousOverflow; };
  }, [isOpen]);

  const openMenu = () => {
    const dialog = dialogRef.current;
    if (!dialog || dialog.open) return;
    dialog.showModal();
    setIsOpen(true);
  };

  const closeMenu = () => {
    if (dialogRef.current?.open) dialogRef.current.close();
  };

  const isOutside = (clientX: number, clientY: number) => {
    const bounds = dialogRef.current?.getBoundingClientRect();
    return !!bounds && (clientX < bounds.left || clientX >= bounds.right || clientY < bounds.top || clientY >= bounds.bottom);
  };

  return <>
    <button
      ref={triggerRef}
      type="button"
      className="app-menu-trigger"
      aria-label="メニューを開く"
      aria-haspopup="dialog"
      aria-expanded={isOpen}
      aria-controls={dialogId}
      onClick={openMenu}
    ><Menu size={23} aria-hidden="true" /></button>
    <dialog
      id={dialogId}
      ref={dialogRef}
      className="app-navigation-drawer"
      aria-label="メインメニュー"
      onCancel={event => { event.preventDefault(); closeMenu(); }}
      onClose={() => { setIsOpen(false); triggerRef.current?.focus({ preventScroll: true }); }}
      onPointerDown={event => { startedOutside.current = event.target === event.currentTarget && isOutside(event.clientX, event.clientY); }}
      onClick={event => {
        // A drag begun inside the drawer must not dismiss it on release outside.
        if (event.target === event.currentTarget && startedOutside.current && isOutside(event.clientX, event.clientY)) closeMenu();
        startedOutside.current = false;
      }}
    >
      <div className="app-navigation-heading">
        <span>メニュー</span>
        <button type="button" className="app-menu-close" aria-label="メニューを閉じる" onClick={closeMenu} autoFocus><X size={23} aria-hidden="true" /></button>
      </div>
      <div
        className="app-navigation-content"
        onClick={event => {
          const target = event.target;
          if (target instanceof Element && target.closest("nav a[href], nav button, a.brand")) closeMenu();
        }}
      >{children}</div>
    </dialog>
  </>;
}
