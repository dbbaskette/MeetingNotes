import type { ReactNode } from 'react';
/** Shell classes every top-level view wraps itself in, so the header lines up. */
export const APP_SHELL_CLASS = 'app-view h-full w-full max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 pt-8 flex flex-col';

export function AppHeader({ pageTitle, className = 'mb-8', children }: {
  /** Screen-reader page heading when the view has no visible one. */
  pageTitle?: string;
  className?: string;
  /** View-specific controls, above the page content. */
  children?: ReactNode;
}): React.JSX.Element {
  return (
    <header className={`app-chrome shrink-0 flex flex-wrap items-center gap-4 ${className}`}>
      {pageTitle && <h1 className="sr-only">{pageTitle}</h1>}
      {children}
    </header>
  );
}
