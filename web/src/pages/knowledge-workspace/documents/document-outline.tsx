import { w } from '@/locales/workspace-language';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { EyeOff } from 'lucide-react';
import { type RefObject, useEffect, useState } from 'react';

export function DocumentOutline({
  bodyRef,
  title,
  onHide,
}: {
  bodyRef: RefObject<HTMLDivElement>;
  title: string;
  onHide: () => void;
}) {
  const [headings, setHeadings] = useState<
    { element: HTMLElement; label: string; depth: number }[]
  >([]);
  const [active, setActive] = useState(0);
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    let frame = 0;
    let entries: HTMLElement[] = [];
    function updateActive() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        let index = 0;
        entries.forEach((heading, i) => {
          if (heading.getBoundingClientRect().top <= 110) index = i;
        });
        setActive(index);
      });
    }
    function updateHeadings() {
      const found = Array.from(
        body!.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6'),
      );
      entries = found.length ? found : [body!];
      setHeadings(
        entries.map((element) => ({
          element,
          label: element === body ? title : element.textContent || '',
          depth:
            element === body
              ? 0
              : Math.max(0, Number(element.tagName.slice(1)) - 1),
        })),
      );
      updateActive();
    }
    updateHeadings();
    const observer = new MutationObserver(updateHeadings);
    observer.observe(body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    window.addEventListener('scroll', updateActive, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', updateActive, true);
      cancelAnimationFrame(frame);
    };
  }, [bodyRef, title]);
  return (
    <aside
      className="min-w-0 self-start lg:sticky lg:top-[78px] lg:max-h-[calc(100vh-100px)] lg:overflow-y-auto"
      aria-label={w('右侧大纲')}
    >
      <div className="mb-3 flex items-center justify-between gap-2 px-3">
        <h2 className="text-sm font-semibold">{w('大纲')}</h2>
        <Button
          variant="ghost"
          size="icon-sm"
          title={w('隐藏大纲')}
          aria-label={w('隐藏大纲')}
          onClick={onHide}
        >
          <EyeOff className="size-4" />
        </Button>
      </div>
      <nav
        aria-label={w('文档大纲')}
        className="space-y-1 border-l border-border-button"
      >
        {headings.map((heading, index) => (
          <button
            key={index}
            type="button"
            title={heading.label}
            aria-current={active === index ? 'location' : undefined}
            className={cn(
              'block w-full min-w-0 truncate border-l-2 border-transparent py-2 pr-2 text-left text-sm text-text-secondary hover:text-text-primary',
              active === index &&
                'border-accent-primary font-medium text-text-primary',
            )}
            style={{
              paddingLeft: 12 + heading.depth * 8,
            }}
            onClick={() => {
              setActive(index);
              heading.element.scrollIntoView({
                block: 'start',
                behavior: 'smooth',
              });
            }}
          >
            {heading.label}
          </button>
        ))}
      </nav>
    </aside>
  );
}
