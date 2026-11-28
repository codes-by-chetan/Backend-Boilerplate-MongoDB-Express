import React from "react";
import { Button } from "../ui/button";
import { Select } from "../ui/select";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";

export function Pagination({
  pagination,
  page: propPage,
  currentPage,
  totalPages: propTotalPages,
  totalItems: propTotalItems,
  total: propTotal,
  limit: propLimit,
  onPageChange,
  onLimitChange,
  className = "",
  buttonsOnly = false,
  showDetails = true,
}) {
  const page = Math.max(1, Number(pagination?.page ?? propPage ?? currentPage ?? 1) || 1);
  const totalPages = Math.max(1, Number(pagination?.totalPages ?? propTotalPages ?? 1) || 1);
  const totalCount =
    pagination?.totalItems ??
    pagination?.total ??
    propTotalItems ??
    propTotal ??
    0;
  const limit = Number(pagination?.limit ?? propLimit ?? 20) || 20;

  if (
    !pagination &&
    propPage === undefined &&
    currentPage === undefined &&
    propTotalPages === undefined
  ) {
    return null;
  }

  const getPageNumbers = () => {
    const pages = [];
    const maxVisible = 5;
    let start = Math.max(1, page - Math.floor(maxVisible / 2));
    let end = Math.min(totalPages, start + maxVisible - 1);
    if (end - start + 1 < maxVisible) {
      start = Math.max(1, end - maxVisible + 1);
    }
    for (let i = start; i <= end; i++) {
      pages.push(i);
    }
    return pages;
  };

  const renderButtons = () => (
    <div className="flex items-center gap-1 select-none flex-wrap justify-center">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={page <= 1}
        onClick={() => onPageChange?.(1)}
        className="h-7 w-7 p-0 cursor-pointer disabled:cursor-not-allowed"
        title="First page"
      >
        <ChevronsLeft className="h-3.5 w-3.5" />
      </Button>

      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={page <= 1}
        onClick={() => onPageChange?.(page - 1)}
        className="h-7 w-7 p-0 cursor-pointer disabled:cursor-not-allowed"
        title="Previous page"
      >
        <ChevronLeft className="h-3.5 w-3.5" />
      </Button>

      {getPageNumbers().map((p) => (
        <Button
          key={p}
          type="button"
          variant={p === page ? "default" : "outline"}
          size="sm"
          onClick={() => onPageChange?.(p)}
          className="h-7 w-7 p-0 text-xs cursor-pointer font-medium"
        >
          {p}
        </Button>
      ))}

      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={page >= totalPages}
        onClick={() => onPageChange?.(page + 1)}
        className="h-7 w-7 p-0 cursor-pointer disabled:cursor-not-allowed"
        title="Next page"
      >
        <ChevronRight className="h-3.5 w-3.5" />
      </Button>

      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={page >= totalPages}
        onClick={() => onPageChange?.(totalPages)}
        className="h-7 w-7 p-0 cursor-pointer disabled:cursor-not-allowed"
        title="Last page"
      >
        <ChevronsRight className="h-3.5 w-3.5" />
      </Button>
    </div>
  );

  if (buttonsOnly || (!pagination && !showDetails)) {
    return renderButtons();
  }

  if (
    !pagination &&
    (propPage !== undefined || currentPage !== undefined) &&
    !propTotal &&
    !propTotalItems
  ) {
    return renderButtons();
  }

  return (
    <div
      className={`flex flex-col sm:flex-row items-center justify-between gap-3 pt-3 border-t border-border text-xs text-muted-foreground ${className}`}
    >
      <div className="flex items-center gap-2">
        <span>
          Showing page <strong className="text-foreground">{page}</strong> of{" "}
          <strong className="text-foreground">{totalPages || 1}</strong>
          {totalCount > 0 ? ` (${Number(totalCount).toLocaleString()} total)` : ""}
        </span>
        {onLimitChange && (
          <div className="flex items-center gap-1.5 ml-2">
            <span>Rows:</span>
            <Select
              value={limit}
              onChange={(e) => onLimitChange?.(Number(e.target.value))}
              className="h-7 py-0 px-2 text-xs"
            >
              <option value={10}>10</option>
              <option value={20}>20</option>
              <option value={25}>25</option>
              <option value={50}>50</option>
              <option value={100}>100</option>
            </Select>
          </div>
        )}
      </div>

      {renderButtons()}
    </div>
  );
}
