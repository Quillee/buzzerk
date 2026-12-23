import {
  createContext,
  useContext,
  useEffect,
  useRef,
  type ReactNode,
  type RefObject,
} from 'react';

const APP_NAME = 'Buzzerk';

const FirstHeadingContext = createContext<RefObject<HTMLElement | null> | null>(null);

export function ScreenFocusProvider({ children }: { readonly children: ReactNode }) {
  const firstHeading = useRef<HTMLElement | null>(null);
  return <FirstHeadingContext value={firstHeading}>{children}</FirstHeadingContext>;
}

export function useDocumentTitle(page: string | null): void {
  useEffect(() => {
    document.title = page === null ? APP_NAME : `${page} · ${APP_NAME}`;
  }, [page]);
}

function isTyping(): boolean {
  return document.activeElement?.matches('input, textarea, [contenteditable="true"]') ?? false;
}

type ScreenHeadingProps = {
  readonly page: string | null;
  readonly className: string;
  readonly describedBy?: string | undefined;
  readonly children: ReactNode;
};

export function ScreenHeading({ page, className, describedBy, children }: ScreenHeadingProps) {
  const ref = useRef<HTMLHeadingElement>(null);
  const firstHeading = useContext(FirstHeadingContext);
  useDocumentTitle(page);

  useEffect(() => {
    const heading = ref.current;
    if (firstHeading === null || heading === null) return;
    firstHeading.current ??= heading;
    if (firstHeading.current === heading || isTyping()) return;
    heading.focus({ preventScroll: true });
  }, [firstHeading]);

  return (
    <h1 ref={ref} className={className} tabIndex={-1} aria-describedby={describedBy}>
      {children}
    </h1>
  );
}
