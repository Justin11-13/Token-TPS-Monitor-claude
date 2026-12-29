import { ChevronLeft, ChevronRight } from "lucide-react";
import { memo } from "react";
import { chinese, tr } from "@/lib/language";
import { Button } from "./ui";

export const PAGE_SIZE = 20;

// Keep the number of controls bounded even when the server reports many pages.
function visiblePages(page: number, last: number) {
  if (last <= 7) return Array.from({ length: last }, (_, i) => i + 1);
  if (page <= 4) return [1, 2, 3, 4, 5, last];
  if (page >= last - 3) return [1, last - 4, last - 3, last - 2, last - 1, last];
  return [1, page - 1, page, page + 1, last];
}

/** One-based page numbers, the same as in the sessions API. */
export const Pagination = memo(function Pagination({ page, count, label, className, onChange }: {
  page: number; count: number; label: string; className: string; onChange: (page: number) => void;
}) {
  const last = Math.ceil(count / PAGE_SIZE);
  if (last <= 1) return null;
  const numbers = visiblePages(page, last);
  return (
    <nav className={`g-pages ${className}`} aria-label={label}>
      <Button className="is-icon" aria-label={tr("Previous page")} disabled={page <= 1} onClick={() => onChange(page - 1)}>
        <ChevronLeft aria-hidden="true" />
      </Button>
      {numbers.map((n, i) => (
        <span key={n}>
          {i > 0 && n > numbers[i - 1] + 1 && <span aria-hidden="true">…</span>}
          <Button className="is-icon" variant={page === n ? "ink" : "quiet"}
            aria-current={page === n ? "page" : undefined}
            aria-label={chinese ? `第 ${n} 页` : `Page ${n}`}
            onClick={() => { if (page !== n) onChange(n); }}>{n}</Button>
        </span>
      ))}
      <Button className="is-icon" aria-label={tr("Next page")} disabled={page >= last} onClick={() => onChange(page + 1)}>
        <ChevronRight aria-hidden="true" />
      </Button>
    </nav>
  );
});
